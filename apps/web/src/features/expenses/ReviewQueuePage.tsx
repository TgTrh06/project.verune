import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { ExpenseRecord } from '@verune/contracts';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  ClipboardCheck,
  Clock,
  RefreshCw,
  Search,
  Send,
  X,
} from 'lucide-react';
import type { AuthSession } from '../../shared/auth/auth';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { invalidateViewCache, isViewCacheFresh, readViewCache, writeViewCache } from '../../shared/api/viewCache';
import {
  ActionMorphPill,
  ActiveFilterChips,
  AmountRangeFilter,
  AppSelect,
  Badge,
  Button,
  Checkbox,
  DataPagination,
  DateRangeFilter,
  DueDateIndicator,
  EmptyState,
  ErrorMessage,
  FolderTabsCard,
  Input,
  KpiCard,
  Label,
  ListFilterPanel,
  RowActionMenu,
  SlowLoadingNotice,
  SortableTableHead,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
  TableRowsSkeleton,
  usePaginationState,
  useSlowLoading,
  type ActionMorphStatus,
  type ActiveFilterChip,
  type SortDirection,
} from '../../shared/components/ui';
import { WorkspaceHeader } from '../../shared/components/WorkspaceHeader';
import { biText, getLocale, useI18n } from '../../shared/i18n';
import { formatVnd } from '../../shared/lib/format';
import {
  classifyDueState,
  formatAmountRangeLabel,
  formatDateRangeLabel,
  matchesAmountRange,
  matchesDateRange,
  readHashQuery,
  writeHashQuery,
  type DueStateFilter,
} from '../../shared/lib/listFilters';
import { getExpenseStatusMeta } from './expenseStatus';

type QueueTab = 'all' | 'attention' | 'ready' | 'proposed';
type QueueSortKey = 'dueDate' | 'amount';

function wsStagger(ms: number): CSSProperties {
  return { '--stagger-delay': `${ms}ms` } as CSSProperties;
}

