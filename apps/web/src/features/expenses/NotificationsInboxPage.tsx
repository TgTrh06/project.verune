import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NotificationRecord } from '@verune/contracts';
import { ArrowRight, Bell, CheckCheck, RefreshCw, Search, Sparkles } from 'lucide-react';
import type { AuthSession } from '../../shared/auth/auth';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { isViewCacheFresh, readViewCache, writeViewCache } from '../../shared/api/viewCache';
import {
  ActiveFilterChips,
  ActionMorphPill,
  AppSelect,
  Badge,
  Button,
  DataPagination,
  DateRangeFilter,
  EmptyState,
  ErrorMessage,
  FolderTabsCard,
  Input,
  ListFilterPanel,
  SlowLoadingNotice,
  TableRowsSkeleton,
  usePaginationState,
  useSlowLoading,
  type ActionMorphStatus,
  type ActiveFilterChip,
} from '../../shared/components/ui';
import { WorkspaceHeader } from '../../shared/components/WorkspaceHeader';
import { useI18n } from '../../shared/i18n';
import { cn } from '../../shared/lib/cn';
import { formatDateTimeVi } from '../../shared/lib/format';
import {
  formatDateRangeLabel,
  matchesDateRange,
  readHashQuery,
  writeHashQuery,
} from '../../shared/lib/listFilters';
import {
  emitNotificationsRead,
  onNotificationArrived,
  onNotificationsRead,
} from '../../shared/lib/notificationBus';

type InboxTab = 'all' | 'important' | 'unread';
type InboxCategory = 'all' | 'invoice' | 'ocr' | 'approval' | 'security';

function matchesCategory(item: NotificationRecord, cat: InboxCategory): boolean {
  if (cat === 'all') return true;
  if (cat === 'invoice') {
    return item.type === 'EXPENSE_ASSIGNED' || item.type === 'INVOICE_UPLOADED' || item.type === 'REUPLOAD_REQUESTED';
  }
  if (cat === 'ocr') {
    return item.type === 'EXTRACTION_COMPLETED' || item.type === 'EXTRACTION_FAILED';
  }
  if (cat === 'approval') {
    return (
      item.type === 'EXPENSE_PROPOSED' ||
      item.type === 'EXPENSE_DECIDED' ||
      item.type === 'EXPENSE_REOPENED' ||
      item.type === 'COMMENT_ADDED'
    );
  }
  return item.type === 'PASSWORD_RESET_REQUESTED';
}

function isPriority(item: NotificationRecord): boolean {
  if (item.metadata?.priority === 'important' || item.metadata?.important === true) return true;
  return (
    item.type === 'INVOICE_UPLOADED' ||
    item.type === 'EXPENSE_ASSIGNED' ||
    item.type === 'EXTRACTION_COMPLETED' ||
    item.type === 'EXTRACTION_FAILED' ||
    item.type === 'EXPENSE_PROPOSED' ||
    item.type === 'EXPENSE_DECIDED' ||
    item.type === 'REUPLOAD_REQUESTED' ||
    item.type === 'EXPENSE_REOPENED' ||
    item.type === 'PASSWORD_RESET_REQUESTED'
  );
}

