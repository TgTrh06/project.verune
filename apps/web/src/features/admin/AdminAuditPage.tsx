import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AuditEventRecord, ChainVerifyResult } from '@verune/contracts';
import {
  CheckCircle2,
  Download,
  ExternalLink,
  FileJson2,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import type { AuthSession } from '../../shared/auth/auth';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import {
  ActionMorphPill,
  ActiveFilterChips,
  AppSelect,
  Badge,
  Button,
  Card,
  CopyButton,
  DataPagination,
  DateRangeFilter,
  EmptyState,
  ErrorMessage,
  Input,
  Label,
  ListFilterPanel,
  RowActionMenu,
  Sheet,
  SlowLoadingNotice,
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
} from '../../shared/components/ui';
import { WorkspaceHeader } from '../../shared/components/WorkspaceHeader';
import { biText, getLocale, useI18n } from '../../shared/i18n';
import { formatDateTimeVi } from '../../shared/lib/format';
import {
  formatDateRangeLabel,
  readHashQuery,
  writeHashQuery,
} from '../../shared/lib/listFilters';

const COMMON_ACTION_PRESETS = [
  'EXPENSE_CREATED',
  'INVOICE_UPLOADED',
  'EXPENSE_PROPOSED',
  'EXPENSE_DECIDED',
  'USER_CREATED',
  'USER_ROLE_UPDATED',
  'POLICY_UPDATED',
];

export function AdminAuditPage({
  session,
  onNavigate,
  onNotice,
}: {
  session: AuthSession;
  onNavigate?: (hash: string) => void;
  onNotice: (text: string) => void;
}) {
  const { locale, bi } = useI18n();
  const initialQuery = useMemo(() => readHashQuery('audit'), []);
  const [events, setEvents] = useState<AuditEventRecord[]>([]);
  const [total, setTotal] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [verifyStatus, setVerifyStatus] = useState<ActionMorphStatus>('idle');
  const [verification, setVerification] = useState<ChainVerifyResult | null>(null);
  const [query, setQuery] = useState(() => initialQuery.get('q') ?? '');
  const [debouncedQuery, setDebouncedQuery] = useState(() => initialQuery.get('q') ?? '');
  const [targetTypeFilter, setTargetTypeFilter] = useState(() => initialQuery.get('target') ?? 'all');
  const [actorRoleFilter, setActorRoleFilter] = useState(() => initialQuery.get('role') ?? 'all');
  const [actionFilter, setActionFilter] = useState(() => initialQuery.get('action') ?? '');
  const [debouncedAction, setDebouncedAction] = useState(() => initialQuery.get('action') ?? '');
  const [dateFrom, setDateFrom] = useState(() => initialQuery.get('from') ?? '');
  const [dateTo, setDateTo] = useState(() => initialQuery.get('to') ?? '');
  const [inspected, setInspected] = useState<AuditEventRecord | null>(null);
  const tableTopRef = useRef<HTMLDivElement | null>(null);
  const initialPage = useMemo(() => {
    const p = Number.parseInt(initialQuery.get('page') ?? '1', 10);
    return Number.isFinite(p) && p >= 1 ? p : 1;
  }, [initialQuery]);
  const slow = useSlowLoading(loading, 4000);
  const timersRef = useRef<number[]>([]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedQuery(query.trim()), 280);
    return () => window.clearTimeout(t);
  }, [query]);

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedAction(actionFilter.trim()), 280);
    return () => window.clearTimeout(t);
  }, [actionFilter]);

  const filterResetKey = `${debouncedQuery}|${targetTypeFilter}|${actorRoleFilter}|${debouncedAction}|${dateFrom}|${dateTo}`;
  const pagination = usePaginationState({
    storageKey: 'admin-audit',
    defaultPageSize: 20,
    initialPage,
    totalItems: total,
    resetKey: filterResetKey,
  });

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
        const offset = (pagination.page - 1) * pagination.pageSize;
        const res = await expensesApi.listAuditEvents(
          pagination.pageSize,
          offset,
          signal,
          {
            q: debouncedQuery || undefined,
            targetType: targetTypeFilter !== 'all' ? targetTypeFilter : undefined,
            actorRole: actorRoleFilter !== 'all' ? actorRoleFilter : undefined,
            action: debouncedAction || undefined,
            from: dateFrom || undefined,
            to: dateTo || undefined,
          },
        );
        if (signal?.aborted) return;
        const nextTotal = res.total ?? res.events.length;
        setEvents(res.events);
        setTotal(nextTotal);
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        const msg =
          (err as Error).message ||
          biText(getLocale(), 'Không thể tải sổ nhật ký kiểm toán.', 'Unable to load audit ledger.');
        setError(msg);
        onNotice(msg);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [
      pagination.page,
      pagination.pageSize,
      debouncedQuery,
      targetTypeFilter,
      actorRoleFilter,
      debouncedAction,
      dateFrom,
      dateTo,
      onNotice,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(events.length > 0, controller.signal);
    return () => controller.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  useEffect(() => {
    const params = new URLSearchParams();
    if (query.trim()) params.set('q', query.trim());
    if (targetTypeFilter !== 'all') params.set('target', targetTypeFilter);
    if (actorRoleFilter !== 'all') params.set('role', actorRoleFilter);
    if (actionFilter.trim()) params.set('action', actionFilter.trim());
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    if (pagination.page > 1) params.set('page', String(pagination.page));
    writeHashQuery('audit', params);
  }, [query, targetTypeFilter, actorRoleFilter, actionFilter, dateFrom, dateTo, pagination.page]);

  const targetTypeOptions = useMemo(
    () => [
      { value: 'all', label: bi('Mọi đối tượng', 'All targets') },
      { value: 'expense', label: bi('Chi phí (expense)', 'Expense') },
      { value: 'invoice', label: bi('Hóa đơn (invoice)', 'Invoice') },
      { value: 'user', label: bi('Thành viên (user)', 'User') },
      { value: 'vendor', label: bi('Nhà cung cấp (vendor)', 'Vendor') },
      { value: 'watchlist', label: 'Watchlist' },
      { value: 'organization', label: bi('Tổ chức / Chính sách', 'Organization') },
      { value: 'auth', label: bi('Xác thực (auth)', 'Auth') },
    ],
    [bi],
  );

  const actorRoleOptions = useMemo(
    () => [
      { value: 'all', label: bi('Mọi vai trò', 'All roles') },
      { value: 'admin', label: bi('Quản trị viên', 'Admin') },
      { value: 'accountant', label: bi('Kế toán', 'Accountant') },
      { value: 'vendor', label: bi('Nhà cung cấp', 'Vendor') },
      { value: 'system', label: bi('Hệ thống (system)', 'System') },
    ],
    [bi],
  );

  const clearAllFilters = () => {
    setQuery('');
    setDebouncedQuery('');
    setTargetTypeFilter('all');
    setActorRoleFilter('all');
    setActionFilter('');
    setDebouncedAction('');
    setDateFrom('');
    setDateTo('');
  };

  const advancedCount = (actionFilter.trim() ? 1 : 0) + (dateFrom || dateTo ? 1 : 0);
  const activeChips: ActiveFilterChip[] = [];
  if (targetTypeFilter !== 'all') {
    activeChips.push({
      key: 'target',
      label: `${bi('Đối tượng', 'Target')}: ${targetTypeFilter}`,
      onRemove: () => setTargetTypeFilter('all'),
    });
  }
  if (actorRoleFilter !== 'all') {
    activeChips.push({
      key: 'role',
      label: `${bi('Vai trò', 'Role')}: ${actorRoleFilter}`,
      onRemove: () => setActorRoleFilter('all'),
    });
  }
  if (actionFilter.trim()) {
    activeChips.push({
      key: 'action',
      label: `${bi('Hành động', 'Action')}: ${actionFilter.trim()}`,
      onRemove: () => {
        setActionFilter('');
        setDebouncedAction('');
      },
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
  const hasFilters = Boolean(query.trim()) || activeChips.length > 0;

  const handleVerify = async () => {
    setVerifyStatus('loading');
    try {
      const result = await expensesApi.verifyAuditChain();
      setVerification(result);
      setVerifyStatus(result.valid ? 'success' : 'error');
      onNotice(
        result.valid
          ? bi(
              `Chuỗi băm SHA-256 toàn vẹn (${result.checkedCount} bản ghi hợp lệ).`,
              `SHA-256 chain intact (${result.checkedCount} verified events).`,
            )
          : bi(
              `Phát hiện sai lệch toàn vẹn tại sự kiện #${result.brokenAtSeq ?? 'không xác định'}!`,
              `Integrity break detected at event #${result.brokenAtSeq ?? 'unknown'}!`,
            ),
      );
      timersRef.current.push(window.setTimeout(() => setVerifyStatus('idle'), 3000));
    } catch (err) {
      setVerifyStatus('error');
      onNotice((err as Error).message || bi('Không thể xác minh chuỗi băm.', 'Unable to verify hash chain.'));
      timersRef.current.push(window.setTimeout(() => setVerifyStatus('idle'), 2200));
    }
  };

  const filtered = events;

  const inspectedPayloadJson = useMemo(
    () => (inspected ? JSON.stringify(inspected.payload ?? {}, null, 2) : ''),
    [inspected],
  );

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="shield"
        title={bi('Sổ nhật ký kiểm toán SHA-256', 'SHA-256 Audit Ledger')}
        subtitle={bi(
          'Mọi thao tác quan trọng (chi phí, tài khoản, phân quyền, chính sách duyệt) đều nối chuỗi băm chống giả mạo',
          'Every critical action (expenses, members, roles, approval policy) is sealed in a tamper-evident SHA-256 hash chain',
        )}
        badge={
          <span className="rounded-md border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
            {loading ? '…' : `${total} ${bi('sự kiện', 'events')}`}
          </span>
        }
        actions={
          <div className="flex w-full flex-wrap items-center justify-end gap-2 md:w-auto">
            <div className="hidden md:contents">
              <Button
                variant="outline"
                size="sm"
                onClick={() => void load(events.length > 0)}
                loading={loading || refreshing}
              >
                {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
                <span>{bi('Làm mới', 'Refresh')}</span>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={expensesApi.auditExportUrl('csv')} target="_blank" rel="noreferrer">
                  <Download className="size-3.5" aria-hidden="true" />
                  <span>{bi('Xuất CSV', 'Export CSV')}</span>
                </a>
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={expensesApi.auditExportUrl('json')} target="_blank" rel="noreferrer">
                  <Download className="size-3.5" aria-hidden="true" />
                  <span>{bi('Xuất JSON', 'Export JSON')}</span>
                </a>
              </Button>
            </div>
            <div className="md:hidden">
              <RowActionMenu
                label={bi('Thao tác kiểm toán khác', 'More audit actions')}
                data-testid="audit-mobile-actions"
                items={[
                  {
                    id: 'refresh',
                    label: bi('Làm mới nhật ký', 'Refresh ledger'),
                    icon: <RefreshCw className="size-4 text-muted-foreground" aria-hidden="true" />,
                    onSelect: () => void load(events.length > 0),
                  },
                  {
                    id: 'export-csv',
                    label: bi('Xuất CSV', 'Export CSV'),
                    icon: <Download className="size-4 text-muted-foreground" aria-hidden="true" />,
                    href: expensesApi.auditExportUrl('csv'),
                    target: '_blank',
                  },
                  {
                    id: 'export-json',
                    label: bi('Xuất JSON', 'Export JSON'),
                    icon: <Download className="size-4 text-muted-foreground" aria-hidden="true" />,
                    href: expensesApi.auditExportUrl('json'),
                    target: '_blank',
                  },
                ]}
              />
            </div>
            <ActionMorphPill
              size="sm"
              status={verifyStatus}
              idleLabel={bi('Xác minh chuỗi băm', 'Verify Hash Chain')}
              loadingLabel={bi('Đang kiểm tra…', 'Verifying…')}
              successLabel={bi('Toàn vẹn 100%', '100% Intact')}
              errorLabel={bi('Phát hiện sai lệch!', 'Tamper Detected!')}
              idleIcon={<ShieldCheck className="size-3.5" aria-hidden="true" />}
              onClick={() => void handleVerify()}
            />
          </div>
        }
      />

      <div className="page-block-enter mx-auto flex w-full max-w-[1600px] flex-col gap-4 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8">
        <SlowLoadingNotice visible={slow} onRetry={() => void load()} />
        {error && <ErrorMessage message={error} retry={() => void load()} />}

        {verification && (
          <Card
            className={
              verification.valid
                ? 'page-enter border-emerald/35 bg-emerald-soft/60 p-4 text-[13.5px]'
                : 'page-enter border-rose/40 bg-rose-soft/75 p-4 text-[13.5px]'
            }
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-foreground">
                {verification.valid ? (
                  <CheckCircle2 className="size-4 text-emerald" aria-hidden="true" />
                ) : (
                  <ShieldAlert className="size-4 text-rose" aria-hidden="true" />
                )}
                <span>
                  {verification.valid
                    ? bi(
                        `Chuỗi băm SHA-256 hợp lệ — đã xác minh ${verification.checkedCount} sự kiện liên tiếp.`,
                        `SHA-256 hash chain verified — ${verification.checkedCount} consecutive events intact.`,
                      )
                    : bi(
                        `Cảnh báo: Chuỗi băm bị gián đoạn tại sự kiện #${verification.brokenAtSeq ?? '?'}.`,
                        `Warning: Hash chain integrity broken at event #${verification.brokenAtSeq ?? '?'}.`,
                      )}
                </span>
              </div>
              {verification.headHash && (
                <div className="flex items-center gap-1.5 font-mono text-[12.5px] text-muted-foreground">
                  <span>Head: {verification.headHash.slice(0, 16)}…</span>
                  <CopyButton
                    value={verification.headHash}
                    label={bi('Sao chép Head Hash', 'Copy Head Hash')}
                    compact
                  />
                </div>
              )}
            </div>
          </Card>
        )}

        <div ref={tableTopRef} className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
              <div className="w-full sm:w-48">
                <AppSelect
                  value={targetTypeFilter}
                  onValueChange={setTargetTypeFilter}
                  options={targetTypeOptions}
                  ariaLabel={bi('Lọc theo đối tượng', 'Filter by target type')}
                  className="h-9 text-xs"
                />
              </div>
              <div className="w-full sm:w-40">
                <AppSelect
                  value={actorRoleFilter}
                  onValueChange={setActorRoleFilter}
                  options={actorRoleOptions}
                  ariaLabel={bi('Lọc theo vai trò thực hiện', 'Filter by actor role')}
                  className="h-9 text-xs"
                />
              </div>
            </div>
            <div className="flex w-full items-center gap-2 sm:w-auto">
              <div className="min-w-0 flex-1 sm:w-72">
                <Input
                  value={query}
                  onChange={e => setQuery(e.target.value)}
                  placeholder={bi(
                    'Tìm hành động, người thực hiện, mã băm…',
                    'Search action, actor, email, hash…',
                  )}
                  startIcon={<Search className="size-4" aria-hidden="true" />}
                  className="h-9 text-sm"
                />
              </div>
              <ListFilterPanel
                activeCount={advancedCount}
                onResetAll={clearAllFilters}
                title={bi('Lọc nhật ký nâng cao', 'Advanced Audit Filters')}
              >
                <div className="space-y-1.5">
                  <Label className="text-xs font-medium text-foreground">
                    {bi('Mã hành động (action)', 'Action code')}
                  </Label>
                  <Input
                    value={actionFilter}
                    onChange={e => setActionFilter(e.target.value)}
                    placeholder={bi('VD: EXPENSE_DECIDED, USER_…', 'e.g. EXPENSE_DECIDED, USER_…')}
                    className="h-9 font-mono text-xs"
                  />
                  <div className="flex flex-wrap gap-1 pt-0.5">
                    {COMMON_ACTION_PRESETS.map(preset => (
                      <button
                        key={preset}
                        type="button"
                        onClick={() => setActionFilter(prev => (prev === preset ? '' : preset))}
                        className="cursor-pointer rounded border border-border bg-card px-1.5 py-0.5 font-mono text-[10.5px] text-muted-foreground transition-colors hover:border-primary/45 hover:text-primary"
                      >
                        {preset}
                      </button>
                    ))}
                  </div>
                </div>
                <DateRangeFilter
                  label={bi('Khoảng thời gian sự kiện', 'Event Date Range')}
                  fromValue={dateFrom}
                  toValue={dateTo}
                  onChange={(f, t) => {
                    setDateFrom(f);
                    setDateTo(t);
                  }}
                  presets
                  idPrefix="audit-date"
                />
              </ListFilterPanel>
            </div>
          </div>
          <ActiveFilterChips chips={activeChips} onClearAll={clearAllFilters} className="border-t-0 px-0 py-0 sm:px-0" />
          <div className="text-right text-[11.5px] text-muted-foreground">
            {bi('Nhấn vào bất kỳ dòng nào để soi chi tiết JSON payload', 'Click any row to inspect full JSON payload')}
          </div>
        </div>

        <div className="overflow-hidden rounded-xl border border-border bg-card shadow-panel">
          {loading ? (
            <TableRowsSkeleton rows={6} columns={6} />
          ) : filtered.length === 0 ? (
            <EmptyState
              title={
                hasFilters
                  ? bi('Không có bản ghi khớp bộ lọc', 'No audit events match this filter')
                  : bi('Chưa có sự kiện kiểm toán nào', 'No audit events recorded yet')
              }
              description={
                hasFilters
                  ? bi(
                      'Thử xóa bộ lọc tìm kiếm để hiển thị toàn bộ chuỗi băm SHA-256.',
                      'Clear filters to view the full SHA-256 audit chain.',
                    )
                  : bi(
                      'Mọi thao tác tạo khoản chi, tải hóa đơn, phê duyệt hay thay đổi thành viên sẽ tự động ghi nhận tại đây.',
                      'Every expense, invoice, approval, or member action is automatically logged here.',
                    )
              }
              action={
                hasFilters ? (
                  <Button size="sm" variant="outline" onClick={clearAllFilters}>
                    {bi('Xóa bộ lọc', 'Clear filters')}
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <>
              <div className="border-b border-border/60 bg-muted/20 px-3.5 py-1.5 text-center text-[11px] font-medium text-muted-foreground md:hidden">
                {bi('← Vuốt ngang để xem chuỗi băm SHA-256 →', '← Swipe horizontally to inspect SHA-256 chain →')}
              </div>
              <Table embedded>
                <TableHeader>
                  <TableRow>
                    <TableHead className="sticky left-0 z-10 bg-muted/95 shadow-[2px_0_6px_-2px_rgba(0,0,0,0.08)]">#</TableHead>
                    <TableHead>{bi('Thời điểm', 'Timestamp')}</TableHead>
                    <TableHead>{bi('Hành động', 'Action')}</TableHead>
                    <TableHead>{bi('Đối tượng', 'Target')}</TableHead>
                    <TableHead>{bi('Người thực hiện', 'Actor')}</TableHead>
                    <TableHead>{bi('Liên kết băm (prev → event)', 'Hash Chain (prev → event)')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filtered.map(ev => {
                    const isExpenseLink = ev.targetType === 'expense' && ev.targetId && Boolean(onNavigate);
                    return (
                      <TableRow
                        key={ev.id}
                        tabIndex={0}
                        onClick={() => setInspected(ev)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setInspected(ev);
                          }
                        }}
                        className="cursor-pointer"
                      >
                        <TableCell className="sticky left-0 z-10 whitespace-nowrap bg-card font-mono text-[13px] text-muted-foreground tabular-nums shadow-[2px_0_6px_-2px_rgba(0,0,0,0.08)]">
                          #{ev.seq}
                        </TableCell>
                        <TableCell className="whitespace-nowrap font-mono text-[13px] text-muted-foreground tabular-nums">
                          {formatDateTimeVi(ev.createdAt, locale)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant="secondary" className="font-mono text-[12px]">
                            {ev.action}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-foreground">
                          {isExpenseLink ? (
                            <button
                              type="button"
                              onClick={e => {
                                e.stopPropagation();
                                onNavigate?.(`expenses/${ev.targetId}`);
                              }}
                              className="inline-flex cursor-pointer items-center gap-1 font-medium text-primary hover:underline"
                            >
                              <span>{ev.targetType}</span>
                              <span className="font-mono text-[12px]">{ev.targetId.slice(0, 8)}</span>
                              <ExternalLink className="size-3" aria-hidden="true" />
                            </button>
                          ) : (
                            <>
                              <span>{ev.targetType}</span>
                              {ev.targetId && (
                                <span className="ml-1.5 font-mono text-[12px] text-muted-foreground">
                                  {ev.targetId.slice(0, 8)}
                                </span>
                              )}
                            </>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          {ev.actorName ? (
                            <div>
                              <div className="text-[13px] font-medium text-foreground">{ev.actorName}</div>
                              <div className="font-mono text-[11.5px] text-muted-foreground">
                                {ev.actorEmail || ev.actorRole}
                              </div>
                            </div>
                          ) : (
                            <div className="text-muted-foreground">
                              <span>{ev.actorRole}</span>
                              {ev.actorId && (
                                <span className="ml-1.5 font-mono text-[12px]">{ev.actorId.slice(0, 8)}</span>
                              )}
                            </div>
                          )}
                        </TableCell>
                        <TableCell
                          className="whitespace-nowrap font-mono text-[12.5px] text-muted-foreground"
                          onClick={e => e.stopPropagation()}
                        >
                          <div className="inline-flex items-center gap-1.5">
                            <span>{ev.prevHash.slice(0, 8)}</span>
                            <span className="text-foreground">→</span>
                            <span className="text-foreground">{ev.eventHash.slice(0, 12)}</span>
                            <CopyButton
                              value={ev.eventHash}
                              label={bi('Sao chép mã băm SHA-256', 'Copy SHA-256 hash')}
                              compact
                            />
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-1.5"
                              onClick={() => setInspected(ev)}
                              aria-label={bi('Xem chi tiết payload', 'Inspect payload')}
                            >
                              <FileJson2 className="size-3.5 text-primary" aria-hidden="true" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>

              <DataPagination
                page={pagination.page}
                pageSize={pagination.pageSize}
                totalItems={total}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
                itemLabel={bi('sự kiện', 'events')}
                loading={loading || refreshing}
                scrollTargetRef={tableTopRef}
              />
            </>
          )}
        </div>
      </div>

      {/* Audit Event Payload Inspector Drawer */}
      <Sheet
        open={Boolean(inspected)}
        onClose={() => setInspected(null)}
        title={inspected ? `${bi('Sự kiện kiểm toán', 'Audit Event')} #${inspected.seq}` : ''}
        description={inspected ? `${inspected.action} · ${formatDateTimeVi(inspected.createdAt, locale)}` : undefined}
        className="w-[min(520px,100vw)]"
      >
        {inspected && (
          <div className="space-y-4 text-xs">
            <div className="grid grid-cols-1 gap-2.5 rounded-xl border border-border bg-muted/25 p-3 sm:grid-cols-2">
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">{bi('Hành động', 'Action')}</div>
                <div className="mt-0.5 break-all font-mono font-semibold text-foreground">{inspected.action}</div>
              </div>
              <div className="min-w-0">
                <div className="text-[11px] text-muted-foreground">{bi('Vai trò', 'Role')}</div>
                <div className="mt-0.5 font-medium text-foreground">{inspected.actorRole}</div>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <div className="text-[11px] text-muted-foreground">{bi('Người thực hiện', 'Actor')}</div>
                <div className="mt-0.5 break-words font-medium text-foreground">
                  {inspected.actorName || inspected.actorRole}
                  {inspected.actorEmail ? ` (${inspected.actorEmail})` : ''}
                </div>
              </div>
              <div className="min-w-0 sm:col-span-2">
                <div className="text-[11px] text-muted-foreground">{bi('Đối tượng', 'Target')}</div>
                <div className="mt-0.5 flex items-center justify-between gap-2 font-mono text-foreground">
                  <span className="truncate">
                    {inspected.targetType}: {inspected.targetId}
                  </span>
                  {inspected.targetType === 'expense' && inspected.targetId && onNavigate && (
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 shrink-0 text-xs"
                      onClick={() => {
                        const target = inspected.targetId;
                        setInspected(null);
                        onNavigate(`expenses/${target}`);
                      }}
                    >
                      <span>{bi('Mở hồ sơ', 'Open')}</span>
                      <ExternalLink className="size-3" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </div>
            </div>

            <div className="space-y-2 rounded-xl border border-border bg-muted/20 p-3 font-mono text-[11px]">
              <div>
                <div className="text-muted-foreground">prevHash</div>
                <div className="mt-0.5 break-all text-foreground">{inspected.prevHash}</div>
              </div>
              <div className="border-t border-border pt-2">
                <div className="flex items-center justify-between text-muted-foreground">
                  <span>eventHash (SHA-256)</span>
                  <CopyButton
                    value={inspected.eventHash}
                    label={bi('Sao chép SHA-256', 'Copy SHA-256')}
                    compact
                  />
                </div>
                <div className="mt-0.5 break-all text-primary">{inspected.eventHash}</div>
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between">
                <span className="text-[11.5px] font-semibold text-foreground uppercase">JSON Payload</span>
                <CopyButton
                  value={inspectedPayloadJson}
                  label={bi('Sao chép JSON', 'Copy JSON')}
                  compact
                />
              </div>
              <pre className="m-0 max-h-[340px] overflow-auto rounded-xl border border-border bg-[#08171b] p-3 font-mono text-[11.5px] leading-relaxed text-[#d7edf0]">
                {inspectedPayloadJson}
              </pre>
            </div>
          </div>
        )}
      </Sheet>
    </section>
  );
}
