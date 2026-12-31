import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import type { VendorPortalResponse } from '@verune/contracts';
import { CheckCircle2, Clock, Download, FileSpreadsheet, RefreshCw, Search } from 'lucide-react';
import type { AuthSession } from '../../shared/auth/auth';
import { expensesApi } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { isViewCacheFresh, readViewCache, writeViewCache } from '../../shared/api/viewCache';
import {
  ActiveFilterChips,
  AmountRangeFilter,
  AppSelect,
  Badge,
  Button,
  DataPagination,
  DateRangeFilter,
  EmptyState,
  ErrorMessage,
  FolderTabsCard,
  Input,
  KpiCard,
  Label,
  ListFilterPanel,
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
  type ActiveFilterChip,
} from '../../shared/components/ui';
import { WorkspaceHeader } from '../../shared/components/WorkspaceHeader';
import { useI18n } from '../../shared/i18n';
import { formatCompactVnd, formatDateTimeVi, formatVnd } from '../../shared/lib/format';
import {
  formatAmountRangeLabel,
  formatDateRangeLabel,
  matchesAmountRange,
  matchesDateRange,
  readHashQuery,
  writeHashQuery,
} from '../../shared/lib/listFilters';
import { getExpenseStatusMeta } from './expenseStatus';

type StatementTab = 'all' | 'approved' | 'pending' | 'rejected';
type VersionFilter = 'all' | 'active_only' | 'archived';
type StatementSortKey = 'newest' | 'amount_desc' | 'code_asc';

function wsStagger(ms: number): CSSProperties {
  return { '--stagger-delay': `${ms}ms` } as CSSProperties;
}

