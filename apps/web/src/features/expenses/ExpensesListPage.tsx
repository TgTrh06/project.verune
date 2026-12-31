import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import type { ExpenseRecord, ExpenseStatus, VendorRecord } from '@verune/contracts';
import {
  ArrowRight,
  CheckCircle2,
  Plus,
  RefreshCw,
  Search,
  Send,
  Sparkles,
  X,
} from 'lucide-react';
import type { AuthSession } from '../../shared/auth/auth';
import { expensesApi, uploadExpenseInvoiceSmart } from '../../shared/api/expenses';
import { isAbortError } from '../../shared/api/transport';
import { invalidateViewCache, isViewCacheFresh, readViewCache, writeViewCache } from '../../shared/api/viewCache';
import {
  ActiveFilterChips,
  AmountRangeFilter,
  AppSelect,
  Badge,
  Button,
  Checkbox,
  CopyButton,
  DataPagination,
  DateInput,
  DateRangeFilter,
  Dialog,
  DueDateIndicator,
  EmptyState,
  ErrorMessage,
  FieldError,
  FileDropzone,
  FolderTabsCard,
  Input,
  Label,
  ListFilterPanel,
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
  type ActiveFilterChip,
  type SortDirection,
} from '../../shared/components/ui';
import { WorkspaceHeader } from '../../shared/components/WorkspaceHeader';
import { biText, getLocale, useI18n } from '../../shared/i18n';
import { formatDateVi, formatVnd } from '../../shared/lib/format';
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

const STATUS_FILTER_DEFS: Array<{ value: ExpenseStatus | 'all'; labelVi: string; labelEn: string }> = [
  { value: 'all', labelVi: 'Tất cả', labelEn: 'All' },
  { value: 'assigned', labelVi: 'Chờ nộp', labelEn: 'Awaiting' },
  { value: 'processing', labelVi: 'Đang OCR', labelEn: 'OCR' },
  { value: 'matched', labelVi: 'Khớp', labelEn: 'Matched' },
  { value: 'mismatch', labelVi: 'Lệch', labelEn: 'Mismatch' },
  { value: 'proposed', labelVi: 'Chờ duyệt', labelEn: 'Proposed' },
  { value: 'approved', labelVi: 'Đã duyệt', labelEn: 'Approved' },
  { value: 'rejected', labelVi: 'Từ chối', labelEn: 'Rejected' },
  { value: 'cancelled', labelVi: 'Đã hủy', labelEn: 'Cancelled' },
];

type ExpenseSortKey = 'code' | 'dueDate' | 'amount' | 'updatedAt';
type ExpenseVatFilter = 'all' | '0' | '5' | '8' | '10' | 'kct';

function readInitialExpenseParams() {
  const params = readHashQuery('expenses');
  const rawStatus = params.get('status') as ExpenseStatus | null;
  const status: ExpenseStatus | 'all' =
    rawStatus && STATUS_FILTER_DEFS.some(item => item.value === rawStatus) ? rawStatus : 'all';
  const rawDue = params.get('due');
  const dueState: DueStateFilter =
    rawDue === 'overdue' || rawDue === 'due_soon' || rawDue === 'upcoming' || rawDue === 'none'
      ? rawDue
      : params.get('overdue') === '1'
        ? 'overdue'
        : 'all';
  const rawVat = params.get('vat');
  const vatFilter: ExpenseVatFilter =
    rawVat === '0' || rawVat === '5' || rawVat === '8' || rawVat === '10' || rawVat === 'kct'
      ? rawVat
      : 'all';
  const rawSort = params.get('sort');
  const sortKey: ExpenseSortKey =
    rawSort === 'code' || rawSort === 'dueDate' || rawSort === 'amount' || rawSort === 'updatedAt'
      ? rawSort
      : 'updatedAt';
  const rawDir = params.get('dir');
  const sortDir: SortDirection = rawDir === 'asc' || rawDir === 'desc' ? rawDir : 'desc';
  const rawPage = Number.parseInt(params.get('page') ?? '1', 10);
  return {
    status,
    vendor: params.get('vendor') ?? '',
    dueState,
    dueFrom: params.get('dueFrom') ?? '',
    dueTo: params.get('dueTo') ?? '',
    updatedFrom: params.get('updFrom') ?? '',
    updatedTo: params.get('updTo') ?? '',
    minAmount: params.get('minAmt') ?? '',
    maxAmount: params.get('maxAmt') ?? '',
    vatFilter,
    sortKey,
    sortDir,
    q: params.get('q') ?? '',
    page: Number.isFinite(rawPage) && rawPage >= 1 ? rawPage : 1,
  };
}

function matchesExpenseVat(exp: ExpenseRecord, vatFilter: ExpenseVatFilter): boolean {
  if (vatFilter === 'all') return true;
  if (vatFilter === 'kct') {
    return (exp.vatRatePct === null || exp.vatRatePct === undefined) && exp.expectedVatVnd === 0;
  }
  const target = Number(vatFilter);
  if (exp.vatRatePct !== null && exp.vatRatePct !== undefined) {
    return Math.round(exp.vatRatePct) === target;
  }
  if (exp.expectedSubtotalVnd > 0) {
    const inferred = Math.round((exp.expectedVatVnd / exp.expectedSubtotalVnd) * 100);
    return inferred === target;
  }
  return target === 0 && exp.expectedVatVnd === 0;
}

