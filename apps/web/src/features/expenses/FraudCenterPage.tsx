import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FraudAlertsResponse, FraudCode, FraudSeverity, WatchlistEntry } from '@verune/contracts';
import {
  AlertTriangle,
  ArrowRight,
  RefreshCw,
  Search,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { AnimatePresence, m, useReducedMotion } from 'motion/react';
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
import { getFraudCodeLabel, getFraudFlagMessage, useI18n } from '../../shared/i18n';
import { formatDateTimeVi, formatVnd, getFraudSeverityMeta } from '../../shared/lib/format';
import {
  formatAmountRangeLabel,
  formatDateRangeLabel,
  matchesAmountRange,
  matchesDateRange,
  readHashQuery,
  writeHashQuery,
} from '../../shared/lib/listFilters';
import { VIEW_TRANSITION } from '../../shared/lib/motion';
import { getExpenseStatusMeta } from './expenseStatus';

type FraudTab = 'all' | FraudSeverity | 'watchlist';
type AlertSortKey = 'severity' | 'newest' | 'amount_desc';
type WatchSortKey = 'newest' | 'risk' | 'taxCode';

const SEVERITY_RANK: Record<FraudSeverity, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
};

import type { CSSProperties } from 'react';

function wsStagger(ms: number): CSSProperties {
  return { '--stagger-delay': `${ms}ms` } as CSSProperties;
}