export function NotificationsInboxPage({
  session,
  onNavigate,
  onNotice,
}: {
  session: AuthSession;
  onNavigate: (hash: string) => void;
  onNotice: (text: string) => void;
}) {
  const { locale, bi } = useI18n();
  const initialQuery = useMemo(() => readHashQuery('notifications'), []);
  const cacheOwner = `${session.organizationId}:${session.subject}`;
  const cached = readViewCache<{ notifications: NotificationRecord[]; unreadCount: number }>(
    cacheOwner,
    'notifications-inbox',
  );
  const [items, setItems] = useState<NotificationRecord[]>(cached?.notifications ?? []);
  const [unreadCount, setUnreadCount] = useState(cached?.unreadCount ?? 0);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [tab, setTab] = useState<InboxTab>(() => {
    const t = initialQuery.get('tab');
    return t === 'important' || t === 'unread' ? t : 'all';
  });
  const [category, setCategory] = useState<InboxCategory>(() => {
    const c = initialQuery.get('cat');
    return c === 'invoice' || c === 'ocr' || c === 'approval' || c === 'security' ? c : 'all';
  });
  const [dateFrom, setDateFrom] = useState(() => initialQuery.get('from') ?? '');
  const [dateTo, setDateTo] = useState(() => initialQuery.get('to') ?? '');
  const [query, setQuery] = useState(() => initialQuery.get('q') ?? '');
  const initialPage = useMemo(() => {
    const p = Number.parseInt(initialQuery.get('page') ?? '1', 10);
    return Number.isFinite(p) && p >= 1 ? p : 1;
  }, [initialQuery]);
  const listTopRef = useRef<HTMLDivElement | null>(null);
  const [readAllStatus, setReadAllStatus] = useState<ActionMorphStatus>('idle');
  const slow = useSlowLoading(loading, 4000);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const id of timers) window.clearTimeout(id);
      timers.length = 0;
    };
  }, []);

  const load = useCallback(
    async (background = false, signal?: AbortSignal) => {
      if (background) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const res = await expensesApi.listNotifications(100, signal);
        if (signal?.aborted) return;
        setItems(res.notifications);
        setUnreadCount(res.unreadCount);
        writeViewCache(cacheOwner, 'notifications-inbox', res);
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        const msg = (err as Error).message || 'Không thể tải hộp thư thông báo.';
        setError(msg);
        onNotice(msg);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [cacheOwner, onNotice],
  );

  useEffect(() => {
    if (isViewCacheFresh(cacheOwner, 'notifications-inbox', 25_000)) return;
    const controller = new AbortController();
    void load(Boolean(readViewCache(cacheOwner, 'notifications-inbox')), controller.signal);
    return () => controller.abort();
  }, [cacheOwner, load]);

  useEffect(() => {
    const offArrived = onNotificationArrived(payload => {
      setItems(prev => [payload, ...prev.filter(i => i.id !== payload.id)].slice(0, 100));
      if (!payload.readAt) setUnreadCount(prev => prev + 1);
    });
    const offRead = onNotificationsRead(({ id, all }) => {
      const nowIso = new Date().toISOString();
      if (all) {
        setItems(prev => prev.map(n => ({ ...n, readAt: n.readAt ?? nowIso })));
        setUnreadCount(0);
      } else if (id) {
        setItems(prev => {
          let decremented = false;
          const next = prev.map(n => {
            if (n.id === id && !n.readAt) {
              decremented = true;
              return { ...n, readAt: nowIso };
            }
            return n;
          });
          if (decremented) setUnreadCount(u => Math.max(0, u - 1));
          return next;
        });
      }
    });
    return () => {
      offArrived();
      offRead();
    };
  }, []);

  const handleOpen = async (item: NotificationRecord) => {
    if (!item.readAt) {
      try {
        await expensesApi.markNotificationRead(item.id);
        setItems(prev => prev.map(n => (n.id === item.id ? { ...n, readAt: new Date().toISOString() } : n)));
        setUnreadCount(prev => Math.max(0, prev - 1));
        emitNotificationsRead({ id: item.id });
      } catch {
        // Navigate regardless of transient read mark error.
      }
    }
    if (item.linkPath) {
      onNavigate(item.linkPath.replace(/^#/, ''));
    }
  };

  const handleReadAll = async () => {
    setReadAllStatus('loading');
    try {
      await expensesApi.markAllNotificationsRead();
      const nowIso = new Date().toISOString();
      setItems(prev => prev.map(n => ({ ...n, readAt: n.readAt ?? nowIso })));
      setUnreadCount(0);
      emitNotificationsRead({ all: true });
      setReadAllStatus('success');
      onNotice('Đã đánh dấu đã đọc toàn bộ thông báo.');
      timersRef.current.push(window.setTimeout(() => setReadAllStatus('idle'), 1800));
    } catch (err) {
      setReadAllStatus('error');
      onNotice((err as Error).message || 'Không thể cập nhật trạng thái đọc.');
      timersRef.current.push(window.setTimeout(() => setReadAllStatus('idle'), 1800));
    }
  };

  const importantCount = useMemo(() => items.filter(isPriority).length, [items]);
  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return items.filter(item => {
      if (tab === 'important' && !isPriority(item)) return false;
      if (tab === 'unread' && item.readAt) return false;
      if (!matchesCategory(item, category)) return false;
      if (!matchesDateRange(item.createdAt, dateFrom, dateTo)) return false;
      if (q) {
        return item.title.toLowerCase().includes(q) || item.body.toLowerCase().includes(q);
      }
      return true;
    });
  }, [items, query, tab, category, dateFrom, dateTo]);

  const pagination = usePaginationState({
    storageKey: 'notifications-inbox',
    defaultPageSize: 10,
    initialPage,
    totalItems: visible.length,
    resetKey: `${tab}|${category}|${dateFrom}|${dateTo}|${query}`,
  });

  const pagedVisible = useMemo(
    () => visible.slice(pagination.startIndex, pagination.endIndex),
    [visible, pagination.startIndex, pagination.endIndex],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('tab', tab);
    if (category !== 'all') params.set('cat', category);
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    if (query.trim()) params.set('q', query.trim());
    if (pagination.page > 1) params.set('page', String(pagination.page));
    writeHashQuery('notifications', params);
  }, [tab, category, dateFrom, dateTo, query, pagination.page]);

  const categoryOptions = useMemo(
    () => [
      { value: 'all', label: bi('Tất cả sự kiện', 'All event types') },
      { value: 'invoice', label: bi('Hóa đơn & Tải lên', 'Invoices & Uploads') },
      { value: 'ocr', label: bi('OCR & Trích xuất', 'OCR & Extraction') },
      { value: 'approval', label: bi('Đề xuất & Phê duyệt', 'Proposals & Approvals') },
      { value: 'security', label: bi('Tài khoản & Bảo mật', 'Account & Security') },
    ],
    [bi],
  );

  const clearAllFilters = () => {
    setTab('all');
    setCategory('all');
    setDateFrom('');
    setDateTo('');
    setQuery('');
  };

  const activeChips: ActiveFilterChip[] = [];
  if (category !== 'all') {
    activeChips.push({
      key: 'category',
      label: `${bi('Nhóm', 'Group')}: ${categoryOptions.find(o => o.value === category)?.label ?? category}`,
      onRemove: () => setCategory('all'),
    });
  }
  if (dateFrom || dateTo) {
    activeChips.push({
      key: 'date',
      label: `${bi('Thời gian', 'Date')}: ${formatDateRangeLabel(dateFrom, dateTo, locale)}`,
      onRemove: () => {
        setDateFrom('');
        setDateTo('');
      },
    });
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="mail"
        title={bi('Hộp thư thông báo', 'Notification Inbox')}
        subtitle={bi(
          'Lưu trữ toàn bộ thông báo đẩy Quan trọng về hóa đơn, OCR, Fraud Shield và phê duyệt',
          'Archive of all priority alerts covering invoices, OCR verification, Fraud Shield and approvals',
        )}
        badge={
          <Badge variant={unreadCount > 0 ? 'chestnut' : 'secondary'}>
            {unreadCount} {bi('chưa đọc', 'unread')}
          </Badge>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void load(items.length > 0)} loading={loading || refreshing}>
              {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
              <span>{bi('Làm mới', 'Refresh')}</span>
            </Button>
            {unreadCount > 0 && (
              <ActionMorphPill
                size="sm"
                status={readAllStatus}
                idleLabel={bi('Đọc tất cả', 'Mark all read')}
                loadingLabel={bi('Đang cập nhật…', 'Updating…')}
                successLabel={bi('Đã đọc hết', 'All read')}
                idleIcon={<CheckCheck className="size-4" aria-hidden="true" />}
                onClick={() => void handleReadAll()}
              />
            )}
          </div>
        }
      />

      <div className="page-block-enter mx-auto flex w-full max-w-[1600px] flex-col gap-5 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8">
        <SlowLoadingNotice visible={slow} onRetry={() => void load()} />
        {error && <ErrorMessage message={error} retry={() => void load()} />}

        <div ref={listTopRef}>
        <FolderTabsCard<InboxTab>
          ariaLabel={bi('Lọc thông báo', 'Filter notifications')}
          value={tab}
          onChange={setTab}
          items={[
            { value: 'all', label: bi('Tất cả', 'All'), count: items.length },
            { value: 'important', label: bi('Quan trọng', 'Important'), count: importantCount },
            { value: 'unread', label: bi('Chưa đọc', 'Unread'), count: unreadCount },
          ]}
          toolbar={
            <div className="flex w-full flex-col gap-2">
              <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <span className="text-[13px] text-muted-foreground">
                    {bi('Hiển thị', 'Showing')}{' '}
                    <strong className="font-semibold text-foreground tabular-nums">{visible.length}</strong>{' '}
                    {bi('thông báo', 'notifications')}
                  </span>
                  <div className="w-48">
                    <AppSelect
                      value={category}
                      onValueChange={val => setCategory(val as InboxCategory)}
                      options={categoryOptions}
                      ariaLabel={bi('Lọc nhóm sự kiện', 'Filter event category')}
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-64">
                    <Input
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                      placeholder={bi('Tìm nội dung thông báo…', 'Search notifications…')}
                      startIcon={<Search className="size-4" aria-hidden="true" />}
                      className="h-9 text-sm"
                    />
                  </div>
                  <ListFilterPanel
                    activeCount={dateFrom || dateTo ? 1 : 0}
                    onResetAll={clearAllFilters}
                    title={bi('Lọc thông báo theo thời gian', 'Filter Notifications by Date')}
                  >
                    <DateRangeFilter
                      label={bi('Khoảng ngày nhận thông báo', 'Received Date Range')}
                      fromValue={dateFrom}
                      toValue={dateTo}
                      onChange={(f, t) => {
                        setDateFrom(f);
                        setDateTo(t);
                      }}
                      presets
                      idPrefix="notif-date"
                    />
                  </ListFilterPanel>
                </div>
              </div>
              <ActiveFilterChips chips={activeChips} onClearAll={clearAllFilters} className="border-t-0 px-0 py-0 sm:px-0" />
            </div>
          }
        >
          {loading ? (
            <TableRowsSkeleton rows={5} columns={3} />
          ) : visible.length === 0 ? (
            <EmptyState
              title="Hộp thư thông báo trống"
              description="Các thông báo đẩy Quan trọng khi nộp hóa đơn, hoàn tất OCR hoặc phê duyệt sẽ được lưu đầy đủ tại đây."
              action={
                <Button variant="outline" size="sm" onClick={clearAllFilters}>
                  <Bell className="size-3.5" aria-hidden="true" />
                  <span>{bi('Xem tất cả thông báo', 'View all notifications')}</span>
                </Button>
              }
            />
          ) : (
            <>
            <div className="divide-y divide-border">
            {pagedVisible.map(item => {
              const priority = isPriority(item);
              const fraudCount =
                typeof item.metadata?.fraudCount === 'number' ? item.metadata.fraudCount : 0;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => void handleOpen(item)}
                  className={cn(
                    'group flex w-full cursor-pointer items-start justify-between gap-3 px-3.5 py-3.5 text-left transition-colors hover:bg-muted/55 sm:gap-4 sm:px-5 sm:py-4',
                    item.readAt ? 'opacity-75' : priority ? 'bg-amber-soft/30' : 'bg-muted/25',
                  )}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      {!item.readAt && (
                        <span className="size-2 shrink-0 rounded-full bg-amber" aria-hidden="true" />
                      )}
                      {priority && (
                        <Badge variant={fraudCount > 0 || item.type === 'EXTRACTION_FAILED' ? 'destructive' : 'chestnut'}>
                          <Sparkles className="size-3" aria-hidden="true" />
                          <span>
                            {fraudCount > 0
                              ? 'Quan trọng · Fraud Shield'
                              : item.type === 'PASSWORD_RESET_REQUESTED'
                                ? 'Quan trọng · Bảo mật'
                                : 'Quan trọng'}
                          </span>
                        </Badge>
                      )}
                      <span className="font-mono text-[12px] text-muted-foreground tabular-nums">
                        {formatDateTimeVi(item.createdAt)}
                      </span>
                    </div>
                    <div className="text-[14.5px] font-semibold text-foreground">{item.title}</div>
                    <p className="m-0 text-[13.5px] leading-relaxed text-muted-foreground">{item.body}</p>
                  </div>
                  {item.linkPath && (
                    <span className="mt-1 inline-flex shrink-0 items-center gap-1 text-[13px] font-medium text-emerald">
                      <span>Mở</span>
                      <ArrowRight
                        className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                        aria-hidden="true"
                      />
                    </span>
                  )}
                </button>
              );
            })}
            </div>
            <DataPagination
              page={pagination.page}
              pageSize={pagination.pageSize}
              totalItems={visible.length}
              onPageChange={pagination.setPage}
              onPageSizeChange={pagination.setPageSize}
              itemLabel={bi('thông báo', 'notifications')}
              scrollTargetRef={listTopRef}
            />
            </>
          )}
        </FolderTabsCard>
        </div>
      </div>
    </section>
  );
}