export function ExpensesListPage({
  session,
  initialSection,
  onNavigate,
  onNotice,
}: {
  session: AuthSession;
  initialSection?: string;
  onNavigate: (hash: string) => void;
  onNotice: (text: string) => void;
}) {
  const { locale, bi } = useI18n();
  const isStaff = session.role === 'admin' || session.role === 'accountant';
  const statusFilters = useMemo(
    () =>
      STATUS_FILTER_DEFS.map(item => ({
        value: item.value,
        label: locale === 'en' ? item.labelEn : item.labelVi,
      })),
    [locale],
  );
  const cacheOwner = `${session.organizationId}:${session.subject}`;
  const cached = readViewCache<{ expenses: ExpenseRecord[]; vendors: VendorRecord[] }>(
    cacheOwner,
    'expenses-list',
  );
  const [expenses, setExpenses] = useState<ExpenseRecord[]>(cached?.expenses ?? []);
  const [vendors, setVendors] = useState<VendorRecord[]>(cached?.vendors ?? []);
  const [loading, setLoading] = useState(!cached);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');

  const initialQuery = useMemo(() => readInitialExpenseParams(), []);
  const [statusFilter, setStatusFilter] = useState<ExpenseStatus | 'all'>(() => {
    if (initialSection?.startsWith('status:')) {
      const next = initialSection.slice('status:'.length) as ExpenseStatus;
      if (STATUS_FILTER_DEFS.some(item => item.value === next)) return next;
    }
    return initialQuery.status;
  });
  const [vendorFilter, setVendorFilter] = useState<string>(initialQuery.vendor);
  const [dueStateFilter, setDueStateFilter] = useState<DueStateFilter>(initialQuery.dueState);
  const [dueFrom, setDueFrom] = useState<string>(initialQuery.dueFrom);
  const [dueTo, setDueTo] = useState<string>(initialQuery.dueTo);
  const [updatedFrom, setUpdatedFrom] = useState<string>(initialQuery.updatedFrom);
  const [updatedTo, setUpdatedTo] = useState<string>(initialQuery.updatedTo);
  const [minAmount, setMinAmount] = useState<string>(initialQuery.minAmount);
  const [maxAmount, setMaxAmount] = useState<string>(initialQuery.maxAmount);
  const [vatFilter, setVatFilter] = useState<ExpenseVatFilter>(initialQuery.vatFilter);
  const [search, setSearch] = useState<string>(initialQuery.q);
  const [sortKey, setSortKey] = useState<ExpenseSortKey>(initialQuery.sortKey);
  const [sortDir, setSortDir] = useState<SortDirection>(initialQuery.sortDir);
  const tableTopRef = useRef<HTMLDivElement | null>(null);

  // Batch selection state
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [batchBusy, setBatchBusy] = useState<'propose' | 'approve' | null>(null);

  const slow = useSlowLoading(loading, 4000);

  // Create expense modal state
  const [creatingOpen, setCreatingOpen] = useState(() => initialSection === 'new' && isStaff);

  useEffect(() => {
    if (initialSection === 'new' && isStaff) {
      setCreatingOpen(true);
    } else if (initialSection?.startsWith('status:')) {
      const next = initialSection.slice('status:'.length) as ExpenseStatus;
      if (STATUS_FILTER_DEFS.some(item => item.value === next)) {
        setStatusFilter(next);
      }
    }
  }, [initialSection, isStaff]);

  const [saving, setSaving] = useState(false);
  const [parsingDraft, setParsingDraft] = useState(false);
  const [draftFile, setDraftFile] = useState<File | null>(null);
  const [draftHint, setDraftHint] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [vendorId, setVendorId] = useState(cached?.vendors[0]?.id ?? '');
  const [vatRatePct, setVatRatePct] = useState<string>('10');
  const [dueDate, setDueDate] = useState('');
  const [expectedSubtotal, setExpectedSubtotal] = useState('10000000');
  const [expectedVat, setExpectedVat] = useState('1000000');
  const [expectedTotal, setExpectedTotal] = useState('11000000');
  const [formErrors, setFormErrors] = useState<{ title?: string; vendorId?: string; total?: string }>({});

  const load = useCallback(
    async (background = false, signal?: AbortSignal) => {
      if (background) setRefreshing(true);
      else setLoading(true);
      setError('');
      try {
        const [expRes, vendorRes] = await Promise.all([
          expensesApi.listExpenses(undefined, signal),
          isStaff
            ? expensesApi.listVendors(signal).catch(() => ({ vendors: [] }))
            : Promise.resolve({ vendors: [] }),
        ]);
        if (signal?.aborted) return;
        setExpenses(expRes.expenses);
        setVendors(vendorRes.vendors);
        writeViewCache(cacheOwner, 'expenses-list', {
          expenses: expRes.expenses,
          vendors: vendorRes.vendors,
        });
        if (vendorRes.vendors.length > 0) {
          setVendorId(prev => prev || vendorRes.vendors[0].id);
        }
      } catch (err) {
        if (signal?.aborted || isAbortError(err)) return;
        const msg =
          (err as Error).message ||
          biText(getLocale(), 'Không thể tải danh sách chi phí.', 'Unable to load expense records.');
        setError(msg);
        onNotice(msg);
      } finally {
        if (!signal?.aborted) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    [cacheOwner, isStaff, onNotice],
  );

  useEffect(() => {
    if (isViewCacheFresh(cacheOwner, 'expenses-list', 25_000)) return;
    const controller = new AbortController();
    void load(Boolean(readViewCache(cacheOwner, 'expenses-list')), controller.signal);
    return () => controller.abort();
  }, [cacheOwner, load]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = expenses.filter(item => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false;
      if (vendorFilter && item.vendorId !== vendorFilter) return false;
      if (dueStateFilter !== 'all') {
        const state = classifyDueState(
          item.dueDate,
          item.status === 'approved' || item.status === 'cancelled',
        );
        if (state !== dueStateFilter) return false;
      }
      if (!matchesDateRange(item.dueDate, dueFrom, dueTo)) return false;
      if (!matchesDateRange(item.updatedAt, updatedFrom, updatedTo)) return false;
      if (!matchesAmountRange(item.expectedTotalVnd, minAmount, maxAmount)) return false;
      if (!matchesExpenseVat(item, vatFilter)) return false;
      if (!q) return true;
      return (
        item.code.toLowerCase().includes(q) ||
        item.title.toLowerCase().includes(q) ||
        (item.vendorName ?? '').toLowerCase().includes(q) ||
        (item.vendorTaxCode ?? '').toLowerCase().includes(q)
      );
    });

    const dir = sortDir === 'asc' ? 1 : -1;
    return [...list].sort((a, b) => {
      if (sortKey === 'code') return a.code.localeCompare(b.code) * dir;
      if (sortKey === 'dueDate') {
        const da = a.dueDate ?? (dir === 1 ? '9999-12-31' : '');
        const db = b.dueDate ?? (dir === 1 ? '9999-12-31' : '');
        return da.localeCompare(db) * dir;
      }
      if (sortKey === 'amount') return (a.expectedTotalVnd - b.expectedTotalVnd) * dir;
      return a.updatedAt.localeCompare(b.updatedAt) * dir;
    });
  }, [
    expenses,
    statusFilter,
    vendorFilter,
    dueStateFilter,
    dueFrom,
    dueTo,
    updatedFrom,
    updatedTo,
    minAmount,
    maxAmount,
    vatFilter,
    search,
    sortDir,
    sortKey,
  ]);

  const filterResetKey = `${statusFilter}|${vendorFilter}|${dueStateFilter}|${dueFrom}|${dueTo}|${updatedFrom}|${updatedTo}|${minAmount}|${maxAmount}|${vatFilter}|${search}|${sortKey}|${sortDir}`;
  const pagination = usePaginationState({
    storageKey: 'expenses-list',
    defaultPageSize: 10,
    initialPage: initialQuery.page,
    totalItems: filtered.length,
    resetKey: filterResetKey,
  });

  const pagedRows = useMemo(
    () => filtered.slice(pagination.startIndex, pagination.endIndex),
    [filtered, pagination.startIndex, pagination.endIndex],
  );

  // Sync active filters + page cleanly to URL hash query without polluting browser history stack
  useEffect(() => {
    const params = new URLSearchParams();
    if (statusFilter !== 'all') params.set('status', statusFilter);
    if (vendorFilter) params.set('vendor', vendorFilter);
    if (dueStateFilter !== 'all') params.set('due', dueStateFilter);
    if (dueFrom) params.set('dueFrom', dueFrom);
    if (dueTo) params.set('dueTo', dueTo);
    if (updatedFrom) params.set('updFrom', updatedFrom);
    if (updatedTo) params.set('updTo', updatedTo);
    if (minAmount) params.set('minAmt', minAmount);
    if (maxAmount) params.set('maxAmt', maxAmount);
    if (vatFilter !== 'all') params.set('vat', vatFilter);
    if (sortKey !== 'updatedAt') params.set('sort', sortKey);
    if (sortDir !== 'desc') params.set('dir', sortDir);
    if (search.trim()) params.set('q', search.trim());
    if (pagination.page > 1) params.set('page', String(pagination.page));
    writeHashQuery('expenses', params);
  }, [
    statusFilter,
    vendorFilter,
    dueStateFilter,
    dueFrom,
    dueTo,
    updatedFrom,
    updatedTo,
    minAmount,
    maxAmount,
    vatFilter,
    sortKey,
    sortDir,
    search,
    pagination.page,
  ]);

  const toggleSort = (key: ExpenseSortKey) => {
    if (sortKey === key) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      setSortDir(key === 'dueDate' || key === 'code' ? 'asc' : 'desc');
    }
  };

  const toggleSelectRow = (id: string) => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const allPageSelected =
    pagedRows.length > 0 && pagedRows.every(row => selectedIds.has(row.id));

  const toggleSelectPage = () => {
    setSelectedIds(prev => {
      const next = new Set(prev);
      if (allPageSelected) {
        for (const row of pagedRows) next.delete(row.id);
      } else {
        for (const row of pagedRows) next.add(row.id);
      }
      return next;
    });
  };

  const handleBatchAction = async (kind: 'propose' | 'approve') => {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setBatchBusy(kind);
    try {
      const result =
        kind === 'propose'
          ? await expensesApi.batchPropose({ expenseIds: ids })
          : await expensesApi.batchApprove({ expenseIds: ids });
      invalidateViewCache(cacheOwner);
      setSelectedIds(new Set());
      const okCount = result.succeededIds.length;
      const failCount = result.failed.length;
      if (failCount === 0) {
        onNotice(
          kind === 'propose'
            ? bi(`Đã đề xuất phê duyệt ${okCount} khoản chi.`, `Proposed ${okCount} expenses.`)
            : bi(`Đã phê duyệt ${okCount} khoản chi.`, `Approved ${okCount} expenses.`),
        );
      } else {
        const sampleReason = result.failed[0]?.reason ?? '';
        onNotice(
          bi(
            `Thành công ${okCount}, bỏ qua ${failCount} hồ sơ (${sampleReason}).`,
            `Succeeded ${okCount}, skipped ${failCount} (${sampleReason}).`,
          ),
        );
      }
      await load(true);
    } catch (err) {
      onNotice(
        (err as Error).message ||
          bi('Không thể thực hiện thao tác hàng loạt.', 'Unable to complete batch action.'),
      );
    } finally {
      setBatchBusy(null);
    }
  };

  const handleSubtotalChange = (val: string, nextRate?: string) => {
    setExpectedSubtotal(val);
    const sub = Number.parseInt(val, 10) || 0;
    const rateStr = nextRate ?? vatRatePct;
    const rate = rateStr === 'kct' ? 0 : Number.parseFloat(rateStr) || 0;
    const vat = Math.round((sub * rate) / 100);
    setExpectedVat(String(vat));
    setExpectedTotal(String(sub + vat));
  };

  const handleVatRateChange = (nextRate: string) => {
    setVatRatePct(nextRate);
    handleSubtotalChange(expectedSubtotal, nextRate);
  };

  const handleDraftDrop = async (file: File) => {
    setDraftFile(file);
    setDraftHint('');
    setParsingDraft(true);
    try {
      const parsed = await expensesApi.parseExpenseDraft(file);
      if (parsed.suggestedTitle) setTitle(parsed.suggestedTitle);
      if (parsed.matchedVendorId) setVendorId(parsed.matchedVendorId);
      if (parsed.extractedFields.subtotalVnd > 0) {
        setExpectedSubtotal(String(parsed.extractedFields.subtotalVnd));
        setExpectedVat(String(parsed.extractedFields.vatAmountVnd));
        setExpectedTotal(
          String(
            parsed.extractedFields.totalVnd ||
              parsed.extractedFields.subtotalVnd + parsed.extractedFields.vatAmountVnd,
          ),
        );
      }
      if (parsed.suggestedVatRatePct !== null) {
        setVatRatePct(String(parsed.suggestedVatRatePct));
      }
      if (parsed.extractedFields.issueDate && !dueDate) {
        const dt = new Date(parsed.extractedFields.issueDate);
        if (!Number.isNaN(dt.getTime())) {
          dt.setUTCDate(dt.getUTCDate() + 15);
          setDueDate(dt.toISOString().slice(0, 10));
        }
      }
      setDraftHint(
        parsed.matchedVendorName
          ? bi(
              `Đã tự điền từ ${file.name} · Tự khớp NCC "${parsed.matchedVendorName}" (${parsed.extractionProvider}).`,
              `Auto-filled from ${file.name} · Matched vendor "${parsed.matchedVendorName}" (${parsed.extractionProvider}).`,
            )
          : bi(
              `Đã tự điền từ ${file.name} (${parsed.extractionProvider}). Hãy chọn Nhà cung cấp tương ứng.`,
              `Auto-filled from ${file.name} (${parsed.extractionProvider}). Please select a vendor.`,
            ),
      );
      setFormErrors({});
    } catch (err) {
      onNotice(
        (err as Error).message ||
          bi('Không thể đọc tự động tệp hóa đơn mẫu này.', 'Unable to auto-parse this invoice file.'),
      );
    } finally {
      setParsingDraft(false);
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const errs: { title?: string; vendorId?: string; total?: string } = {};
    if (title.trim().length < 2) {
      errs.title = bi('Tiêu đề cần tối thiểu 2 ký tự.', 'Title must be at least 2 characters.');
    }
    if (!vendorId) {
      errs.vendorId = bi('Vui lòng chọn nhà cung cấp.', 'Please select a vendor.');
    }
    const totalNum = Number.parseInt(expectedTotal, 10) || 0;
    if (totalNum < 1) {
      errs.total = bi('Tổng tiền phải lớn hơn 0 VND.', 'Total amount must be greater than 0 VND.');
    }
    setFormErrors(errs);
    if (Object.keys(errs).length > 0) return;

    setSaving(true);
    try {
      const rateNum = vatRatePct === 'kct' ? 0 : Number.parseFloat(vatRatePct);
      const res = await expensesApi.createExpense({
        title: title.trim(),
        description: description.trim(),
        currency: 'VND',
        vendorId,
        expectedSubtotalVnd: Math.max(0, Number.parseInt(expectedSubtotal, 10) || 0),
        expectedVatVnd: Math.max(0, Number.parseInt(expectedVat, 10) || 0),
        expectedTotalVnd: totalNum,
        vatRatePct: Number.isFinite(rateNum) ? rateNum : null,
        dueDate: dueDate.trim() || null,
      });
      if (draftFile) {
        try {
          await uploadExpenseInvoiceSmart(res.expense.id, draftFile);
        } catch {
          // Expense is already created; user can still upload on detail page.
        }
      }
      setCreatingOpen(false);
      setTitle('');
      setDescription('');
      setDueDate('');
      setDraftFile(null);
      setDraftHint('');
      setFormErrors({});
      invalidateViewCache(cacheOwner);
      onNotice(
        draftFile
          ? bi(
              `Đã tạo ${res.expense.code} và đính kèm tự động hóa đơn ${draftFile.name}.`,
              `Created ${res.expense.code} and attached ${draftFile.name}.`,
            )
          : bi(`Đã tạo khoản chi phí ${res.expense.code}.`, `Created expense ${res.expense.code}.`),
      );
      onNavigate(`expenses/${res.expense.id}`);
    } catch (err) {
      onNotice((err as Error).message || bi('Không thể tạo khoản chi phí.', 'Unable to create expense.'));
    } finally {
      setSaving(false);
    }
  };

  const clearAllFilters = () => {
    setStatusFilter('all');
    setVendorFilter('');
    setDueStateFilter('all');
    setDueFrom('');
    setDueTo('');
    setUpdatedFrom('');
    setUpdatedTo('');
    setMinAmount('');
    setMaxAmount('');
    setVatFilter('all');
    setSortKey('updatedAt');
    setSortDir('desc');
    setSearch('');
  };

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

  const vatFilterOptions = useMemo(
    () => [
      { value: 'all', label: bi('Tất cả thuế suất VAT', 'All VAT rates') },
      { value: '10', label: 'VAT 10%' },
      { value: '8', label: 'VAT 8%' },
      { value: '5', label: 'VAT 5%' },
      { value: '0', label: 'VAT 0%' },
      { value: 'kct', label: bi('Không chịu thuế (KCT)', 'Exempt (KCT)') },
    ],
    [bi],
  );

  const sortSelectValue = `${sortKey}:${sortDir}`;
  const sortSelectOptions = useMemo(
    () => [
      { value: 'updatedAt:desc', label: bi('Cập nhật mới nhất', 'Recently updated') },
      { value: 'updatedAt:asc', label: bi('Cập nhật cũ nhất', 'Oldest updated') },
      { value: 'dueDate:asc', label: bi('Hạn thanh toán gần nhất', 'Due date soonest') },
      { value: 'dueDate:desc', label: bi('Hạn thanh toán xa nhất', 'Due date latest') },
      { value: 'amount:desc', label: bi('Số tiền cao → thấp', 'Amount high → low') },
      { value: 'amount:asc', label: bi('Số tiền thấp → cao', 'Amount low → high') },
      { value: 'code:asc', label: bi('Mã hồ sơ A → Z', 'Code A → Z') },
    ],
    [bi],
  );

  const advancedFilterCount =
    (dueFrom || dueTo ? 1 : 0) +
    (updatedFrom || updatedTo ? 1 : 0) +
    (minAmount || maxAmount ? 1 : 0) +
    (vatFilter !== 'all' ? 1 : 0) +
    (sortKey !== 'updatedAt' || sortDir !== 'desc' ? 1 : 0);

  const activeChips: ActiveFilterChip[] = [];
  if (vendorFilter) {
    const vName = vendors.find(v => v.id === vendorFilter)?.name ?? vendorFilter;
    activeChips.push({
      key: 'vendor',
      label: `${bi('NCC', 'Vendor')}: ${vName}`,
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
      label: `${bi('Hạn thanh toán', 'Due date')}: ${formatDateRangeLabel(dueFrom, dueTo, locale)}`,
      onRemove: () => {
        setDueFrom('');
        setDueTo('');
      },
    });
  }
  if (updatedFrom || updatedTo) {
    activeChips.push({
      key: 'updated-range',
      label: `${bi('Ngày cập nhật', 'Updated')}: ${formatDateRangeLabel(updatedFrom, updatedTo, locale)}`,
      onRemove: () => {
        setUpdatedFrom('');
        setUpdatedTo('');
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
  if (vatFilter !== 'all') {
    const vatLabel = vatFilterOptions.find(o => o.value === vatFilter)?.label ?? vatFilter;
    activeChips.push({
      key: 'vat',
      label: vatLabel,
      onRemove: () => setVatFilter('all'),
    });
  }
  if (sortKey !== 'updatedAt' || sortDir !== 'desc') {
    const sLabel = sortSelectOptions.find(o => o.value === sortSelectValue)?.label ?? sortSelectValue;
    activeChips.push({
      key: 'sort',
      label: `${bi('Sắp xếp', 'Sort')}: ${sLabel}`,
      onRemove: () => {
        setSortKey('updatedAt');
        setSortDir('desc');
      },
    });
  }

  const hasFilters =
    statusFilter !== 'all' || search.trim().length > 0 || activeChips.length > 0;

  const activeVendors = useMemo(
    () => vendors.filter(v => v.status === 'active'),
    [vendors],
  );

  const vendorFilterOptions = useMemo(
    () => [
      { value: '', label: bi('Tất cả nhà cung cấp', 'All vendors') },
      ...vendors.map(v => ({ value: v.id, label: `${v.name} (${v.taxCode})` })),
    ],
    [bi, vendors],
  );

  const createVendorOptions = useMemo(
    () => [
      { value: '', label: bi('— Chọn nhà cung cấp —', '— Select vendor —') },
      ...activeVendors.map(v => ({ value: v.id, label: `${v.name} (MST: ${v.taxCode})` })),
    ],
    [activeVendors, bi],
  );

  const vatRateOptions = useMemo(
    () => [
      { value: '10', label: '10%' },
      { value: '8', label: '8%' },
      { value: '5', label: '5%' },
      { value: '0', label: '0%' },
      { value: 'kct', label: bi('KCT (0%)', 'Exempt (0%)') },
    ],
    [bi],
  );

  return (
    <section className="flex min-w-0 flex-1 flex-col">
      <WorkspaceHeader
        icon="receipt"
        title={isStaff ? bi('Chi phí & Hóa đơn', 'Expenses & Invoices') : bi('Hóa đơn của nhà cung cấp', 'Vendor Invoices')}
        subtitle={
          isStaff
            ? bi(
                'Theo dõi khoản chi, trích xuất 8 trường hóa đơn tự động và phê duyệt nội bộ',
                'Track assigned expenses, automated 8-field OCR extraction and internal approvals',
              )
            : bi(
                'Nộp hóa đơn điện tử (XML/PDF/ảnh) và theo dõi tiến độ đối chiếu',
                'Submit e-invoices (XML/PDF/images) and monitor verification status',
              )
        }
        badge={
          <span className="rounded-md border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums text-muted-foreground">
            {loading ? '…' : filtered.length}
          </span>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              onClick={() => void load(expenses.length > 0)}
              loading={loading || refreshing}
            >
              {!(loading || refreshing) && <RefreshCw className="size-3.5" aria-hidden="true" />}
              <span>{bi('Làm mới', 'Refresh')}</span>
            </Button>
            {isStaff && (
              <Button size="sm" onClick={() => setCreatingOpen(true)} data-testid="create-expense-btn">
                <Plus className="size-3.5" aria-hidden="true" />
                <span>{bi('Tạo khoản chi', 'New Expense')}</span>
              </Button>
            )}
          </div>
        }
      />

      <div className="page-block-enter mx-auto flex w-full max-w-[1600px] flex-col gap-4 px-3.5 py-4 sm:px-6 sm:py-6 lg:px-8">
        <SlowLoadingNotice visible={slow} onRetry={() => void load()} />
        {error && <ErrorMessage message={error} retry={() => void load()} />}

        <div ref={tableTopRef}>
        <FolderTabsCard<ExpenseStatus | 'all'>
          ariaLabel={bi('Lọc trạng thái chi phí', 'Filter expense status')}
          value={statusFilter}
          onChange={setStatusFilter}
          items={statusFilters}
          toolbar={
            <div className="flex w-full flex-col gap-2">
              <div className="flex w-full flex-wrap items-center justify-between gap-2.5">
                <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                  <span className="text-[13px] text-muted-foreground">
                    {bi('Hiển thị', 'Showing')}{' '}
                    <strong className="font-semibold text-foreground tabular-nums">
                      {loading ? '…' : filtered.length}
                    </strong>{' '}
                    {bi('khoản chi phí', 'expenses')}
                  </span>
                  {isStaff && vendors.length > 0 && (
                    <div className="w-full sm:w-52">
                      <AppSelect
                        value={vendorFilter}
                        onValueChange={setVendorFilter}
                        options={vendorFilterOptions}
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
                      ariaLabel={bi('Lọc tình trạng hạn thanh toán', 'Filter by due status')}
                      className="h-9 text-xs"
                    />
                  </div>
                </div>
                <div className="flex w-full items-center gap-2 sm:w-auto">
                  <div className="min-w-0 flex-1 sm:w-64">
                    <Input
                      value={search}
                      onChange={e => setSearch(e.target.value)}
                      placeholder={bi('Tìm mã, tiêu đề, NCC, MST…', 'Search code, title, vendor, tax ID…')}
                      startIcon={<Search className="size-4" aria-hidden="true" />}
                      className="h-9 text-sm"
                    />
                  </div>
                  <ListFilterPanel
                    activeCount={advancedFilterCount}
                    onResetAll={clearAllFilters}
                    title={bi('Lọc chi phí nâng cao', 'Advanced Expense Filters')}
                  >
                    <DateRangeFilter
                      label={bi('Khoảng hạn thanh toán', 'Due Date Range')}
                      fromValue={dueFrom}
                      toValue={dueTo}
                      onChange={(f, t) => {
                        setDueFrom(f);
                        setDueTo(t);
                      }}
                      idPrefix="exp-due"
                    />
                    <DateRangeFilter
                      label={bi('Khoảng ngày cập nhật', 'Updated Date Range')}
                      fromValue={updatedFrom}
                      toValue={updatedTo}
                      onChange={(f, t) => {
                        setUpdatedFrom(f);
                        setUpdatedTo(t);
                      }}
                      presets
                      idPrefix="exp-upd"
                    />
                    <AmountRangeFilter
                      label={bi('Khoảng tổng tiền dự kiến (VNĐ)', 'Expected Total Range (VND)')}
                      minValue={minAmount}
                      maxValue={maxAmount}
                      onChange={(min, max) => {
                        setMinAmount(min);
                        setMaxAmount(max);
                      }}
                    />
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium text-foreground">
                          {bi('Thuế suất VAT', 'VAT Rate')}
                        </Label>
                        <AppSelect
                          value={vatFilter}
                          onValueChange={val => setVatFilter(val as ExpenseVatFilter)}
                          options={vatFilterOptions}
                          ariaLabel={bi('Lọc theo thuế suất VAT', 'Filter by VAT rate')}
                          className="h-9 text-xs"
                        />
                      </div>
                      <div className="space-y-1.5">
                        <Label className="text-xs font-medium text-foreground">
                          {bi('Sắp xếp', 'Sort by')}
                        </Label>
                        <AppSelect
                          value={sortSelectValue}
                          onValueChange={val => {
                            const [k, d] = val.split(':') as [ExpenseSortKey, SortDirection];
                            setSortKey(k);
                            setSortDir(d);
                          }}
                          options={sortSelectOptions}
                          ariaLabel={bi('Sắp xếp danh sách chi phí', 'Sort expenses')}
                          className="h-9 text-xs"
                        />
                      </div>
                    </div>
                  </ListFilterPanel>
                </div>
              </div>
              <ActiveFilterChips chips={activeChips} onClearAll={clearAllFilters} className="border-t-0 px-0 py-0 sm:px-0" />
            </div>
          }
        >
          {loading ? (
            <TableRowsSkeleton rows={6} columns={isStaff ? 8 : 7} />
          ) : filtered.length === 0 ? (
            hasFilters ? (
              <EmptyState
                title={bi('Không tìm thấy khoản chi phù hợp', 'No matching expenses found')}
                description={bi(
                  'Thử xóa bộ lọc tìm kiếm, nhà cung cấp, khoảng tiền hoặc trạng thái để xem đầy đủ danh sách.',
                  'Clear search, vendor, amount, or status filters to see all expenses.',
                )}
                action={
                  <Button size="sm" variant="outline" onClick={clearAllFilters}>
                    {bi('Xóa bộ lọc', 'Clear filters')}
                  </Button>
                }
              />
            ) : isStaff ? (
              <EmptyState
                title={bi('Chưa có khoản chi phí nào', 'No expenses yet')}
                description={
                  vendors.length === 0
                    ? bi(
                        'Hãy thêm ít nhất một nhà cung cấp trong danh mục trước khi tạo khoản chi đầu tiên.',
                        'Add at least one vendor in the directory before creating your first expense.',
                      )
                    : bi(
                        'Tạo khoản chi phí đầu tiên và gán cho nhà cung cấp để bắt đầu luồng trích xuất hóa đơn OCR.',
                        'Create your first expense and assign it to a vendor to start OCR verification.',
                      )
                }
                action={
                  vendors.length === 0 ? (
                    <Button size="sm" onClick={() => onNavigate('vendors')}>
                      {bi('Đi tới Nhà cung cấp', 'Go to Vendors')}
                    </Button>
                  ) : (
                    <Button size="sm" onClick={() => setCreatingOpen(true)}>
                      <Plus className="size-3.5" aria-hidden="true" />
                      <span>{bi('Tạo khoản chi đầu tiên', 'Create first expense')}</span>
                    </Button>
                  )
                }
              />
            ) : (
              <EmptyState
                title={bi('Chưa có khoản chi nào được giao', 'No assigned expenses yet')}
                description={bi(
                  'Khi kế toán hoặc quản trị viên doanh nghiệp gán khoản chi phí mới cho bạn, hồ sơ sẽ xuất hiện ngay tại đây.',
                  'When the buyer assigns a new expense to your account, it will appear right here.',
                )}
              />
            )
          ) : (
            <>
              {/* Mobile Stacked Cards */}
              <div className="divide-y divide-border md:hidden" data-testid="expenses-mobile-cards">
                {pagedRows.map(item => {
                  const meta = getExpenseStatusMeta(item.status, locale);
                  const checked = selectedIds.has(item.id);
                  return (
                    <div
                      key={item.id}
                      onClick={() => onNavigate(`expenses/${item.id}`)}
                      className="flex cursor-pointer flex-col gap-2 px-3.5 py-3.5 transition-colors active:bg-muted/60"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2" onClick={e => e.stopPropagation()}>
                          {isStaff && (
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => toggleSelectRow(item.id)}
                              aria-label={`${bi('Chọn', 'Select')} ${item.code}`}
                            />
                          )}
                          <span className="truncate font-mono text-[12.5px] font-semibold text-foreground">
                            {item.code}
                          </span>
                          <CopyButton
                            value={item.code}
                            label={`${bi('Sao chép mã', 'Copy code')} ${item.code}`}
                            compact
                          />
                        </div>
                        <Badge variant={meta.variant}>{meta.label}</Badge>
                      </div>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onNavigate(`expenses/${item.id}`);
                        }}
                        className="line-clamp-2 cursor-pointer text-left text-[14px] font-medium leading-snug text-foreground focus-visible:outline-none focus-visible:underline"
                      >
                        {item.title}
                      </button>
                      <div className="flex items-start justify-between gap-2 text-[12px] text-muted-foreground">
                        <div className="min-w-0">
                          <div className="truncate">{item.vendorName || item.vendorId}</div>
                          {item.vendorTaxCode && (
                            <div className="font-mono text-[11px]">
                              {bi('MST', 'Tax ID')}: {item.vendorTaxCode}
                            </div>
                          )}
                        </div>
                        <span className="shrink-0 font-mono text-[14px] font-semibold tabular-nums text-foreground">
                          {formatVnd(item.expectedTotalVnd, locale)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between gap-2 text-[11.5px] text-muted-foreground">
                        <DueDateIndicator dueDate={item.dueDate} completed={item.status === 'approved'} />
                        <span className="font-mono tabular-nums">{formatDateVi(item.updatedAt, locale)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>

              <div className="hidden md:block">
                <Table embedded>
                <TableHeader>
                  <TableRow>
                    {isStaff && (
                      <TableHead className="w-10">
                        <Checkbox
                          checked={allPageSelected}
                          onCheckedChange={toggleSelectPage}
                          aria-label={bi('Chọn toàn bộ trang hiện tại', 'Select all rows on page')}
                        />
                      </TableHead>
                    )}
                    <SortableTableHead
                      label={bi('Mã', 'Code')}
                      active={sortKey === 'code'}
                      direction={sortDir}
                      onSort={() => toggleSort('code')}
                    />
                    <TableHead>{bi('Khoản chi phí', 'Expense')}</TableHead>
                    <TableHead>{bi('Nhà cung cấp', 'Vendor')}</TableHead>
                    <SortableTableHead
                      label={bi('Hạn thanh toán', 'Due Date')}
                      active={sortKey === 'dueDate'}
                      direction={sortDir}
                      onSort={() => toggleSort('dueDate')}
                    />
                    <SortableTableHead
                      label={bi('Tổng dự kiến', 'Expected Total')}
                      active={sortKey === 'amount'}
                      direction={sortDir}
                      onSort={() => toggleSort('amount')}
                      align="right"
                    />
                    <TableHead>{bi('Trạng thái', 'Status')}</TableHead>
                    <SortableTableHead
                      label={bi('Cập nhật', 'Updated')}
                      active={sortKey === 'updatedAt'}
                      direction={sortDir}
                      onSort={() => toggleSort('updatedAt')}
                      align="right"
                    />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {pagedRows.map(item => {
                    const meta = getExpenseStatusMeta(item.status, locale);
                    const checked = selectedIds.has(item.id);
                    return (
                      <TableRow
                        key={item.id}
                        tabIndex={0}
                        onClick={() => onNavigate(`expenses/${item.id}`)}
                        onKeyDown={e => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            onNavigate(`expenses/${item.id}`);
                          }
                        }}
                        className="group cursor-pointer"
                      >
                        {isStaff && (
                          <TableCell onClick={e => e.stopPropagation()}>
                            <Checkbox
                              checked={checked}
                              onCheckedChange={() => toggleSelectRow(item.id)}
                              aria-label={`${bi('Chọn', 'Select')} ${item.code}`}
                            />
                          </TableCell>
                        )}
                        <TableCell className="whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5" onClick={e => e.stopPropagation()}>
                            <span className="font-mono text-[13px] font-semibold text-foreground">{item.code}</span>
                            <CopyButton
                              value={item.code}
                              label={`${bi('Sao chép mã', 'Copy code')} ${item.code}`}
                              compact
                            />
                          </div>
                        </TableCell>
                        <TableCell>
                          <div
                            className="max-w-[280px] truncate font-medium text-foreground xl:max-w-[400px] 2xl:max-w-[500px]"
                            title={item.title}
                          >
                            {item.title}
                          </div>
                          {item.description && (
                            <div
                              className="mt-0.5 max-w-[280px] truncate text-[12.5px] text-muted-foreground xl:max-w-[400px]"
                              title={item.description}
                            >
                              {item.description}
                            </div>
                          )}
                        </TableCell>
                        <TableCell>
                          <div
                            className="max-w-[220px] truncate text-foreground xl:max-w-[320px]"
                            title={item.vendorName || item.vendorId}
                          >
                            {item.vendorName || item.vendorId}
                          </div>
                          {item.vendorTaxCode && (
                            <div className="whitespace-nowrap font-mono text-[12px] text-muted-foreground">
                              {bi('MST', 'Tax ID')}: {item.vendorTaxCode}
                            </div>
                          )}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <DueDateIndicator dueDate={item.dueDate} completed={item.status === 'approved'} />
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right font-mono font-semibold tabular-nums text-foreground">
                          {formatVnd(item.expectedTotalVnd, locale)}
                        </TableCell>
                        <TableCell className="whitespace-nowrap">
                          <Badge variant={meta.variant}>{meta.label}</Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-right font-mono text-[13px] text-muted-foreground tabular-nums">
                          <span className="inline-flex items-center gap-1.5">
                            <span>{formatDateVi(item.updatedAt, locale)}</span>
                            <ArrowRight
                              className="size-3.5 opacity-0 transition-[opacity,transform] duration-150 group-hover:translate-x-0.5 group-hover:opacity-100"
                              aria-hidden="true"
                            />
                          </span>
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
                totalItems={filtered.length}
                onPageChange={pagination.setPage}
                onPageSizeChange={pagination.setPageSize}
                itemLabel={bi('khoản chi phí', 'expenses')}
                scrollTargetRef={tableTopRef}
              />
            </>
          )}
        </FolderTabsCard>
        </div>
      </div>

      {/* Floating Bulk Action Bar */}
      {isStaff && selectedIds.size > 0 && (
        <div
          role="region"
          aria-label={bi('Thao tác hàng loạt', 'Bulk actions')}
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
            onClick={() => void handleBatchAction('propose')}
          >
            <Send className="size-3.5" aria-hidden="true" />
            <span>{bi('Đề xuất duyệt hàng loạt', 'Batch Propose')}</span>
          </Button>
          {session.role === 'admin' && (
            <Button
              size="sm"
              loading={batchBusy === 'approve'}
              disabled={batchBusy !== null}
              onClick={() => void handleBatchAction('approve')}
            >
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
              <span>{bi('Phê duyệt hàng loạt', 'Batch Approve')}</span>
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

      {creatingOpen && (
        <Dialog
          title={bi('Tạo khoản chi phí mới', 'Create New Expense')}
          description={bi(
            'Kéo thả nhanh hóa đơn XML/PDF để tự điền, hoặc nhập tay và gán cho nhà cung cấp.',
            'Drop an XML/PDF invoice to auto-fill all fields, or enter manually and assign to a vendor.',
          )}
          onClose={() => setCreatingOpen(false)}
        >
          <form onSubmit={handleCreate} className="space-y-3.5" noValidate>
            <div className="space-y-1.5">
              <FileDropzone
                compact
                data-testid="zero-typing-dropzone"
                file={draftFile}
                loading={parsingDraft}
                onFileSelect={file => void handleDraftDrop(file)}
                onClear={() => {
                  setDraftFile(null);
                  setDraftHint('');
                }}
                onError={msg => onNotice(msg)}
                title={bi('Thả hóa đơn XML / PDF / ảnh để tự điền (Zero-Typing)', 'Drop XML / PDF / image to auto-fill')}
                subtitle={bi(
                  'Tự nhận diện MST NCC, tiêu đề, tiền hàng, thuế suất GTGT và tự đính kèm bản v1',
                  'Auto-detects vendor Tax ID, title, subtotal, VAT rate, and attaches as v1',
                )}
              />
              {draftHint && (
                <p className="m-0 flex items-center gap-1.5 rounded-lg bg-primary/10 px-2.5 py-1.5 text-[12px] font-medium text-primary">
                  <Sparkles className="size-3.5 shrink-0" aria-hidden="true" />
                  <span>{draftHint}</span>
                </p>
              )}
            </div>

            <div className="space-y-1">
              <Label htmlFor="exp-title" className="text-xs">
                {bi('Tiêu đề khoản chi', 'Expense Title')}
              </Label>
              <Input
                id="exp-title"
                placeholder={bi('VD: Thuê hạ tầng Cloud tháng 12/2026', 'e.g. Cloud infrastructure Dec 2026')}
                value={title}
                onChange={e => {
                  setTitle(e.target.value);
                  if (formErrors.title) setFormErrors(p => ({ ...p, title: undefined }));
                }}
                aria-invalid={Boolean(formErrors.title) || undefined}
                aria-describedby={formErrors.title ? 'exp-title-err' : undefined}
                required
              />
              <FieldError id="exp-title-err" message={formErrors.title} />
            </div>

            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
              <div className="space-y-1">
                <Label htmlFor="exp-vendor" className="text-xs">
                  {bi('Nhà cung cấp', 'Vendor')}
                </Label>
                <AppSelect
                  id="exp-vendor"
                  value={vendorId}
                  onValueChange={val => {
                    setVendorId(val);
                    if (formErrors.vendorId) setFormErrors(p => ({ ...p, vendorId: undefined }));
                  }}
                  options={createVendorOptions}
                  placeholder={bi('Chọn nhà cung cấp', 'Select vendor')}
                  ariaLabel={bi('Nhà cung cấp', 'Vendor')}
                />
                <FieldError id="exp-vendor-err" message={formErrors.vendorId} />
              </div>

              <div className="space-y-1">
                <Label htmlFor="exp-due" className="text-xs">
                  {bi('Hạn thanh toán / đối soát', 'Due Date')}
                </Label>
                <DateInput
                  id="exp-due"
                  data-testid="exp-due-date"
                  value={dueDate}
                  onChange={setDueDate}
                />
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div className="space-y-1">
                <Label htmlFor="exp-sub" className="text-xs">
                  {bi('Trước thuế', 'Subtotal')}
                </Label>
                <Input
                  id="exp-sub"
                  type="number"
                  min={0}
                  value={expectedSubtotal}
                  onChange={e => handleSubtotalChange(e.target.value)}
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="exp-rate" className="text-xs">
                  {bi('Thuế suất', 'VAT Rate')}
                </Label>
                <AppSelect
                  id="exp-rate"
                  value={vatRatePct}
                  onValueChange={handleVatRateChange}
                  options={vatRateOptions}
                  ariaLabel={bi('Thuế suất GTGT', 'VAT Rate')}
                  className="font-mono"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="exp-vat" className="text-xs">
                  {bi('Thuế GTGT', 'VAT')}
                </Label>
                <Input
                  id="exp-vat"
                  type="number"
                  min={0}
                  value={expectedVat}
                  onChange={e => {
                    setExpectedVat(e.target.value);
                    const sub = Number.parseInt(expectedSubtotal, 10) || 0;
                    const vat = Number.parseInt(e.target.value, 10) || 0;
                    setExpectedTotal(String(sub + vat));
                  }}
                  className="font-mono tabular-nums"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="exp-total" className="text-xs">
                  {bi('Tổng tiền', 'Total')}
                </Label>
                <Input
                  id="exp-total"
                  type="number"
                  min={1}
                  value={expectedTotal}
                  onChange={e => {
                    setExpectedTotal(e.target.value);
                    if (formErrors.total) setFormErrors(p => ({ ...p, total: undefined }));
                  }}
                  aria-invalid={Boolean(formErrors.total) || undefined}
                  aria-describedby={formErrors.total ? 'exp-total-err' : undefined}
                  className="font-mono tabular-nums"
                />
              </div>
            </div>
            <FieldError id="exp-total-err" message={formErrors.total} />

            <div className="space-y-1">
              <Label htmlFor="exp-desc" className="text-xs">
                {bi('Ghi chú (tùy chọn)', 'Notes (optional)')}
              </Label>
              <Input
                id="exp-desc"
                placeholder={bi('Số hợp đồng, kỳ thanh toán…', 'Contract number, billing period…')}
                value={description}
                onChange={e => setDescription(e.target.value)}
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setCreatingOpen(false)}>
                {bi('Hủy', 'Cancel')}
              </Button>
              <Button type="submit" size="sm" loading={saving || parsingDraft}>
                {saving
                  ? bi('Đang tạo…', 'Creating…')
                  : draftFile
                    ? bi('Tạo khoản chi & Nộp v1', 'Create & Attach v1')
                    : bi('Tạo khoản chi', 'Create Expense')}
              </Button>
            </div>
          </form>
        </Dialog>
      )}
    </section>
  );
}