export function FraudCenterPage({
  session,
  onNavigate,
  onNotice,
}: {
  session: AuthSession;
  onNavigate: (hash: string) => void;
  onNotice: (text: string) => void;
}) {
  const prefersReducedMotion = useReducedMotion();
  const { locale, bi } = useI18n();
  const cacheOwner = `${session.organizationId}:${session.subject}`;
  const cached = readViewCache<{ alerts: FraudAlertsResponse; watchlist: WatchlistEntry[] }>(
    cacheOwner,
    'fraud-center',
  );
  const [alerts, setAlerts] = useState<FraudAlertsResponse>(
    cached?.alerts ?? { items: [], counts: { total: 0, critical: 0, high: 0, medium: 0, low: 0 } },
  );
  const [watchlist, setWatchlist] = useState<WatchlistEntry[]>(cached?.watchlist ?? []);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const initialQuery = useMemo(() => readHashQuery('fraud-center'), []);
  const [tab, setTab] = useState<FraudTab>(() => {
    const t = initialQuery.get('tab');
    return t === 'critical' || t === 'high' || t === 'medium' || t === 'low' || t === 'watchlist' ? t : 'all';
  });
  const [search, setSearch] = useState(() => initialQuery.get('q') ?? '');
  const [ruleFilter, setRuleFilter] = useState<'all' | FraudCode>(() => {
    const r = initialQuery.get('rule');
    if (
      r === 'MST_WATCHLIST_HIT' ||
      r === 'DUPLICATE_INVOICE' ||
      r === 'MST_CHECKSUM_INVALID' ||
      r === 'VAT_FORMULA_MISMATCH' ||
      r === 'MISSING_DIGITAL_SIGNATURE'
    ) {
      return r;
    }
    return 'all';
  });
  const [vendorFilter, setVendorFilter] = useState(() => initialQuery.get('vendor') ?? '');
  const [expenseStatusFilter, setExpenseStatusFilter] = useState(() => initialQuery.get('status') ?? 'all');
  const [minAmount, setMinAmount] = useState(() => initialQuery.get('minAmt') ?? '');
  const [maxAmount, setMaxAmount] = useState(() => initialQuery.get('maxAmt') ?? '');
  const [dateFrom, setDateFrom] = useState(() => initialQuery.get('from') ?? '');
  const [dateTo, setDateTo] = useState(() => initialQuery.get('to') ?? '');
  const [alertSort, setAlertSort] = useState<AlertSortKey>(() => {
    const s = initialQuery.get('sort');
    return s === 'newest' || s === 'amount_desc' ? s : 'severity';
  });
  const [riskFilter, setRiskFilter] = useState<'all' | 'critical' | 'high' | 'medium'>(() => {
    const r = initialQuery.get('risk');
    return r === 'critical' || r === 'high' || r === 'medium' ? r : 'all';
  });
  const [watchSort, setWatchSort] = useState<WatchSortKey>(() => {
    const s = initialQuery.get('wSort');
    return s === 'risk' || s === 'taxCode' ? s : 'newest';
  });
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
        const [alertsRes, wlRes] = await Promise.all([
          expensesApi.listFraudAlerts(signal),
          expensesApi.listWatchlist(signal),
        ]);
        if (signal?.aborted) return;
        setAlerts(alertsRes);
        setWatchlist(wlRes.entries);
        writeViewCache(cacheOwner, 'fraud-center', { alerts: alertsRes, watchlist: wlRes.entries });
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        const msg = (err as Error).message || 'Không thể tải dữ liệu Trung tâm Fraud Shield.';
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
    if (isViewCacheFresh(cacheOwner, 'fraud-center', 25_000)) return;
    const controller = new AbortController();
    void load(Boolean(readViewCache(cacheOwner, 'fraud-center')), controller.signal);
    return () => controller.abort();
  }, [cacheOwner, load]);

  const vendorOptions = useMemo(() => {
    const seen = new Map<string, string>();
    for (const item of alerts.items) {
      if (item.vendorId && !seen.has(item.vendorId)) {
        seen.set(item.vendorId, item.vendorName || item.vendorTaxCode || item.vendorId);
      }
    }
    return [
      { value: '', label: bi('Tất cả nhà cung cấp', 'All vendors') },
      ...[...seen.entries()].map(([id, name]) => ({ value: id, label: name })),
    ];
  }, [alerts.items, bi]);

  const ruleOptions = useMemo(
    () => [
      { value: 'all', label: bi('Mọi luật Fraud Shield', 'All fraud rules') },
      { value: 'MST_WATCHLIST_HIT', label: getFraudCodeLabel('MST_WATCHLIST_HIT', locale) },
      { value: 'DUPLICATE_INVOICE', label: getFraudCodeLabel('DUPLICATE_INVOICE', locale) },
      { value: 'MST_CHECKSUM_INVALID', label: getFraudCodeLabel('MST_CHECKSUM_INVALID', locale) },
      { value: 'VAT_FORMULA_MISMATCH', label: getFraudCodeLabel('VAT_FORMULA_MISMATCH', locale) },
      { value: 'MISSING_DIGITAL_SIGNATURE', label: getFraudCodeLabel('MISSING_DIGITAL_SIGNATURE', locale) },
    ],
    [bi, locale],
  );

  const riskOptions = useMemo(
    () => [
      { value: 'all', label: bi('Mọi mức rủi ro', 'All risk levels') },
      { value: 'critical', label: bi('Nghiêm trọng', 'Critical') },
      { value: 'high', label: bi('Mức cao', 'High') },
      { value: 'medium', label: bi('Trung bình', 'Medium') },
    ],
    [bi],
  );

  const statusOptions = useMemo(
    () => [
      { value: 'all', label: bi('Mọi trạng thái hồ sơ', 'All record statuses') },
      { value: 'mismatch', label: getExpenseStatusMeta('mismatch', locale).label },
      { value: 'proposed', label: getExpenseStatusMeta('proposed', locale).label },
      { value: 'approved', label: getExpenseStatusMeta('approved', locale).label },
      { value: 'rejected', label: getExpenseStatusMeta('rejected', locale).label },
      { value: 'failed', label: getExpenseStatusMeta('failed', locale).label },
    ],
    [bi, locale],
  );

  const alertSortOptions = useMemo(
    () => [
      { value: 'severity', label: bi('Mức độ rủi ro cao nhất', 'Highest severity') },
      { value: 'newest', label: bi('Phát hiện mới nhất', 'Newest first') },
      { value: 'amount_desc', label: bi('Giá trị cao → thấp', 'Amount high → low') },
    ],
    [bi],
  );

  const watchSortOptions = useMemo(
    () => [
      { value: 'newest', label: bi('Mới thêm nhất', 'Newest first') },
      { value: 'risk', label: bi('Mức rủi ro cao nhất', 'Highest risk') },
      { value: 'taxCode', label: bi('Mã số thuế A → Z', 'Tax ID A → Z') },
    ],
    [bi],
  );

  const filteredAlerts = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = alerts.items.filter(item => {
      if (tab === 'medium') {
        if (item.highestSeverity !== 'medium' && item.highestSeverity !== 'low') return false;
      } else if (tab !== 'all' && tab !== 'watchlist' && item.highestSeverity !== tab) {
        return false;
      }
      if (ruleFilter !== 'all' && !item.findings.some(f => f.code === ruleFilter)) return false;
      if (vendorFilter && item.vendorId !== vendorFilter) return false;
      if (expenseStatusFilter !== 'all' && item.expenseStatus !== expenseStatusFilter) return false;
      if (!matchesAmountRange(item.expectedTotalVnd, minAmount, maxAmount)) return false;
      if (!matchesDateRange(item.updatedAt, dateFrom, dateTo)) return false;
      if (!q) return true;
      return (
        item.expenseCode.toLowerCase().includes(q) ||
        item.expenseTitle.toLowerCase().includes(q) ||
        item.vendorName.toLowerCase().includes(q) ||
        item.vendorTaxCode.toLowerCase().includes(q) ||
        item.filename.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (alertSort === 'newest') return b.updatedAt.localeCompare(a.updatedAt);
      if (alertSort === 'amount_desc') return b.expectedTotalVnd - a.expectedTotalVnd;
      const diff = SEVERITY_RANK[a.highestSeverity] - SEVERITY_RANK[b.highestSeverity];
      return diff !== 0 ? diff : b.updatedAt.localeCompare(a.updatedAt);
    });
  }, [
    alerts.items,
    tab,
    ruleFilter,
    vendorFilter,
    expenseStatusFilter,
    minAmount,
    maxAmount,
    dateFrom,
    dateTo,
    search,
    alertSort,
  ]);

  const filteredWatchlist = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = watchlist.filter(w => {
      if (riskFilter !== 'all' && w.riskLevel !== riskFilter) return false;
      if (!matchesDateRange(w.createdAt, dateFrom, dateTo)) return false;
      if (!q) return true;
      return (
        w.taxCode.toLowerCase().includes(q) ||
        w.companyName.toLowerCase().includes(q) ||
        w.reason.toLowerCase().includes(q)
      );
    });
    return [...list].sort((a, b) => {
      if (watchSort === 'taxCode') return a.taxCode.localeCompare(b.taxCode);
      if (watchSort === 'risk') {
        const diff = SEVERITY_RANK[a.riskLevel] - SEVERITY_RANK[b.riskLevel];
        return diff !== 0 ? diff : b.createdAt.localeCompare(a.createdAt);
      }
      return b.createdAt.localeCompare(a.createdAt);
    });
  }, [watchlist, riskFilter, dateFrom, dateTo, search, watchSort]);

  const alertsPagination = usePaginationState({
    storageKey: 'fraud-alerts',
    defaultPageSize: 10,
    initialPage: tab === 'watchlist' ? 1 : initialPage,
    totalItems: filteredAlerts.length,
    resetKey: `${tab}|${ruleFilter}|${vendorFilter}|${expenseStatusFilter}|${minAmount}|${maxAmount}|${dateFrom}|${dateTo}|${search}|${alertSort}`,
  });

  const watchlistPagination = usePaginationState({
    storageKey: 'fraud-watchlist',
    defaultPageSize: 10,
    initialPage: tab === 'watchlist' ? initialPage : 1,
    totalItems: filteredWatchlist.length,
    resetKey: `${riskFilter}|${dateFrom}|${dateTo}|${search}|${watchSort}`,
  });

  const pagedAlerts = useMemo(
    () => filteredAlerts.slice(alertsPagination.startIndex, alertsPagination.endIndex),
    [filteredAlerts, alertsPagination.startIndex, alertsPagination.endIndex],
  );
  const pagedWatchlist = useMemo(
    () => filteredWatchlist.slice(watchlistPagination.startIndex, watchlistPagination.endIndex),
    [filteredWatchlist, watchlistPagination.startIndex, watchlistPagination.endIndex],
  );

  useEffect(() => {
    const params = new URLSearchParams();
    if (tab !== 'all') params.set('tab', tab);
    if (search.trim()) params.set('q', search.trim());
    if (dateFrom) params.set('from', dateFrom);
    if (dateTo) params.set('to', dateTo);
    if (tab === 'watchlist') {
      if (riskFilter !== 'all') params.set('risk', riskFilter);
      if (watchSort !== 'newest') params.set('wSort', watchSort);
      if (watchlistPagination.page > 1) params.set('page', String(watchlistPagination.page));
    } else {
      if (ruleFilter !== 'all') params.set('rule', ruleFilter);
      if (vendorFilter) params.set('vendor', vendorFilter);
      if (expenseStatusFilter !== 'all') params.set('status', expenseStatusFilter);
      if (minAmount) params.set('minAmt', minAmount);
      if (maxAmount) params.set('maxAmt', maxAmount);
      if (alertSort !== 'severity') params.set('sort', alertSort);
      if (alertsPagination.page > 1) params.set('page', String(alertsPagination.page));
    }
    writeHashQuery('fraud-center', params);
  }, [
    tab,
    search,
    ruleFilter,
    vendorFilter,
    expenseStatusFilter,
    minAmount,
    maxAmount,
    dateFrom,
    dateTo,
    alertSort,
    riskFilter,
    watchSort,
    alertsPagination.page,
    watchlistPagination.page,
  ]);

  const clearFilters = () => {
    setSearch('');
    setRuleFilter('all');
    setVendorFilter('');
    setExpenseStatusFilter('all');
    setMinAmount('');
    setMaxAmount('');
    setDateFrom('');
    setDateTo('');
    setAlertSort('severity');
    setRiskFilter('all');
    setWatchSort('newest');
  };

  const advancedCount =
    tab === 'watchlist'
      ? (dateFrom || dateTo ? 1 : 0) + (watchSort !== 'newest' ? 1 : 0)
      : (vendorFilter ? 1 : 0) +
        (expenseStatusFilter !== 'all' ? 1 : 0) +
        (minAmount || maxAmount ? 1 : 0) +
        (dateFrom || dateTo ? 1 : 0) +
        (alertSort !== 'severity' ? 1 : 0);

  const activeChips: ActiveFilterChip[] = [];
  if (tab === 'watchlist') {
    if (riskFilter !== 'all') {
      activeChips.push({
        key: 'risk',
        label: `${bi('Mức rủi ro', 'Risk')}: ${riskOptions.find(o => o.value === riskFilter)?.label ?? riskFilter}`,
        onRemove: () => setRiskFilter('all'),
      });
    }
    if (dateFrom || dateTo) {
      activeChips.push({
        key: 'date',
        label: `${bi('Ngày thêm', 'Added')}: ${formatDateRangeLabel(dateFrom, dateTo, locale)}`,
        onRemove: () => {
          setDateFrom('');
          setDateTo('');
        },
      });
    }
    if (watchSort !== 'newest') {
      activeChips.push({
        key: 'wSort',
        label: `${bi('Sắp xếp', 'Sort')}: ${watchSortOptions.find(o => o.value === watchSort)?.label ?? watchSort}`,
        onRemove: () => setWatchSort('newest'),
      });
    }
  } else {
    if (ruleFilter !== 'all') {
      activeChips.push({
        key: 'rule',
        label: `${bi('Luật', 'Rule')}: ${ruleOptions.find(o => o.value === ruleFilter)?.label ?? ruleFilter}`,
        onRemove: () => setRuleFilter('all'),
      });
    }
    if (vendorFilter) {
      activeChips.push({
        key: 'vendor',
        label: `${bi('NCC', 'Vendor')}: ${vendorOptions.find(o => o.value === vendorFilter)?.label ?? vendorFilter}`,
        onRemove: () => setVendorFilter(''),
      });
    }
    if (expenseStatusFilter !== 'all') {
      activeChips.push({
        key: 'status',
        label: `${bi('Trạng thái', 'Status')}: ${statusOptions.find(o => o.value === expenseStatusFilter)?.label ?? expenseStatusFilter}`,
        onRemove: () => setExpenseStatusFilter('all'),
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
    if (dateFrom || dateTo) {
      activeChips.push({
        key: 'date',
        label: `${bi('Ngày phát hiện', 'Detected')}: ${formatDateRangeLabel(dateFrom, dateTo, locale)}`,
        onRemove: () => {
          setDateFrom('');
          setDateTo('');
        },
      });
    }
    if (alertSort !== 'severity') {
      activeChips.push({
        key: 'sort',
        label: `${bi('Sắp xếp', 'Sort')}: ${alertSortOptions.find(o => o.value === alertSort)?.label ?? alertSort}`,
        onRemove: () => setAlertSort('severity'),
      });
    }
  }

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="shield"
        title={bi('Trung tâm Fraud Shield & Rủi ro', 'Fraud Shield & Risk Center')}
        subtitle={bi(
          'Giám sát 5 luật chống gian lận hóa đơn (Watchlist MST, trùng lặp SHA-256, mod-11 MST, công thức VAT, chữ ký số XML)',
          'Monitor all 5 invoice fraud controls (Tax ID Watchlist, SHA-256 duplicates, mod-11 checksum, VAT math, XML signature)',
        )}
        badge={
          <Badge variant={alerts.counts.total > 0 ? 'destructive' : 'success'}>
            {alerts.counts.total > 0
              ? bi(`${alerts.counts.total} hồ sơ cảnh báo`, `${alerts.counts.total} flagged`)
              : bi('Không phát hiện rủi ro', 'No active alerts')}
          </Badge>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {session.role === 'admin' && (
              <Button variant="outline" size="sm" onClick={() => onNavigate('vendors/watchlist')}>
                <span>{bi('Quản lý Watchlist MST', 'Manage Tax Watchlist')}</span>
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={() => void load(true)} loading={loading || refreshing}>
              {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
              <span>{bi('Làm mới', 'Refresh')}</span>
            </Button>
          </div>
        }
      />

      <div className="page-block-enter mx-auto flex w-full max-w-[1600px] flex-col gap-5 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8">
        <SlowLoadingNotice visible={slow} onRetry={() => void load()} />
        {error && <ErrorMessage message={error} retry={() => void load()} />}

        {/* 4 Severity KPI Cards */}
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <KpiCard
            tone="primary"
            style={wsStagger(0)}
            className="ws-stagger"
            label={bi('MST trong Watchlist', 'Watchlisted Tax IDs')}
            value={watchlist.length}
            subtext={bi('Danh sách MST giám sát tự động', 'Automatically monitored Tax IDs')}
            icon={<ShieldAlert className="size-4" />}
            onClick={() => setTab('watchlist')}
          />
          <KpiCard
            tone="indigo"
            style={wsStagger(40)}
            className="ws-stagger"
            label={bi('Trung bình / Thấp', 'Medium / Low')}
            value={alerts.counts.medium + alerts.counts.low}
            subtext={bi('Cần kiểm tra bổ sung từ Kế toán', 'Requires supplemental accounting check')}
            icon={<ShieldAlert className="size-4" />}
            onClick={() => setTab('medium')}
          />
          <KpiCard
            tone="amber"
            style={wsStagger(80)}
            className="ws-stagger"
            label={bi('Mức cao (High)', 'High Severity')}
            value={alerts.counts.high}
            subtext={bi('Sai lệch lớn hoặc bất thường chứng từ', 'Major variance or invoice anomaly')}
            icon={<ShieldAlert className="size-4" />}
            onClick={() => setTab('high')}
          />
          <KpiCard
            tone="rose"
            style={wsStagger(120)}
            className="ws-stagger"
            label={bi('Nghiêm trọng (Critical)', 'Critical Alerts')}
            value={alerts.counts.critical}
            subtext={bi('Trùng hóa đơn / Watchlist / Sai MST', 'Duplicate invoice / Watchlist / Tax ID mismatch')}
            icon={<ShieldAlert className="size-4" />}
            onClick={() => setTab('critical')}
          />
        </div>

        <div ref={tableTopRef}>
        <FolderTabsCard<FraudTab>
          ariaLabel={bi('Lọc mức độ cảnh báo Fraud Shield', 'Filter Fraud Shield alerts')}
          value={tab}
          onChange={setTab}
          items={[
            { value: 'all', label: bi('Tất cả cảnh báo', 'All Alerts'), count: alerts.counts.total },
            { value: 'critical', label: bi('Nghiêm trọng', 'Critical'), count: alerts.counts.critical },
            { value: 'high', label: bi('Mức cao', 'High'), count: alerts.counts.high },
            {
              value: 'medium',
              label: bi('Trung bình / Thấp', 'Medium / Low'),
              count: alerts.counts.medium + alerts.counts.low,
            },
            { value: 'watchlist', label: bi('Watchlist MST', 'Tax Watchlist'), count: watchlist.length },
          ]}
          toolbar={
            <div className="flex w-full flex-col gap-2">
              <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <span className="text-[13px] text-muted-foreground">
                    {bi('Hiển thị', 'Showing')}{' '}
                    <strong className="font-semibold text-foreground tabular-nums">
                      {tab === 'watchlist' ? filteredWatchlist.length : filteredAlerts.length}
                    </strong>{' '}
                    {tab === 'watchlist' ? bi('MST cảnh báo', 'watchlist entries') : bi('hồ sơ rủi ro', 'flagged alerts')}
                  </span>
                  {tab === 'watchlist' ? (
                    <div className="w-44">
                      <AppSelect
                        value={riskFilter}
                        onValueChange={val => setRiskFilter(val as 'all' | 'critical' | 'high' | 'medium')}
                        options={riskOptions}
                        ariaLabel={bi('Lọc mức rủi ro', 'Filter risk level')}
                        className="h-9 text-xs"
                      />
                    </div>
                  ) : (
                    <div className="w-56">
                      <AppSelect
                        value={ruleFilter}
                        onValueChange={val => setRuleFilter(val as 'all' | FraudCode)}
                        options={ruleOptions}
                        ariaLabel={bi('Lọc theo luật gian lận', 'Filter by fraud rule')}
                        className="h-9 text-xs"
                      />
                    </div>
                  )}
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-64">
                    <Input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder={bi('Tìm mã chi phí, NCC, MST…', 'Search code, vendor, tax ID…')}
                      startIcon={<Search className="size-4" aria-hidden="true" />}
                      className="h-9 text-sm"
                    />
                  </div>
                  <ListFilterPanel
                    activeCount={advancedCount}
                    onResetAll={clearFilters}
                    title={
                      tab === 'watchlist'
                        ? bi('Lọc Watchlist nâng cao', 'Advanced Watchlist Filters')
                        : bi('Lọc cảnh báo Fraud nâng cao', 'Advanced Fraud Alert Filters')
                    }
                  >
                    {tab === 'watchlist' ? (
                      <>
                        <DateRangeFilter
                          label={bi('Ngày thêm vào Watchlist', 'Date Added')}
                          fromValue={dateFrom}
                          toValue={dateTo}
                          onChange={(f, t) => {
                            setDateFrom(f);
                            setDateTo(t);
                          }}
                          presets
                          idPrefix="wl-fraud"
                        />
                        <div className="space-y-1.5">
                          <Label className="text-xs font-medium text-foreground">
                            {bi('Sắp xếp', 'Sort by')}
                          </Label>
                          <AppSelect
                            value={watchSort}
                            onValueChange={val => setWatchSort(val as WatchSortKey)}
                            options={watchSortOptions}
                            ariaLabel={bi('Sắp xếp Watchlist', 'Sort watchlist')}
                            className="h-9 text-xs"
                          />
                        </div>
                      </>
                    ) : (
                      <>
                        {vendorOptions.length > 1 && (
                          <div className="space-y-1.5">
                            <Label className="text-xs font-medium text-foreground">
                              {bi('Nhà cung cấp', 'Vendor')}
                            </Label>
                            <AppSelect
                              value={vendorFilter}
                              onValueChange={setVendorFilter}
                              options={vendorOptions}
                              ariaLabel={bi('Lọc theo nhà cung cấp', 'Filter by vendor')}
                              className="h-9 text-xs"
                            />
                          </div>
                        )}
                        <div className="space-y-1.5">
                          <Label className="text-xs font-medium text-foreground">
                            {bi('Trạng thái hồ sơ', 'Record Status')}
                          </Label>
                          <AppSelect
                            value={expenseStatusFilter}
                            onValueChange={setExpenseStatusFilter}
                            options={statusOptions}
                            ariaLabel={bi('Lọc theo trạng thái hồ sơ', 'Filter by record status')}
                            className="h-9 text-xs"
                          />
                        </div>
                        <AmountRangeFilter
                          label={bi('Khoảng giá trị hồ sơ (VNĐ)', 'Expected Amount Range (VND)')}
                          minValue={minAmount}
                          maxValue={maxAmount}
                          onChange={(min, max) => {
                            setMinAmount(min);
                            setMaxAmount(max);
                          }}
                        />
                        <DateRangeFilter
                          label={bi('Ngày phát hiện / cập nhật', 'Detected / Updated Date')}
                          fromValue={dateFrom}
                          toValue={dateTo}
                          onChange={(f, t) => {
                            setDateFrom(f);
                            setDateTo(t);
                          }}
                          presets
                          idPrefix="fraud-det"
                        />
                        <div className="space-y-1.5">
                          <Label className="text-xs font-medium text-foreground">
                            {bi('Sắp xếp', 'Sort by')}
                          </Label>
                          <AppSelect
                            value={alertSort}
                            onValueChange={val => setAlertSort(val as AlertSortKey)}
                            options={alertSortOptions}
                            ariaLabel={bi('Sắp xếp cảnh báo', 'Sort alerts')}
                            className="h-9 text-xs"
                          />
                        </div>
                      </>
                    )}
                  </ListFilterPanel>
                </div>
              </div>
              <ActiveFilterChips chips={activeChips} onClearAll={clearFilters} className="border-t-0 px-0 py-0 sm:px-0" />
            </div>
          }
        >
          <AnimatePresence mode="wait" initial={false}>
            {tab === 'watchlist' ? (
              <m.div
                key="fraud-watchlist-panel"
                initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
                transition={VIEW_TRANSITION}
              >
                {filteredWatchlist.length === 0 ? (
                  <EmptyState
                    title="Danh sách Watchlist MST đang trống"
                    description="Khi Quản trị viên thêm MST rủi ro vào Watchlist, mọi hóa đơn có MST trùng khớp sẽ bị gắn cờ ngay lập tức."
                  />
                ) : (
                  <>
                    <div className="divide-y divide-border md:hidden">
                      {pagedWatchlist.map(entry => {
                        const sev = getFraudSeverityMeta(entry.riskLevel, locale);
                        return (
                          <div key={entry.id} className="space-y-1.5 px-3.5 py-3.5 text-[13px]">
                            <div className="flex items-center justify-between gap-2">
                              <span className="font-mono font-semibold text-foreground">{entry.taxCode}</span>
                              <Badge variant="outline" className={sev.className}>
                                {sev.label}
                              </Badge>
                            </div>
                            {entry.companyName && (
                              <div className="font-medium text-foreground">{entry.companyName}</div>
                            )}
                            <p className="m-0 text-[12.5px] leading-relaxed text-muted-foreground">{entry.reason}</p>
                            <div className="font-mono text-[11.5px] text-muted-foreground">
                              {formatDateTimeVi(entry.createdAt)}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                    <div className="hidden md:block">
                      <Table embedded>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Mã số thuế</TableHead>
                        <TableHead>Đơn vị</TableHead>
                        <TableHead>Mức rủi ro</TableHead>
                        <TableHead>Lý do cảnh báo</TableHead>
                        <TableHead>Ngày cập nhật</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {pagedWatchlist.map(entry => {
                        const sev = getFraudSeverityMeta(entry.riskLevel, locale);
                        return (
                          <TableRow key={entry.id}>
                            <TableCell className="whitespace-nowrap font-mono font-semibold">{entry.taxCode}</TableCell>
                            <TableCell>
                              <div className="max-w-[240px] truncate font-medium" title={entry.companyName || undefined}>
                                {entry.companyName || '—'}
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap">
                              <Badge variant="outline" className={sev.className}>
                                {sev.label}
                              </Badge>
                            </TableCell>
                            <TableCell className="text-muted-foreground">
                              <div className="max-w-[320px] truncate" title={entry.reason}>
                                {entry.reason}
                              </div>
                            </TableCell>
                            <TableCell className="whitespace-nowrap font-mono text-[12.5px] text-muted-foreground">
                              {formatDateTimeVi(entry.createdAt)}
                            </TableCell>
                          </TableRow>
                        );
                      })}
                    </TableBody>
                  </Table>
                    </div>
                    <DataPagination
                      page={watchlistPagination.page}
                      pageSize={watchlistPagination.pageSize}
                      totalItems={filteredWatchlist.length}
                      onPageChange={watchlistPagination.setPage}
                      onPageSizeChange={watchlistPagination.setPageSize}
                      itemLabel={bi('MST cảnh báo', 'watchlist entries')}
                      scrollTargetRef={tableTopRef}
                    />
                  </>
                )}
              </m.div>
            ) : (
              <m.div
                key={`fraud-alerts-${tab}`}
                initial={prefersReducedMotion ? false : { opacity: 0, y: 6 }}
                animate={{ opacity: 1, y: 0 }}
                exit={prefersReducedMotion ? undefined : { opacity: 0, y: -4 }}
                transition={VIEW_TRANSITION}
              >
                {loading ? (
                  <TableRowsSkeleton rows={4} columns={4} />
                ) : filteredAlerts.length === 0 ? (
                  <EmptyState
                    title="Không có cảnh báo Fraud Shield ở mục này"
                    description="Toàn bộ hóa đơn hiện tại đều vượt qua các quy tắc kiểm tra rủi ro gian lận của Verune."
                    action={
                      <Button variant="outline" size="sm" onClick={() => onNavigate('expenses')}>
                        <ShieldCheck className="size-4" aria-hidden="true" />
                        <span>Xem danh sách hóa đơn</span>
                      </Button>
                    }
                  />
                ) : (
                  <div className="divide-y divide-border">
                    {pagedAlerts.map(item => {
                      const sev = getFraudSeverityMeta(item.highestSeverity, locale);
                      return (
                        <div
                          key={item.invoiceId}
                          className="group p-4 transition-colors hover:bg-muted/35 sm:p-5"
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1">
                              <div className="flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className={sev.className}>
                                  {sev.label}
                                </Badge>
                                <span className="font-mono text-[13px] font-semibold text-foreground">
                                  {item.expenseCode}
                                </span>
                                <span className="min-w-0 break-words text-[14px] font-semibold text-foreground">
                                  {item.expenseTitle}
                                </span>
                              </div>
                              <div className="break-words text-[13px] text-muted-foreground">
                                {item.vendorName} {item.vendorTaxCode ? `· ${bi('MST', 'Tax ID')} ${item.vendorTaxCode}` : ''} ·{' '}
                                {bi('Tệp', 'File')}{' '}
                                <span className="break-all font-mono text-foreground">{item.filename}</span> (v{item.version}) ·{' '}
                                <span className="font-mono font-semibold text-foreground">
                                  {formatVnd(item.expectedTotalVnd, locale)}
                                </span>
                              </div>
                            </div>
                            <Button
                              variant="outline"
                              size="sm"
                              className="gap-1"
                              onClick={() => onNavigate(`expenses/${item.expenseId}`)}
                            >
                              <span>{bi('Kiểm tra hồ sơ', 'Inspect record')}</span>
                              <ArrowRight
                                className="size-3.5 transition-transform duration-150 group-hover:translate-x-0.5"
                                aria-hidden="true"
                              />
                            </Button>
                          </div>

                          <div className="mt-3.5 grid gap-2 sm:grid-cols-2">
                            {item.findings.map((flag, idx) => {
                              const fMeta = getFraudSeverityMeta(flag.severity, locale);
                              return (
                                <div
                                  key={`${flag.code}-${idx}`}
                                  className="flex items-start gap-2.5 rounded-xl border border-rose/25 bg-rose-soft/35 px-3.5 py-2.5 text-[13px]"
                                >
                                  <AlertTriangle className="mt-0.5 size-4 shrink-0 text-rose" aria-hidden="true" />
                                  <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5 font-semibold text-foreground">
                                      <span>{locale === 'en' ? getFraudCodeLabel(flag.code, locale) : flag.titleVi}</span>
                                      <Badge variant="outline" className={`text-[11px] ${fMeta.className}`}>
                                        {flag.code}
                                      </Badge>
                                    </div>
                                    <p className="m-0 mt-0.5 text-[12.5px] leading-relaxed text-muted-foreground">
                                      {getFraudFlagMessage(flag, locale)}
                                    </p>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>
                      );
                    })}
                    <DataPagination
                      page={alertsPagination.page}
                      pageSize={alertsPagination.pageSize}
                      totalItems={filteredAlerts.length}
                      onPageChange={alertsPagination.setPage}
                      onPageSizeChange={alertsPagination.setPageSize}
                      itemLabel={bi('cảnh báo', 'alerts')}
                      scrollTargetRef={tableTopRef}
                    />
                  </div>
                )}
              </m.div>
            )}
          </AnimatePresence>
        </FolderTabsCard>
        </div>
      </div>
    </section>
  );
}