export function VendorStatementsPage({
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
  const cached = readViewCache<VendorPortalResponse>(cacheOwner, 'vendor-portal');
  const [portal, setPortal] = useState<VendorPortalResponse | null>(cached ?? null);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const initialQuery = useMemo(() => readHashQuery('vendor-statements'), []);
  const [tab, setTab] = useState<StatementTab>(() => {
    const t = initialQuery.get('tab');
    return t === 'approved' || t === 'pending' || t === 'rejected' ? t : 'all';
  });
  const [versionFilter, setVersionFilter] = useState<VersionFilter>(() => {
    const v = initialQuery.get('ver');
    return v === 'active_only' || v === 'archived' ? v : 'all';
  });
  const [dateFrom, setDateFrom] = useState(() => initialQuery.get('from') ?? '');
  const [dateTo, setDateTo] = useState(() => initialQuery.get('to') ?? '');
  const [minAmount, setMinAmount] = useState(() => initialQuery.get('minAmt') ?? '');
  const [maxAmount, setMaxAmount] = useState(() => initialQuery.get('maxAmt') ?? '');
  const [sortBy, setSortBy] = useState<StatementSortKey>(() => {
    const s = initialQuery.get('sort');
    return s === 'amount_desc' || s === 'code_asc' ? s : 'newest';
  });
  const [query, setQuery] = useState(() => initialQuery.get('q') ?? '');
  const initialPage = useMemo(() => {
    const p = Number.parseInt(initialQuery.get('page') ?? '1', 10);
    return Number.isFinite(p) && p >= 1 ? p : 1;
  }, [initialQuery]);
  const tableTopRef = useRef<HTMLDivElement | null>(null);
  const slow = useSlowLoading(loading, 4000);

  const load = useCallback(
    async (background = false, signal?: AbortSignal) => {
      if (background) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const res = await expensesApi.getVendorPortal(signal);
        if (signal?.aborted) return;
        setPortal(res);
        writeViewCache(cacheOwner, 'vendor-portal', res);
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        const msg = (err as Error).message || 'Không thể tải lịch sử đối soát công nợ.';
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
    if (isViewCacheFresh(cacheOwner, 'vendor-portal', 25_000)) return;
    const controller = new AbortController();
    void load(Boolean(readViewCache(cacheOwner, 'vendor-portal')), controller.signal);
    return () => controller.abort();
  }, [cacheOwner, load]);

  const rows = useMemo(() => {
    const all = portal?.invoiceHistory ?? [];
    const q = query.trim().toLowerCase();
    const list = all.filter(row => {
      if (tab === 'approved' && row.expenseStatus !== 'approved') return false;
      if (tab === 'rejected' && row.expenseStatus !== 'rejected' && row.expenseStatus !== 'failed') return false;
      if (tab === 'pending' && ['approved', 'rejected', 'failed'].includes(row.expenseStatus)) return false;
      if (versionFilter === 'active_only' && !row.isActive) return false;
      if (versionFilter === 'archived' && row.isActive) return false;
      if (!matchesDateRange(row.createdAt, dateFrom, dateTo)) return false;
      if (!matchesAmountRange(row.extractedTotalVnd ?? row.expectedTotalVnd, minAmount, maxAmount)) return false;
      if (q) {
        return (
          row.expenseCode.toLowerCase().includes(q) ||
          row.expenseTitle.toLowerCase().includes(q) ||
          row.filename.toLowerCase().includes(q)
        );
      }
      return true;
    });
    return [...list].sort((a, b) => {
      if (sortBy === 'amount_desc') {
        return (b.extractedTotalVnd ?? b.expectedTotalVnd) - (a.extractedTotalVnd ?? a.expectedTotalVnd);
      }
      if (sortBy === 'code_asc') return a.expenseCode.localeCompare(b.expenseCode);
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [portal, query, tab, versionFilter, dateFrom, dateTo, minAmount, maxAmount, sortBy]);

  const pagination = usePaginationState({
    storageKey: 'vendor-statements',
    defaultPageSize: 10,
    initialPage,
    totalItems: rows.length,
    resetKey: `${tab}|${versionFilter}|${dateFrom}|${dateTo}|${minAmount}|${maxAmount}|${sortBy}|${query}`,
  });

  const pagedRows = useMemo(
    () => rows.slice(pagination.startIndex, pagination.endIndex),
    [rows, pagination.startIndex, pagination.endIndex],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('tab', tab);
    if (versionFilter !== 'all') params.set('ver', versionFilter);
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    if (minAmount) params.set('minAmt', minAmount);
    if (maxAmount) params.set('maxAmt', maxAmount);
    if (sortBy !== 'newest') params.set('sort', sortBy);
    if (query.trim()) params.set('q', query.trim());
    if (pagination.page > 1) params.set('page', String(pagination.page));
    writeHashQuery('vendor-statements', params);
  }, [tab, versionFilter, dateFrom, dateTo, minAmount, maxAmount, sortBy, query, pagination.page]);

  const clearAllFilters = () => {
    setVersionFilter('all');
    setDateFrom('');
    setDateTo('');
    setMinAmount('');
    setMaxAmount('');
    setSortBy('newest');
    setQuery('');
  };

  const advancedCount =
    (dateFrom || dateTo ? 1 : 0) +
    (minAmount || maxAmount ? 1 : 0) +
    (sortBy !== 'newest' ? 1 : 0);

  const activeChips: ActiveFilterChip[] = [];
  if (versionFilter !== 'all') {
    activeChips.push({
      key: 'ver',
      label: `${bi('Phiên bản', 'Version')}: ${versionFilter === 'active_only' ? bi('Đang hiệu lực', 'Active') : bi('Bản cũ', 'Archived')}`,
      onRemove: () => setVersionFilter('all'),
    });
  }
  if (dateFrom || dateTo) {
    activeChips.push({
      key: 'date',
      label: `${bi('Ngày tải lên', 'Uploaded')}: ${formatDateRangeLabel(dateFrom, dateTo, locale)}`,
      onRemove: () => {
        setDateFrom('');
        setDateTo('');
      },
    });
  }
  if (minAmount || maxAmount) {
    activeChips.push({
      key: 'amount',
      label: `${bi('Số tiền', 'Amount')}: ${formatAmountRangeLabel(minAmount, maxAmount, locale)}`,
      onRemove: () => {
        setMinAmount('');
        setMaxAmount('');
      },
    });
  }
  if (sortBy !== 'newest') {
    activeChips.push({
      key: 'sort',
      label: `${bi('Sắp xếp', 'Sort')}: ${sortBy === 'amount_desc' ? bi('Giá trị cao → thấp', 'Amount high → low') : bi('Mã hồ sơ', 'Code')}`,
      onRemove: () => setSortBy('newest'),
    });
  }

  const kpis = portal?.kpis;

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="receipt"
        title={bi('Đối soát công nợ & Lịch sử hóa đơn', 'Statements & Invoice History')}
        subtitle={bi(
          'Theo dõi mọi phiên bản hóa đơn v1/v2 đã gửi, kết quả đối chiếu và tải bảng kê đối soát CSV',
          'Track every v1/v2 invoice submission, match result, and export reconciliation CSV',
        )}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" onClick={() => void load(Boolean(portal))} loading={loading || refreshing}>
              {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
              <span>{bi('Làm mới', 'Refresh')}</span>
            </Button>
            <Button size="sm" asChild>
              <a href={expensesApi.vendorStatementsExportUrl()} target="_blank" rel="noreferrer">
                <Download className="size-3.5" aria-hidden="true" />
                <span>{bi('Xuất đối soát (.csv)', 'Export Statement (.csv)')}</span>
              </a>
            </Button>
          </div>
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
            label={bi('Giá trị đã phê duyệt', 'Approved Value')}
            value={formatCompactVnd(kpis?.approvedTotalVnd ?? 0, locale)}
            subtext={formatVnd(kpis?.approvedTotalVnd ?? 0, locale)}
            icon={<CheckCircle2 className="size-4" />}
          />

          <KpiCard
            tone="indigo"
            style={wsStagger(40)}
            className="ws-stagger"
            label={bi('Giá trị đang chờ xử lý', 'Pending Value')}
            value={formatCompactVnd(kpis?.pendingTotalVnd ?? 0, locale)}
            subtext={formatVnd(kpis?.pendingTotalVnd ?? 0, locale)}
            icon={<Clock className="size-4" />}
          />

          <KpiCard
            tone="amber"
            style={wsStagger(80)}
            className="ws-stagger"
            label={bi('Tổng số bản hóa đơn đã nộp', 'Total Invoice Versions')}
            value={portal?.invoiceHistory.length ?? 0}
            subtext={`${bi('Tỉ lệ khớp lần đầu:', 'First-pass rate:')} ${kpis?.firstPassRatePct ?? 100}%`}
            icon={<FileSpreadsheet className="size-4" />}
          />
        </div>

        <div ref={tableTopRef}>
        <FolderTabsCard<StatementTab>
          ariaLabel={bi('Lọc trạng thái đối soát', 'Filter statement status')}
          value={tab}
          onChange={setTab}
          items={[
            { value: 'all', label: bi('Tất cả', 'All') },
            { value: 'approved', label: bi('Đã duyệt', 'Approved') },
            { value: 'pending', label: bi('Đang xử lý', 'Pending') },
            { value: 'rejected', label: bi('Từ chối / Lỗi', 'Rejected / Failed') },
          ]}
          toolbar={
            <div className="flex w-full flex-col gap-2">
              <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <span className="text-[13px] text-muted-foreground">
                    {bi('Hiển thị', 'Showing')}{' '}
                    <strong className="font-semibold text-foreground tabular-nums">{rows.length}</strong>{' '}
                    {bi('bản hóa đơn', 'invoice records')}
                  </span>
                  <div className="w-44">
                    <AppSelect
                      value={versionFilter}
                      onValueChange={val => setVersionFilter(val as VersionFilter)}
                      options={[
                        { value: 'all', label: bi('Mọi phiên bản', 'All versions') },
                        { value: 'active_only', label: bi('Bản đang hiệu lực', 'Active version') },
                        { value: 'archived', label: bi('Bản cũ (đã thay)', 'Archived versions') },
                      ]}
                      ariaLabel={bi('Lọc theo phiên bản hóa đơn', 'Filter by version')}
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-64">
                    <Input
                      value={query}
                      onChange={e => setQuery(e.target.value)}
                      placeholder={bi('Tìm mã chi phí, tệp hóa đơn…', 'Search expense code, invoice file…')}
                      startIcon={<Search className="size-4" aria-hidden="true" />}
                      className="h-9 text-sm"
                    />
                  </div>
                  <ListFilterPanel
                    activeCount={advancedCount}
                    onResetAll={clearAllFilters}
                    title={bi('Lọc đối soát nâng cao', 'Advanced Statement Filters')}
                  >
                    <DateRangeFilter
                      label={bi('Ngày tải lên hóa đơn', 'Upload Date Range')}
                      fromValue={dateFrom}
                      toValue={dateTo}
                      onChange={(f, t) => {
                        setDateFrom(f);
                        setDateTo(t);
                      }}
                      presets
                      idPrefix="stmt-date"
                    />
                    <AmountRangeFilter
                      label={bi('Khoảng số tiền OCR (VNĐ)', 'OCR Amount Range (VND)')}
                      minValue={minAmount}
                      maxValue={maxAmount}
                      onChange={(min, max) => {
                        setMinAmount(min);
                        setMaxAmount(max);
                      }}
                    />
                    <div className="space-y-1.5">
                      <Label className="text-xs font-medium text-foreground">{bi('Sắp xếp', 'Sort by')}</Label>
                      <AppSelect
                        value={sortBy}
                        onValueChange={val => setSortBy(val as StatementSortKey)}
                        options={[
                          { value: 'newest', label: bi('Mới tải lên nhất', 'Newest uploaded') },
                          { value: 'amount_desc', label: bi('Giá trị cao → thấp', 'Amount high → low') },
                          { value: 'code_asc', label: bi('Mã hồ sơ A → Z', 'Code A → Z') },
                        ]}
                        ariaLabel={bi('Sắp xếp đối soát', 'Sort statements')}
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
            <TableRowsSkeleton rows={5} columns={6} />
          ) : rows.length === 0 ? (
            <EmptyState
              title={bi('Chưa có dữ liệu hóa đơn phù hợp', 'No matching invoice records')}
              description={bi(
                'Khi bạn nộp hóa đơn cho doanh nghiệp, toàn bộ lịch sử phiên bản và giá trị đối soát sẽ lưu tại đây.',
                'Once you submit invoices to the enterprise, all version history and reconciliation totals will appear here.',
              )}
            />
          ) : (
            <>
              <div className="divide-y divide-border md:hidden">
                {pagedRows.map(row => {
                  const meta = getExpenseStatusMeta(row.expenseStatus, locale);
                  return (
                    <button
                      key={row.invoiceId}
                      type="button"
                      onClick={() => onNavigate(`expenses/${row.expenseId}`)}
                      className="flex w-full cursor-pointer flex-col gap-2 px-3.5 py-3.5 text-left transition-colors active:bg-muted/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <span className="font-mono text-[12.5px] font-semibold text-foreground">{row.expenseCode}</span>
                          <Badge variant={row.isActive ? 'secondary' : 'outline'}>v{row.version}</Badge>
                        </div>
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </div>
                      <div className="line-clamp-2 text-[14px] font-medium text-foreground">{row.expenseTitle}</div>
                      <div className="truncate font-mono text-[12px] text-muted-foreground">{row.filename}</div>
                      {row.decisionReason && (
                        <div className="text-[12px] text-rose">{row.decisionReason}</div>
                      )}
                      <div className="flex items-center justify-between gap-2 text-[12px] tabular-nums">
                        <span className="text-muted-foreground">
                          {bi('OCR:', 'OCR:')}{' '}
                          <strong className="font-mono text-foreground">
                            {row.extractedTotalVnd !== null ? formatVnd(row.extractedTotalVnd, locale) : '—'}
                          </strong>
                        </span>
                        <span className="font-mono text-[11px] text-muted-foreground">
                          {formatDateTimeVi(row.createdAt, locale)}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
              <div className="hidden md:block">
                <Table embedded>
            <TableHeader>
              <TableRow>
                <TableHead>{bi('Hồ sơ & Phiên bản', 'Expense & Version')}</TableHead>
                <TableHead>{bi('Tệp hóa đơn', 'Invoice File')}</TableHead>
                <TableHead className="text-right">{bi('Dự kiến', 'Expected')}</TableHead>
                <TableHead className="text-right">{bi('OCR trích xuất', 'OCR Extracted')}</TableHead>
                <TableHead>{bi('Trạng thái', 'Status')}</TableHead>
                <TableHead>{bi('Ngày tải lên', 'Uploaded At')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pagedRows.map(row => {
                const meta = getExpenseStatusMeta(row.expenseStatus, locale);
                return (
                  <TableRow
                    key={row.invoiceId}
                    tabIndex={0}
                    onClick={() => onNavigate(`expenses/${row.expenseId}`)}
                    onKeyDown={e => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        onNavigate(`expenses/${row.expenseId}`);
                      }
                    }}
                    className="cursor-pointer"
                  >
                    <TableCell>
                      <div className="flex items-center gap-1.5 whitespace-nowrap">
                        <span className="font-mono text-[12.5px] font-semibold">{row.expenseCode}</span>
                        <Badge variant={row.isActive ? 'secondary' : 'outline'}>v{row.version}</Badge>
                      </div>
                      <div
                        className="mt-0.5 max-w-[260px] truncate text-[13.5px] font-medium text-foreground xl:max-w-[340px]"
                        title={row.expenseTitle}
                      >
                        {row.expenseTitle}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div
                        className="max-w-[220px] truncate font-mono text-[13px] text-foreground xl:max-w-[280px]"
                        title={row.filename}
                      >
                        {row.filename}
                      </div>
                      {row.decisionReason && (
                        <div className="mt-0.5 max-w-[220px] truncate text-[12px] text-rose xl:max-w-[280px]" title={row.decisionReason}>
                          {row.decisionReason}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono tabular-nums">
                      {formatVnd(row.expectedTotalVnd, locale)}
                    </TableCell>
                    <TableCell className="whitespace-nowrap text-right font-mono font-semibold tabular-nums">
                      {row.extractedTotalVnd !== null ? formatVnd(row.extractedTotalVnd, locale) : '—'}
                    </TableCell>
                    <TableCell className="whitespace-nowrap">
                      <Badge variant={meta.variant}>{meta.label}</Badge>
                    </TableCell>
                    <TableCell className="whitespace-nowrap font-mono text-[12.5px] text-muted-foreground tabular-nums">
                      {formatDateTimeVi(row.createdAt, locale)}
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
                totalItems={rows.length}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
                itemLabel={bi('bản hóa đơn', 'invoices')}
                scrollTargetRef={tableTopRef}
              />
            </>
          )}
        </FolderTabsCard>
        </div>
      </div>
    </section>
  );
}