export function ReviewQueuePage({
  session,
  onNavigate,
  onNotice,
}: {
  session: AuthSession;
  onNavigate: (hash: string) => void;
  onNotice: (text: string) => void;
}) {
  const { locale, bi } = useI18n();
  const cacheOwner = `${session.organizationId}:${session.subject}`;
  const cached = readViewCache<ExpenseRecord[]>(cacheOwner, 'review-queue');
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(cached ?? []);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const initialQuery = useMemo(() => readHashQuery('review-queue'), []);
  const [tab, setTab] = useState<QueueTab>(() => {
    const t = initialQuery.get('tab');
    return t === 'attention' || t === 'ready' || t === 'proposed' ? t : 'all';
  });
  const [vendorFilter, setVendorFilter] = useState(() => initialQuery.get('vendor') ?? '');
  const [dueStateFilter, setDueStateFilter] = useState<DueStateFilter>(() => {
    const d = initialQuery.get('due');
    return d === 'overdue' || d === 'due_soon' || d === 'upcoming' || d === 'none' ? d : 'all';
  });
  const [dueFrom, setDueFrom] = useState(() => initialQuery.get('dueFrom') ?? '');
  const [dueTo, setDueTo] = useState(() => initialQuery.get('dueTo') ?? '');
  const [minAmount, setMinAmount] = useState(() => initialQuery.get('minAmt') ?? '');
  const [maxAmount, setMaxAmount] = useState(() => initialQuery.get('maxAmt') ?? '');
  const [search, setSearch] = useState(() => initialQuery.get('q') ?? '');
  const [sortKey, setSortKey] = useState<QueueSortKey>(() =>
    initialQuery.get('sort') === 'amount' ? 'amount' : 'dueDate',
  );
  const [sortDir, setSortDir] = useState<SortDirection>(() => {
    const d = initialQuery.get('dir');
    return d === 'desc' || d === 'asc' ? d : 'asc';
  });
  const initialPage = useMemo(() => {
    const p = Number.parseInt(initialQuery.get('page') ?? '1', 10);
    return Number.isFinite(p) && p >= 1 ? p : 1;
  }, [initialQuery]);
  const tableTopRef = useRef<HTMLDivElement | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState<'propose' | 'approve' | null>(null);
  const [proposeStatus, setProposeStatus] = useState<Record<string, ActionMorphStatus>>({});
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
        const res = await expensesApi.listExpenses(undefined, signal);
        if (signal?.aborted) return;
        setExpenses(res.expenses);
        writeViewCache(cacheOwner, 'review-queue', res.expenses);
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        const msg =
          (err as Error).message ||
          biText(getLocale(), 'Không thể tải hàng đợi rà soát.', 'Unable to load review queue.');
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
    if (isViewCacheFresh(cacheOwner, 'review-queue', 25_000)) return;
    const controller = new AbortController();
    void load(Boolean(readViewCache(cacheOwner, 'review-queue')), controller.signal);
    return () => controller.abort();
  }, [cacheOwner, load]);

  const buckets = useMemo(() => {
    const attention = expenses.filter(e => e.status === 'mismatch' || e.status === 'failed');
    const ready = expenses.filter(e => e.status === 'matched');
    const proposed = expenses.filter(e => e.status === 'proposed');
    const all = [...attention, ...ready, ...proposed];
    return { all, attention, ready, proposed };
  }, [expenses]);

  const vendorOptions = useMemo(() => {
    const map = new Map<string, string>();
    for (const exp of buckets.all) {
      if (exp.vendorId && !map.has(exp.vendorId)) {
        map.set(exp.vendorId, exp.vendorName ?? exp.vendorId);
      }
    }
    return [
      { value: '', label: bi('Tất cả nhà cung cấp', 'All vendors') },
      ...[...map.entries()].map(([id, name]) => ({ value: id, label: name })),
    ];
  }, [bi, buckets.all]);

  const dueStateOptions = useMemo(
    () => [
      { value: 'all', label: bi('Mọi tình trạng hạn', 'Any due status') },
      { value: 'overdue', label: bi('Quá hạn', 'Overdue') },
      { value: 'due_soon', label: bi('Sắp đến hạn (≤ 7 ngày)', 'Due soon (≤ 7d)') },
      { value: 'upcoming', label: bi('Còn hạn (> 7 ngày)', 'Upcoming (> 7d)') },
      { value: 'none', label: bi('Chưa đặt hạn', 'No due date') },
    ],
    [bi],
  );

  const sortOptions = useMemo(
    () => [
      { value: 'dueDate:asc', label: bi('Hạn xử lý gần nhất', 'Due date soonest') },
      { value: 'dueDate:desc', label: bi('Hạn xử lý xa nhất', 'Due date latest') },
      { value: 'amount:desc', label: bi('Giá trị cao → thấp', 'Amount high → low') },
      { value: 'amount:asc', label: bi('Giá trị thấp → cao', 'Amount low → high') },
    ],
    [bi],
  );

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = buckets[tab].filter(exp => {
      if (vendorFilter && exp.vendorId !== vendorFilter) return false;
      if (dueStateFilter !== 'all') {
        const st = classifyDueState(exp.dueDate, exp.status === 'approved');
        if (st !== dueStateFilter) return false;
      }
      if (!matchesDateRange(exp.dueDate, dueFrom, dueTo)) return false;
      if (!matchesAmountRange(exp.expectedTotalVnd, minAmount, maxAmount)) return false;
      if (!q) return true;
      return (
        exp.code.toLowerCase().includes(q) ||
        exp.title.toLowerCase().includes(q) ||
        (exp.vendorName ?? '').toLowerCase().includes(q) ||
        (exp.vendorTaxCode ?? '').toLowerCase().includes(q)
      );
    });
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === 'amount') return (a.expectedTotalVnd - b.expectedTotalVnd) * dir;
      const da = a.dueDate ?? (dir === 1 ? '9999-12-31' : '');
      const db = b.dueDate ?? (dir === 1 ? '9999-12-31' : '');
      return da.localeCompare(db) * dir;
    });
  }, [buckets, tab, vendorFilter, dueStateFilter, dueFrom, dueTo, minAmount, maxAmount, search, sortDir, sortKey]);

  const filterResetKey = `${tab}|${vendorFilter}|${dueStateFilter}|${dueFrom}|${dueTo}|${minAmount}|${maxAmount}|${search}|${sortKey}|${sortDir}`;
  const pagination = usePaginationState({
    storageKey: 'review-queue',
    defaultPageSize: 10,
    initialPage,
    totalItems: visible.length,
    resetKey: filterResetKey,
  });

  const pagedVisible = useMemo(
    () => visible.slice(pagination.startIndex, pagination.endIndex),
    [visible, pagination.startIndex, pagination.endIndex],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('tab', tab);
    if (vendorFilter) params.set('vendor', vendorFilter);
    if (dueStateFilter !== 'all') params.set('due', dueStateFilter);
    if (dueFrom) params.set('dueFrom', dueFrom);
    if (dueTo) params.set('dueTo', dueTo);
    if (minAmount) params.set('minAmt', minAmount);
    if (maxAmount) params.set('maxAmt', maxAmount);
    if (sortKey !== 'dueDate') params.set('sort', sortKey);
    if (sortDir !== 'asc') params.set('dir', sortDir);
    if (search.trim()) params.set('q', search.trim());
    if (pagination.page > 1) params.set('page', String(pagination.page));
    writeHashQuery('review-queue', params);
  }, [tab, vendorFilter, dueStateFilter, dueFrom, dueTo, minAmount, maxAmount, sortKey, sortDir, search, pagination.page]);

  const clearAllFilters = () => {
    setVendorFilter('');
    setDueStateFilter('all');
    setDueFrom('');
    setDueTo('');
    setMinAmount('');
    setMaxAmount('');
    setSortKey('dueDate');
    setSortDir('asc');
    setSearch('');
  };

  const advancedFilterCount =
    (dueFrom || dueTo ? 1 : 0) +
    (minAmount || maxAmount ? 1 : 0) +
    (sortKey !== 'dueDate' || sortDir !== 'asc' ? 1 : 0);

  const activeChips: ActiveFilterChip[] = [];
  if (vendorFilter) {
    const vLabel = vendorOptions.find(o => o.value === vendorFilter)?.label ?? vendorFilter;
    activeChips.push({
      key: 'vendor',
      label: `${bi('NCC', 'Vendor')}: ${vLabel}`,
      onRemove: () => setVendorFilter(''),
    });
  }
  if (dueStateFilter !== 'all') {
    const dLabel = dueStateOptions.find(o => o.value === dueStateFilter)?.label ?? dueStateFilter;
    activeChips.push({
      key: 'due-state',
      label: `${bi('Hạn TT', 'Due')}: ${dLabel}`,
      onRemove: () => setDueStateFilter('all'),
    });
  }
  if (dueFrom || dueTo) {
    activeChips.push({
      key: 'due-range',
      label: `${bi('Hạn xử lý', 'Due date')}: ${formatDateRangeLabel(dueFrom, dueTo, locale)}`,
      onRemove: () => {
        setDueFrom('');
        setDueTo('');
      },
    });
  }
  if (minAmount || maxAmount) {
    activeChips.push({
      key: 'amount',
      label: `${bi('Giá trị', 'Amount')}: ${formatAmountRangeLabel(minAmount, maxAmount, locale)}`,
      onRemove: () => {
        setMinAmount('');
        setMaxAmount('');
      },
    });
  }
  if (sortKey !== 'dueDate' || sortDir !== 'asc') {
    const sLabel = sortOptions.find(o => o.value === `${sortKey}:${sortDir}`)?.label ?? `${sortKey}:${sortDir}`;
    activeChips.push({
      key: 'sort',
      label: `${bi('Sắp xếp', 'Sort')}: ${sLabel}`,
      onRemove: () => {
        setSortKey('dueDate');
        setSortDir('asc');
      },
    });
  }

  const toggleSort = (key: QueueSortKey) => {
    if (sortKey === key) setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    else {
      setSortKey(key);
      setSortDir(key === 'dueDate' ? 'asc' : 'desc');
    }
  };

  const allSelected = pagedVisible.length > 0 && pagedVisible.every(exp => selectedIds.has(exp.id));

  const toggleSelectAll = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allSelected) {
        for (const exp of pagedVisible) next.delete(exp.id);
      } else {
        for (const exp of pagedVisible) next.add(exp.id);
      }
      return next;
    });
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleBatch = async (kind: 'propose' | 'approve') => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setBatchBusy(kind);
    try {
      const res =
        kind === 'propose'
          ? await expensesApi.batchPropose({ expenseIds: ids })
          : await expensesApi.batchApprove({ expenseIds: ids });
      invalidateViewCache(cacheOwner);
      setSelectedIds(new Set());
      if (res.failed.length === 0) {
        onNotice(
          kind === 'propose'
            ? bi(`Đã đề xuất duyệt ${res.succeededIds.length} hồ sơ.`, `Proposed ${res.succeededIds.length} items.`)
            : bi(`Đã phê duyệt ${res.succeededIds.length} hồ sơ.`, `Approved ${res.succeededIds.length} items.`),
        );
      } else {
        onNotice(
          bi(
            `Thành công ${res.succeededIds.length}, bỏ qua ${res.failed.length} hồ sơ (${res.failed[0]?.reason ?? ''}).`,
            `Succeeded ${res.succeededIds.length}, skipped ${res.failed.length} (${res.failed[0]?.reason ?? ''}).`,
          ),
        );
      }
      await load(true);
    } catch (err) {
      onNotice((err as Error).message || bi('Không thể thực hiện thao tác hàng loạt.', 'Batch action failed.'));
    } finally {
      setBatchBusy(null);
    }
  };

  const handleQuickPropose = async (expense: ExpenseRecord) => {
    setProposeStatus(prev => ({ ...prev, [expense.id]: 'loading' }));
    try {
      await expensesApi.propose(expense.id);
      invalidateViewCache(cacheOwner);
      setProposeStatus(prev => ({ ...prev, [expense.id]: 'success' }));
      onNotice(
        bi(`Đã đề xuất phê duyệt hồ sơ ${expense.code}.`, `Proposed ${expense.code} for approval.`),
      );
      timersRef.current.push(
        window.setTimeout(() => {
          void load(true);
          setProposeStatus(prev => ({ ...prev, [expense.id]: 'idle' }));
        }, 800),
      );
    } catch (err) {
      setProposeStatus(prev => ({ ...prev, [expense.id]: 'error' }));
      onNotice((err as Error).message || bi('Không thể gửi đề xuất phê duyệt.', 'Unable to propose.'));
      timersRef.current.push(
        window.setTimeout(() => setProposeStatus(prev => ({ ...prev, [expense.id]: 'idle' })), 1800),
      );
    }
  };

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="fileCheck"
        title={bi('Hàng đợi rà soát & đối chiếu', 'Review & Reconciliation Queue')}
        subtitle={bi(
          'Tập trung toàn bộ hồ sơ lệch số liệu, lỗi OCR và hồ sơ khớp sẵn sàng đề xuất duyệt',
          'Central queue for amount variances, OCR errors and matched invoices ready for approval',
        )}
        badge={
          <Badge variant="chestnut">
            {buckets.all.length} {bi('hồ sơ cần xử lý', 'pending items')}
          </Badge>
        }
        actions={
          <Button
            variant="outline"
            size="sm"
            onClick={() => void load(expenses.length > 0)}
            loading={loading || refreshing}
          >
            {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
            <span>{bi('Làm mới', 'Refresh')}</span>
          </Button>
        }
      />

      <div className="page-block-enter mx-auto flex w-full max-w-[1600px] flex-col gap-5 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8">
        <SlowLoadingNotice visible={slow} onRetry={() => void load()} />
        {error && <ErrorMessage message={error} retry={() => void load()} />}

        <div className="grid gap-3 sm:grid-cols-3">
          <KpiCard
            tone="primary"
            style={wsStagger(0)}
            className="ws-stagger"
            label={bi('Khớp chuẩn · Chờ đề xuất', 'Matched · Ready to Propose')}
            value={buckets.ready.length}
            subtext={bi(
              'Có thể gửi đề xuất phê duyệt 1 chạm tới Quản trị viên',
              'Submit 1-click payout proposals to Admin',
            )}
            icon={<CheckCircle2 className="size-4" />}
            onClick={() => setTab('ready')}
          />

          <KpiCard
            tone="indigo"
            style={wsStagger(40)}
            className="ws-stagger"
            label={bi('Đã đề xuất · Chờ duyệt', 'Proposed · Pending Approval')}
            value={buckets.proposed.length}
            subtext={
              session.role === 'admin'
                ? bi('Sẵn sàng phê duyệt hoặc yêu cầu nộp lại', 'Ready to approve or request resubmission')
                : bi('Đang chờ Quản trị viên xác nhận', 'Awaiting Admin sign-off')
            }
            icon={<Clock className="size-4" />}
            onClick={() => setTab('proposed')}
          />

          <KpiCard
            tone="rose"
            style={wsStagger(80)}
            className="ws-stagger"
            label={bi('Cần kiểm tra lệch / lỗi OCR', 'Mismatch / OCR Error')}
            value={buckets.attention.length}
            subtext={bi(
              'Hồ sơ phát hiện chênh lệch 8 trường hoặc lỗi trích xuất',
              'Invoices with 8-field variances or extraction errors',
            )}
            icon={<AlertTriangle className="size-4" />}
            onClick={() => setTab('attention')}
          />
        </div>

        <div ref={tableTopRef}>
        <FolderTabsCard<QueueTab>
          ariaLabel={bi('Phân nhóm hàng đợi rà soát', 'Filter review queue')}
          value={tab}
          onChange={setTab}
          items={[
            { value: 'all', label: bi('Tất cả', 'All'), count: buckets.all.length },
            { value: 'attention', label: bi('Lệch & Lỗi OCR', 'Mismatch & Error'), count: buckets.attention.length },
            { value: 'ready', label: bi('Sẵn sàng đề xuất', 'Ready to Propose'), count: buckets.ready.length },
            { value: 'proposed', label: bi('Chờ phê duyệt', 'Pending Approval'), count: buckets.proposed.length },
          ]}
          toolbar={
            <div className="flex w-full flex-col gap-2">
              <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <span className="text-[13px] text-muted-foreground">
                    {bi('Hiển thị', 'Showing')}{' '}
                    <strong className="font-semibold text-foreground tabular-nums">{visible.length}</strong>{' '}
                    {bi('hồ sơ ưu tiên', 'priority records')}
                  </span>
                  {vendorOptions.length > 1 && (
                    <div className="w-full sm:w-48">
                      <AppSelect
                        value={vendorFilter}
                        onValueChange={setVendorFilter}
                        options={vendorOptions}
                        ariaLabel={bi('Lọc theo nhà cung cấp', 'Filter by vendor')}
                        className="h-9 text-xs"
                      />
                    </div>
                  )}
                  <div className="w-full sm:w-44">
                    <AppSelect
                      value={dueStateFilter}
                      onValueChange={val => setDueStateFilter(val as DueStateFilter)}
                      options={dueStateOptions}
                      ariaLabel={bi('Lọc tình trạng hạn', 'Filter by due status')}
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-64">
                    <Input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder={bi('Tìm mã chi phí, tiêu đề, NCC…', 'Search code, title, vendor…')}
                      startIcon={<Search className="size-4" aria-hidden="true" />}
                      className="h-9 text-sm"
                    />
                  </div>
                  <ListFilterPanel
                    activeCount={advancedFilterCount}
                    onResetAll={clearAllFilters}
                    title={bi('Lọc hàng đợi nâng cao', 'Advanced Queue Filters')}
                  >
                    <DateRangeFilter
                      label={bi('Khoảng hạn xử lý', 'Due Date Range')}
                      fromValue={dueFrom}
                      toValue={dueTo}
                      onChange={(f, t) => {
                        setDueFrom(f);
                        setDueTo(t);
                      }}
                      presets
                      idPrefix="queue-due"
                    />
                    <AmountRangeFilter
                      label={bi('Khoảng giá trị dự kiến (VNĐ)', 'Expected Amount Range (VND)')}
                      minValue={minAmount}
                      maxValue={maxAmount}
                      onChange={(min, max) => {
                        setMinAmount(min);
                        setMaxAmount(max);
                      }}
                    />
                    <div className="space-y-1.5">
                      <Label className="text-xs font-medium text-foreground">
                        {bi('Sắp xếp', 'Sort by')}
                      </Label>
                      <AppSelect
                        value={`${sortKey}:${sortDir}`}
                        onValueChange={val => {
                          const [k, d] = val.split(':') as [QueueSortKey, SortDirection];
                          setSortKey(k);
                          setSortDir(d);
                        }}
                        options={sortOptions}
                        ariaLabel={bi('Sắp xếp hàng đợi', 'Sort queue')}
                        className="h-9 text-xs"
                      />
                    </div>
                  </ListFilterPanel>
                </div>
              </div>
              <ActiveFilterChips chips={activeChips} onClearAll={clearAllFilters} className="border-t-0 px-0 py-0 sm:px-0" />
            </div>
          }
        >
          {loading ? (
            <TableRowsSkeleton rows={5} columns={7} />
          ) : visible.length === 0 ? (
            <EmptyState
              title={bi('Hàng đợi rà soát đang sạch sẽ', 'Review queue is clear')}
              description={
                activeChips.length > 0 || search.trim()
                  ? bi(
                      'Không có hồ sơ nào khớp bộ lọc hiện tại. Thử xóa bộ lọc để xem toàn bộ hàng đợi.',
                      'No records match current filters. Clear filters to view the full queue.',
                    )
                  : bi(
                      'Không còn hồ sơ nào ở nhóm này cần xử lý. Mọi hóa đơn khớp hoặc mới tải lên sẽ tự động xuất hiện tại đây.',
                      'No records left in this bucket. Newly extracted or flagged invoices will appear here automatically.',
                    )
              }
              action={
                activeChips.length > 0 || search.trim() ? (
                  <Button variant="outline" size="sm" onClick={clearAllFilters}>
                    {bi('Xóa bộ lọc', 'Clear filters')}
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => onNavigate('expenses')}>
                    <ClipboardCheck className="size-4" aria-hidden="true" />
                    <span>{bi('Xem toàn bộ chi phí', 'View all expenses')}</span>
                  </Button>
                )
              }
            />
          ) : (
            <>
              {/* Mobile Stacked Cards */}
              <div className="divide-y divide-border md:hidden" data-testid="review-queue-mobile-cards">
                {pagedVisible.map(exp => {
                  const meta = getExpenseStatusMeta(exp.status, locale);
                  const canQuickPropose = exp.status === 'matched';
                  return (
                    <div
                      key={exp.id}
                      onClick={() => onNavigate(`expenses/${exp.id}`)}
                      className="flex cursor-pointer flex-col gap-2.5 px-3.5 py-3.5 transition-colors active:bg-muted/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2" onClick={e => e.stopPropagation()}>
                          <Checkbox
                            checked={selectedIds.has(exp.id)}
                            onCheckedChange={() => toggleSelectRow(exp.id)}
                            aria-label={`${bi('Chọn', 'Select')} ${exp.code}`}
                          />
                          <span className="truncate font-mono text-[12.5px] font-semibold text-foreground">
                            {exp.code}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Badge variant={meta.variant}>{meta.label}</Badge>
                          {canQuickPropose && (
                            <RowActionMenu
                              label={bi(`Thao tác cho ${exp.code}`, `Actions for ${exp.code}`)}
                              data-testid={`review-mobile-menu-${exp.id}`}
                              items={[
                                {
                                  id: 'propose',
                                  label: bi('Đề xuất duyệt', 'Propose approval'),
                                  icon: <Send className="size-4 text-primary" aria-hidden="true" />,
                                  disabled: (proposeStatus[exp.id] ?? 'idle') === 'loading',
                                  onSelect: () => void handleQuickPropose(exp),
                                },
                                {
                                  id: 'review',
                                  label: bi('Đối chiếu chi tiết', 'Review details'),
                                  icon: <ArrowRight className="size-4 text-muted-foreground" aria-hidden="true" />,
                                  onSelect: () => onNavigate(`expenses/${exp.id}`),
                                },
                              ]}
                            />
                          )}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onNavigate(`expenses/${exp.id}`);
                        }}
                        className="line-clamp-2 cursor-pointer text-left text-[14px] font-medium leading-snug text-foreground focus-visible:outline-none focus-visible:underline"
                      >
                        {exp.title}
                      </button>
                      <div className="flex items-start justify-between gap-2 text-[12px] text-muted-foreground">
                        <div className="min-w-0">
                          <div className="truncate">{exp.vendorName ?? '—'}</div>
                          {exp.vendorTaxCode && (
                            <div className="font-mono text-[11px]">
                              {bi('MST', 'Tax ID')} {exp.vendorTaxCode}
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[14px] font-semibold tabular-nums text-foreground">
                          {formatVnd(exp.expectedTotalVnd, locale)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <DueDateIndicator dueDate={exp.dueDate} completed={exp.status === 'approved'} emptyLabel="—" />
                      </div>
                      {!canQuickPropose && (
                        <div className="flex justify-end pt-0.5" onClick={e => e.stopPropagation()}>
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onNavigate(`expenses/${exp.id}`)}
                            className="gap-1"
                          >
                            <span>{bi('Đối chiếu', 'Review')}</span>
                            <ArrowRight className="size-3.5" aria-hidden="true" />
                          </Button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block">
                <Table embedded>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-10">
                    <Checkbox
                      checked={allSelected}
                      onCheckedChange={toggleSelectAll}
                      aria-label={bi('Chọn toàn bộ hàng đợi', 'Select all queue rows')}
                    />
                  </TableHead>
                  <TableHead>{bi('Hồ sơ chi phí', 'Expense')}</TableHead>
                  <TableHead>{bi('Nhà cung cấp', 'Vendor')}</TableHead>
                  <SortableTableHead
                    label={bi('Giá trị dự kiến', 'Expected Total')}
                    active={sortKey === 'amount'}
                    direction={sortDir}
                    onSort={() => toggleSort('amount')}
                    align="right"
                  />
                  <SortableTableHead
                    label={bi('Hạn xử lý', 'Due Date')}
                    active={sortKey === 'dueDate'}
                    direction={sortDir}
                    onSort={() => toggleSort('dueDate')}
                  />
                  <TableHead>{bi('Trạng thái', 'Status')}</TableHead>
                  <TableHead className="text-right">{bi('Hành động', 'Actions')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {pagedVisible.map(exp => {
                  const meta = getExpenseStatusMeta(exp.status, locale);
                  const canQuickPropose = exp.status === 'matched';
                  return (
                    <TableRow
                      key={exp.id}
                      tabIndex={0}
                      onClick={() => onNavigate(`expenses/${exp.id}`)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          onNavigate(`expenses/${exp.id}`);
                        }
                      }}
                      className="group cursor-pointer"
                    >
                      <TableCell onClick={e => e.stopPropagation()}>
                        <Checkbox
                          checked={selectedIds.has(exp.id)}
                          onCheckedChange={() => toggleSelectRow(exp.id)}
                          aria-label={`${bi('Chọn', 'Select')} ${exp.code}`}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="whitespace-nowrap font-mono text-[12.5px] font-semibold text-foreground">
                          {exp.code}
                        </div>
                        <div
                          className="mt-0.5 max-w-[280px] truncate font-medium text-foreground xl:max-w-[400px]"
                          title={exp.title}
                        >
                          {exp.title}
                        </div>
                      </TableCell>
                      <TableCell>
                        <div
                          className="max-w-[220px] truncate font-medium text-foreground xl:max-w-[320px]"
                          title={exp.vendorName ?? '—'}
                        >
                          {exp.vendorName ?? '—'}
                        </div>
                        {exp.vendorTaxCode && (
                          <div className="whitespace-nowrap font-mono text-[12px] text-muted-foreground">
                            {bi('MST', 'Tax ID')} {exp.vendorTaxCode}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right font-mono font-semibold tabular-nums">
                        {formatVnd(exp.expectedTotalVnd, locale)}
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <DueDateIndicator dueDate={exp.dueDate} completed={exp.status === 'approved'} emptyLabel="—" />
                      </TableCell>
                      <TableCell className="whitespace-nowrap">
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-right" onClick={e => e.stopPropagation()}>
                        <div className="inline-flex items-center justify-end gap-2">
                          {canQuickPropose && (
                            <ActionMorphPill
                              size="sm"
                              status={proposeStatus[exp.id] ?? 'idle'}
                              idleLabel={bi('Đề xuất duyệt', 'Propose')}
                              loadingLabel={bi('Đang gửi…', 'Submitting…')}
                              successLabel={bi('Đã đề xuất', 'Proposed')}
                              idleIcon={<Send className="size-3.5" aria-hidden="true" />}
                              onClick={() => void handleQuickPropose(exp)}
                            />
                          )}
                          <Button
                            variant="ghost"
                            size="sm"
                            onClick={() => onNavigate(`expenses/${exp.id}`)}
                            className="gap-1"
                          >
                            <span>{bi('Đối chiếu', 'Review')}</span>
                            <ArrowRight
                              className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                              aria-hidden="true"
                            />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
              </div>
              <DataPagination
                page={pagination.page}
                pageSize={pagination.pageSize}
                totalItems={visible.length}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
                itemLabel={bi('hồ sơ', 'records')}
                scrollTargetRef={tableTopRef}
              />
            </>
          )}
        </FolderTabsCard>
        </div>
      </div>

      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label={bi('Thao tác hàng loạt hàng đợi', 'Queue batch actions')}
          className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] left-1/2 z-50 flex w-[calc(100vw-24px)] max-w-[540px] -translate-x-1/2 flex-wrap items-center justify-between gap-2 rounded-2xl border border-primary/35 bg-card/95 px-3.5 py-2.5 shadow-2xl backdrop-blur-md md:bottom-5 md:w-auto md:max-w-[calc(100vw-32px)] md:justify-center md:px-4"
        >
          <span className="font-mono text-xs font-semibold text-foreground tabular-nums">
            {bi(`Đã chọn ${selectedIds.size} hồ sơ`, `${selectedIds.size} selected`)}
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={batchBusy === 'propose'}
            disabled={batchBusy !== null}
            onClick={() => void handleBatch('propose')}
          >
            <Send className="size-3.5" aria-hidden="true" />
            <span>{bi('Đề xuất duyệt', 'Batch Propose')}</span>
          </Button>
          {session.role === 'admin' && (
            <Button
              size="sm"
              loading={batchBusy === 'approve'}
              disabled={batchBusy !== null}
              onClick={() => void handleBatch('approve')}
            >
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              <span>{bi('Phê duyệt sạch', 'Batch Approve')}</span>
            </Button>
          )}
          <Button
            size="sm"
            variant="ghost"
            onClick={() => setSelectedIds(new Set())}
            aria-label={bi('Bỏ chọn tất cả', 'Clear selection')}
          >
            <X className="size-3.5" aria-hidden="true" />
          </Button>
        </div>
      )}
    </section>
  );
}
