import type {
  DashboardPipelineStage,
  DashboardSummary,
  DashboardTopVendor,
  FraudAlertItem,
  FraudAlertsResponse,
  FraudSeverity,
  ReportAgingBucket,
  ReportCashflowBucket,
  ReportsSummaryResponse,
  ReportVatEntry,
  ReportVendorBreakdown,
  SidebarCountsResponse,
  VatEligibility,
  VendorInvoiceHistoryItem,
  VendorPortalResponse,
} from '@verune/contracts';
import { BusinessError } from '../../../shared/kernel/business-error';
import {
  mergeExtractedFields,
  toExpenseRecord,
  toVendorRecord,
  type ExpenseInvoiceEntity,
} from '../domain/expenses';
import { generateReportsXlsx } from '../domain/xlsx-exporter';
import type { ExpensesPrincipal, ExpensesRepository } from './expenses.ports';

const FORMULA_PREFIX = /^[=+\-@\t\r]/;

export function escapeCsvCell(value: unknown): string {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR) unless it's a pure negative number
  const safe = FORMULA_PREFIX.test(raw) && !/^-\d+(?:\.\d+)?$/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export async function buildDashboardSummary(
  repo: ExpensesRepository,
  actor: ExpensesPrincipal,
): Promise<DashboardSummary> {
  if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
  const [allExpenses, fraudInvoices] = await Promise.all([
    repo.listExpenses(actor.organizationId),
    repo.listActiveInvoicesWithFraud(actor.organizationId),
  ]);

  const statusCounts: Record<string, number> = {
    assigned: 0,
    processing: 0,
    matched: 0,
    mismatch: 0,
    proposed: 0,
    approved: 0,
    rejected: 0,
    failed: 0,
  };

  let totalExpectedVnd = 0;
  let approvedTotalVnd = 0;
  let pendingTotalVnd = 0;
  let pendingReviewTotalVnd = 0;
  let approvedVatVnd = 0;
  let expectedVatTotalVnd = 0;
  let fraudBlockedTotalVnd = 0;
  const fraudExpenseIds = new Set(fraudInvoices.map(inv => inv.expenseId));
  const reviewStatuses = new Set(['matched', 'proposed', 'mismatch', 'failed']);
  const dayCounts = new Map<string, number>();
  const stageMap: Record<DashboardPipelineStage['key'], { count: number; totalVnd: number }> = {
    assigned: { count: 0, totalVnd: 0 },
    processing: { count: 0, totalVnd: 0 },
    attention: { count: 0, totalVnd: 0 },
    review: { count: 0, totalVnd: 0 },
    approved: { count: 0, totalVnd: 0 },
  };
  const vendorTotals = new Map<string, DashboardTopVendor>();

  for (const exp of allExpenses) {
    statusCounts[exp.status] = (statusCounts[exp.status] ?? 0) + 1;
    totalExpectedVnd += exp.expectedTotalVnd;
    if (exp.status === 'approved') {
      approvedTotalVnd += exp.expectedTotalVnd;
      approvedVatVnd += exp.expectedVatVnd;
    } else if (exp.status !== 'rejected') {
      pendingTotalVnd += exp.expectedTotalVnd;
    }
    if (exp.status !== 'rejected') {
      expectedVatTotalVnd += exp.expectedVatVnd;
    }
    if (reviewStatuses.has(exp.status)) {
      pendingReviewTotalVnd += exp.expectedTotalVnd;
    }
    if (fraudExpenseIds.has(exp.id) && exp.status !== 'approved') {
      fraudBlockedTotalVnd += exp.expectedTotalVnd;
    }

    const dayKey = exp.updatedAt.toISOString().slice(0, 10);
    dayCounts.set(dayKey, (dayCounts.get(dayKey) ?? 0) + 1);

    const stageKey: DashboardPipelineStage['key'] =
      exp.status === 'assigned'
        ? 'assigned'
        : exp.status === 'processing'
          ? 'processing'
          : exp.status === 'mismatch' || exp.status === 'failed' || exp.status === 'rejected'
            ? 'attention'
            : exp.status === 'approved'
              ? 'approved'
              : 'review';
    stageMap[stageKey].count += 1;
    stageMap[stageKey].totalVnd += exp.expectedTotalVnd;

    const existingVendor = vendorTotals.get(exp.vendorId) ?? {
      vendorId: exp.vendorId,
      vendorName: exp.vendorName ?? 'Nhà cung cấp',
      vendorTaxCode: exp.vendorTaxCode ?? '',
      expenseCount: 0,
      approvedCount: 0,
      totalVnd: 0,
      approvedVnd: 0,
      outstandingVnd: 0,
    };
    existingVendor.expenseCount += 1;
    existingVendor.totalVnd += exp.expectedTotalVnd;
    if (exp.status === 'approved') {
      existingVendor.approvedCount += 1;
      existingVendor.approvedVnd += exp.expectedTotalVnd;
    } else if (exp.status !== 'rejected') {
      existingVendor.outstandingVnd += exp.expectedTotalVnd;
    }
    vendorTotals.set(exp.vendorId, existingVendor);
  }

  const totalExpenses = allExpenses.length;
  const pendingReview =
    (statusCounts.proposed ?? 0) +
    (statusCounts.mismatch ?? 0) +
    (statusCounts.matched ?? 0) +
    (statusCounts.failed ?? 0);
  const approvedCount = statusCounts.approved ?? 0;
  const evaluatedCount =
    (statusCounts.matched ?? 0) +
    (statusCounts.mismatch ?? 0) +
    (statusCounts.proposed ?? 0) +
    approvedCount +
    (statusCounts.rejected ?? 0);
  const cleanCount = (statusCounts.matched ?? 0) + (statusCounts.proposed ?? 0) + approvedCount;
  const matchedRatePct = evaluatedCount > 0 ? Math.round((cleanCount / evaluatedCount) * 100) : 0;

  const today = new Date();
  const activityDays: Array<{ date: string; count: number }> = [];
  for (let i = 83; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() - i));
    const key = d.toISOString().slice(0, 10);
    activityDays.push({ date: key, count: dayCounts.get(key) ?? 0 });
  }

  const pipelineStages: DashboardPipelineStage[] = [
    { key: 'assigned', label: 'Chờ NCC gửi hóa đơn', filterStatus: 'assigned', ...stageMap.assigned },
    { key: 'processing', label: 'Đang nhận & đối chiếu OCR', filterStatus: 'processing', ...stageMap.processing },
    { key: 'attention', label: 'Tạm giữ · Lệch / Từ chối', filterStatus: 'mismatch', ...stageMap.attention },
    { key: 'review', label: 'Hợp lệ · Chờ duyệt chi', filterStatus: 'proposed', ...stageMap.review },
    { key: 'approved', label: 'Đã duyệt chi thanh toán', filterStatus: 'approved', ...stageMap.approved },
  ];

  const topVendors = [...vendorTotals.values()].sort((a, b) => b.totalVnd - a.totalVnd).slice(0, 5);

  const actionableStatuses = new Set(['proposed', 'mismatch', 'matched', 'failed']);
  const actionableExpenses = allExpenses
    .filter(e => actionableStatuses.has(e.status))
    .slice(0, 8)
    .map(toExpenseRecord);

  const awaitingInvoiceExpenses = allExpenses
    .filter(e => e.status === 'assigned')
    .sort((a, b) => {
      const dueA = a.dueDate ?? '9999-12-31';
      const dueB = b.dueDate ?? '9999-12-31';
      if (dueA !== dueB) return dueA.localeCompare(dueB);
      return b.updatedAt.getTime() - a.updatedAt.getTime();
    })
    .slice(0, 10)
    .map(toExpenseRecord);

  return {
    totalExpenses,
    pendingReview,
    approvedCount,
    matchedRatePct,
    fraudAlertCount: fraudInvoices.length,
    totalExpectedVnd,
    approvedTotalVnd,
    pendingTotalVnd,
    pendingReviewTotalVnd,
    approvedVatVnd,
    expectedVatTotalVnd,
    fraudBlockedTotalVnd,
    statusCounts,
    activityDays,
    pipelineStages,
    topVendors,
    actionableExpenses,
    awaitingInvoiceExpenses,
  };
}

export async function buildSidebarCounts(
  repo: ExpensesRepository,
  actor: ExpensesPrincipal,
): Promise<SidebarCountsResponse> {
  const unreadNotifications = await repo.countUnreadNotifications(actor.organizationId, actor.id);
  if (actor.role === 'vendor') {
    const expenses = actor.vendorId
      ? await repo.listExpenses(actor.organizationId, { vendorId: actor.vendorId })
      : [];
    const vendorActionCount = expenses.filter(
      e => e.status === 'assigned' || e.status === 'rejected' || e.status === 'failed',
    ).length;
    return {
      reviewQueueCount: 0,
      fraudAlertCount: 0,
      vendorActionCount,
      unreadNotifications,
    };
  }

  const [expenses, fraudInvoices] = await Promise.all([
    repo.listExpenses(actor.organizationId),
    repo.listActiveInvoicesWithFraud(actor.organizationId),
  ]);
  const reviewQueueCount = expenses.filter(
    e => e.status === 'mismatch' || e.status === 'failed' || e.status === 'matched' || e.status === 'proposed',
  ).length;
  return {
    reviewQueueCount,
    fraudAlertCount: fraudInvoices.length,
    vendorActionCount: 0,
    unreadNotifications,
  };
}

export async function buildFraudAlerts(
  repo: ExpensesRepository,
  actor: ExpensesPrincipal,
): Promise<FraudAlertsResponse> {
  if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
  const [expenses, fraudInvoices] = await Promise.all([
    repo.listExpenses(actor.organizationId),
    repo.listActiveInvoicesWithFraud(actor.organizationId),
  ]);
  const expenseById = new Map(expenses.map(e => [e.id, e]));
  const severityRank: Record<FraudSeverity, number> = {
    critical: 4,
    high: 3,
    medium: 2,
    low: 1,
  };

  const counts = { total: 0, critical: 0, high: 0, medium: 0, low: 0 };
  const items: FraudAlertItem[] = [];

  for (const inv of fraudInvoices) {
    const exp = expenseById.get(inv.expenseId);
    if (!exp || inv.fraudFindings.length === 0) continue;
    let highest: FraudSeverity = 'low';
    for (const f of inv.fraudFindings) {
      if (severityRank[f.severity] > severityRank[highest]) highest = f.severity;
    }
    counts.total += 1;
    counts[highest] += 1;
    items.push({
      invoiceId: inv.id,
      expenseId: exp.id,
      expenseCode: exp.code,
      expenseTitle: exp.title,
      expenseStatus: exp.status,
      vendorId: exp.vendorId,
      vendorName: exp.vendorName ?? 'Nhà cung cấp',
      vendorTaxCode: exp.vendorTaxCode ?? '',
      filename: inv.filename,
      version: inv.version,
      matchStatus: inv.matchStatus,
      expectedTotalVnd: exp.expectedTotalVnd,
      updatedAt: inv.updatedAt.toISOString(),
      highestSeverity: highest,
      findings: inv.fraudFindings,
    });
  }

  items.sort((a, b) => {
    const rankDelta = severityRank[b.highestSeverity] - severityRank[a.highestSeverity];
    if (rankDelta !== 0) return rankDelta;
    return b.updatedAt.localeCompare(a.updatedAt);
  });

  return { items, counts };
}

export async function buildReportsSummary(
  repo: ExpensesRepository,
  actor: ExpensesPrincipal,
  range?: { from?: string; to?: string },
): Promise<ReportsSummaryResponse> {
  if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
  const fromIso = range?.from && /^\d{4}-\d{2}-\d{2}$/.test(range.from) ? range.from : null;
  const toIso = range?.to && /^\d{4}-\d{2}-\d{2}$/.test(range.to) ? range.to : null;

  const toVnDate = (d: Date): string =>
    new Date(d.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const todayVn = toVnDate(new Date());
  const parseIsoDayUtc = (iso: string): number => {
    const [y, m, d] = iso.split('-').map(n => Number.parseInt(n, 10));
    return Date.UTC(y || 1970, (m || 1) - 1, d || 1);
  };
  const todayUtcMs = parseIsoDayUtc(todayVn);

  const [allExpenses, allInvoices, allVendors] = await Promise.all([
    repo.listExpenses(actor.organizationId),
    repo.listAllOrgInvoices(actor.organizationId),
    repo.listVendors(actor.organizationId),
  ]);

  const vendorCodeById = new Map(allVendors.map(v => [v.id, v.code]));
  const activeInvoiceByExpense = new Map<string, ExpenseInvoiceEntity>();
  for (const inv of allInvoices) {
    if (inv.isActive && !activeInvoiceByExpense.has(inv.expenseId)) {
      activeInvoiceByExpense.set(inv.expenseId, inv);
    }
  }

  const filteredExpenses = allExpenses.filter(exp => {
    const inv = activeInvoiceByExpense.get(exp.id);
    const merged = inv ? mergeExtractedFields(inv.extractedFields, inv.editedFields) : null;
    const effectiveDay =
      merged?.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(merged.issueDate)
        ? merged.issueDate
        : toVnDate(exp.createdAt);
    if (fromIso && effectiveDay < fromIso) return false;
    if (toIso && effectiveDay > toIso) return false;
    return true;
  });

  let approvedCount = 0;
  let pendingCount = 0;
  let evaluatedCount = 0;
  let cleanCount = 0;
  let fraudCount = 0;
  let subtotalVnd = 0;
  let vatVnd = 0;
  let totalVnd = 0;
  let deductibleCount = 0;
  let deductibleSubtotalVnd = 0;
  let deductibleVatVnd = 0;
  let deductibleTotalVnd = 0;
  let pendingVatVnd = 0;
  let ineligibleVatVnd = 0;

  const agingMap: Record<ReportAgingBucket['key'], ReportAgingBucket> = {
    current: { key: 'current', count: 0, totalVnd: 0 },
    overdue_1_30: { key: 'overdue_1_30', count: 0, totalVnd: 0 },
    overdue_31_60: { key: 'overdue_31_60', count: 0, totalVnd: 0 },
    overdue_60_plus: { key: 'overdue_60_plus', count: 0, totalVnd: 0 },
  };

  const cashflowMap: Record<ReportCashflowBucket['key'], ReportCashflowBucket> = {
    overdue: { key: 'overdue', labelVi: 'Đã quá hạn', labelEn: 'Overdue', count: 0, totalVnd: 0 },
    next_7d: { key: 'next_7d', labelVi: 'Trong 7 ngày tới', labelEn: 'Next 7 days', count: 0, totalVnd: 0 },
    next_14d: { key: 'next_14d', labelVi: '8 – 14 ngày tới', labelEn: '8 – 14 days', count: 0, totalVnd: 0 },
    next_30d: { key: 'next_30d', labelVi: '15 – 30 ngày tới', labelEn: '15 – 30 days', count: 0, totalVnd: 0 },
    later: { key: 'later', labelVi: 'Sau 30 ngày', labelEn: '30+ days', count: 0, totalVnd: 0 },
    no_due_date: { key: 'no_due_date', labelVi: 'Chưa gắn hạn chi', labelEn: 'No due date', count: 0, totalVnd: 0 },
  };

  const vendorMap = new Map<string, ReportVendorBreakdown>();
  const vatRegister: ReportVatEntry[] = [];

  for (const exp of filteredExpenses) {
    const inv = activeInvoiceByExpense.get(exp.id);
    const merged = inv ? mergeExtractedFields(inv.extractedFields, inv.editedFields) : null;
    const hasExtractedTotal = Boolean(merged && merged.totalVnd !== 0);
    const lineSub = hasExtractedTotal && merged ? merged.subtotalVnd : exp.expectedSubtotalVnd;
    const lineVat = hasExtractedTotal && merged ? merged.vatAmountVnd : exp.expectedVatVnd;
    const lineTotal = hasExtractedTotal && merged ? merged.totalVnd : exp.expectedTotalVnd;
    const invFraudCount = inv?.fraudFindings.length ?? 0;
    const hasCriticalFraud = Boolean(inv?.fraudFindings.some(f => f.severity === 'critical'));

    let vatEligibility: VatEligibility;
    if (exp.status === 'cancelled' || exp.status === 'rejected') {
      vatEligibility = 'ineligible';
    } else if (exp.status === 'approved') {
      vatEligibility = hasCriticalFraud ? 'ineligible' : 'deductible';
    } else {
      vatEligibility = 'pending';
    }

    const isCancelled = exp.status === 'cancelled';
    if (!isCancelled) {
      subtotalVnd += lineSub;
      vatVnd += lineVat;
      totalVnd += lineTotal;
      if (invFraudCount > 0) fraudCount += 1;
    }

    if (vatEligibility === 'deductible') {
      deductibleCount += 1;
      deductibleSubtotalVnd += lineSub;
      deductibleVatVnd += lineVat;
      deductibleTotalVnd += lineTotal;
    } else if (vatEligibility === 'pending') {
      pendingVatVnd += lineVat;
    } else if (!isCancelled) {
      ineligibleVatVnd += lineVat;
    }

    if (exp.status === 'approved') approvedCount += 1;
    const isOpenObligation =
      exp.status === 'assigned' ||
      exp.status === 'processing' ||
      exp.status === 'mismatch' ||
      exp.status === 'matched' ||
      exp.status === 'proposed' ||
      exp.status === 'failed';
    if (isOpenObligation) {
      pendingCount += 1;
      if (exp.dueDate && /^\d{4}-\d{2}-\d{2}$/.test(exp.dueDate)) {
        const deltaDays = Math.round((parseIsoDayUtc(exp.dueDate) - todayUtcMs) / 86_400_000);
        if (deltaDays >= 0) {
          agingMap.current.count += 1;
          agingMap.current.totalVnd += lineTotal;
          if (deltaDays <= 7) {
            cashflowMap.next_7d.count += 1;
            cashflowMap.next_7d.totalVnd += lineTotal;
          } else if (deltaDays <= 14) {
            cashflowMap.next_14d.count += 1;
            cashflowMap.next_14d.totalVnd += lineTotal;
          } else if (deltaDays <= 30) {
            cashflowMap.next_30d.count += 1;
            cashflowMap.next_30d.totalVnd += lineTotal;
          } else {
            cashflowMap.later.count += 1;
            cashflowMap.later.totalVnd += lineTotal;
          }
        } else {
          const overdueDays = -deltaDays;
          cashflowMap.overdue.count += 1;
          cashflowMap.overdue.totalVnd += lineTotal;
          if (overdueDays <= 30) {
            agingMap.overdue_1_30.count += 1;
            agingMap.overdue_1_30.totalVnd += lineTotal;
          } else if (overdueDays <= 60) {
            agingMap.overdue_31_60.count += 1;
            agingMap.overdue_31_60.totalVnd += lineTotal;
          } else {
            agingMap.overdue_60_plus.count += 1;
            agingMap.overdue_60_plus.totalVnd += lineTotal;
          }
        }
      } else {
        agingMap.current.count += 1;
        agingMap.current.totalVnd += lineTotal;
        cashflowMap.no_due_date.count += 1;
        cashflowMap.no_due_date.totalVnd += lineTotal;
      }
    }

    if (['matched', 'mismatch', 'proposed', 'approved', 'rejected'].includes(exp.status)) {
      evaluatedCount += 1;
      if (['matched', 'proposed', 'approved'].includes(exp.status)) cleanCount += 1;
    }

    const vName = exp.vendorName ?? 'Nhà cung cấp';
    const vTax = exp.vendorTaxCode ?? '';
    if (!isCancelled) {
      const existingVendor = vendorMap.get(exp.vendorId) ?? {
        vendorId: exp.vendorId,
        vendorName: vName,
        vendorTaxCode: vTax,
        expenseCount: 0,
        approvedCount: 0,
        totalSubtotalVnd: 0,
        totalVatVnd: 0,
        totalVnd: 0,
        fraudCount: 0,
      };
      existingVendor.expenseCount += 1;
      if (exp.status === 'approved') existingVendor.approvedCount += 1;
      existingVendor.totalSubtotalVnd += lineSub;
      existingVendor.totalVatVnd += lineVat;
      existingVendor.totalVnd += lineTotal;
      if (invFraudCount > 0) existingVendor.fraudCount += 1;
      vendorMap.set(exp.vendorId, existingVendor);
    }

    const effectiveIssueDate =
      merged?.issueDate && /^\d{4}-\d{2}-\d{2}$/.test(merged.issueDate)
        ? merged.issueDate
        : toVnDate(exp.createdAt);

    vatRegister.push({
      expenseId: exp.id,
      expenseCode: exp.code,
      expenseTitle: exp.title,
      expenseStatus: exp.status,
      vendorCode: vendorCodeById.get(exp.vendorId) ?? '',
      vendorName: vName,
      vendorTaxCode: vTax,
      invoiceNumber: merged?.invoiceNumber ?? '',
      invoiceSeries: merged?.invoiceSeries ?? '',
      issueDate: effectiveIssueDate,
      dueDate: exp.dueDate,
      vatRatePct:
        exp.vatRatePct ?? (lineSub > 0 ? Math.round((lineVat / lineSub) * 100) : null),
      subtotalVnd: lineSub,
      vatAmountVnd: lineVat,
      totalVnd: lineTotal,
      matchStatus: inv?.matchStatus ?? 'pending',
      fraudCount: invFraudCount,
      vatEligibility,
    });
  }

  return {
    period: { from: fromIso, to: toIso },
    totals: {
      expenseCount: filteredExpenses.filter(e => e.status !== 'cancelled').length,
      approvedCount,
      pendingCount,
      matchedRatePct: evaluatedCount > 0 ? Math.round((cleanCount / evaluatedCount) * 100) : 0,
      fraudCount,
      subtotalVnd,
      vatVnd,
      totalVnd,
      deductibleCount,
      deductibleSubtotalVnd,
      deductibleVatVnd,
      deductibleTotalVnd,
      pendingVatVnd,
      ineligibleVatVnd,
    },
    byVendor: [...vendorMap.values()].sort((a, b) => b.totalVnd - a.totalVnd),
    vatRegister,
    apAging: [
      agingMap.current,
      agingMap.overdue_1_30,
      agingMap.overdue_31_60,
      agingMap.overdue_60_plus,
    ],
    cashflowForecast: [
      cashflowMap.overdue,
      cashflowMap.next_7d,
      cashflowMap.next_14d,
      cashflowMap.next_30d,
      cashflowMap.later,
      cashflowMap.no_due_date,
    ],
  };
}

export function formatReportsCsv(
  summary: ReportsSummaryResponse,
  format: 'vat_csv' | 'vendor_csv' | 'misa_csv',
): string {
  if (format === 'vendor_csv') {
    const header = [
      'Mã số thuế',
      'Nhà cung cấp',
      'Số khoản chi',
      'Đã duyệt',
      'Tiền trước thuế (VND)',
      'Thuế GTGT (VND)',
      'Tổng thanh toán (VND)',
      'Số hồ sơ cảnh báo Fraud',
    ];
    const rows = summary.byVendor.map(v =>
      [
        v.vendorTaxCode,
        v.vendorName,
        v.expenseCount,
        v.approvedCount,
        v.totalSubtotalVnd,
        v.totalVatVnd,
        v.totalVnd,
        v.fraudCount,
      ]
        .map(escapeCsvCell)
        .join(','),
    );
    return `\uFEFF${[header.map(escapeCsvCell).join(','), ...rows].join('\r\n')}\r\n`;
  }

  if (format === 'misa_csv') {
    const header = [
      'Ngày hạch toán',
      'Ngày chứng từ',
      'Số chứng từ',
      'Diễn giải',
      'Mã NCC',
      'Tên nhà cung cấp',
      'MST',
      'TK Nợ chi phí',
      'TK Thuế GTGT',
      'TK Có công nợ',
      'Tiền hàng (VND)',
      'Thuế GTGT (VND)',
      'Tổng tiền (VND)',
      'Ký hiệu HĐ',
      'Số hóa đơn',
      'Ngày hóa đơn',
      'Trạng thái khấu trừ',
    ];
    const rows = summary.vatRegister
      .filter(r => r.expenseStatus !== 'cancelled')
      .map(r =>
        [
          r.issueDate,
          r.issueDate,
          r.expenseCode,
          r.expenseTitle,
          r.vendorCode ?? '',
          r.vendorName,
          r.vendorTaxCode,
          '642',
          '1331',
          '331',
          r.subtotalVnd,
          r.vatAmountVnd,
          r.totalVnd,
          r.invoiceSeries,
          r.invoiceNumber,
          r.issueDate,
          r.vatEligibility,
        ]
          .map(escapeCsvCell)
          .join(','),
      );
    return `\uFEFF${[header.map(escapeCsvCell).join(','), ...rows].join('\r\n')}\r\n`;
  }

  const header = [
    'Mã chi phí',
    'Nội dung',
    'Trạng thái',
    'Điều kiện khấu trừ (TT80)',
    'Nhà cung cấp',
    'MST bên bán',
    'Ký hiệu HĐ',
    'Số hóa đơn',
    'Ngày lập',
    'Tiền trước thuế (VND)',
    'Thuế GTGT (VND)',
    'Tổng cộng (VND)',
    'Đối chiếu OCR',
    'Cảnh báo Fraud',
  ];
  const rows = summary.vatRegister.map(r =>
    [
      r.expenseCode,
      r.expenseTitle,
      r.expenseStatus,
      r.vatEligibility,
      r.vendorName,
      r.vendorTaxCode,
      r.invoiceSeries,
      r.invoiceNumber,
      r.issueDate,
      r.subtotalVnd,
      r.vatAmountVnd,
      r.totalVnd,
      r.matchStatus,
      r.fraudCount,
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return `\uFEFF${[header.map(escapeCsvCell).join(','), ...rows].join('\r\n')}\r\n`;
}

export async function buildReportsXlsx(
  repo: ExpensesRepository,
  actor: ExpensesPrincipal,
  range?: { from?: string; to?: string },
): Promise<Buffer> {
  const summary = await buildReportsSummary(repo, actor, range);
  return generateReportsXlsx(summary);
}

export async function buildVendorPortal(
  repo: ExpensesRepository,
  actor: ExpensesPrincipal,
): Promise<VendorPortalResponse> {
  if (actor.role !== 'vendor' || !actor.vendorId) throw new BusinessError('FORBIDDEN');
  const [vendor, expenses, orgInvoices] = await Promise.all([
    repo.getVendor(actor.organizationId, actor.vendorId),
    repo.listExpenses(actor.organizationId, { vendorId: actor.vendorId }),
    repo.listAllOrgInvoices(actor.organizationId),
  ]);

  const expenseById = new Map(expenses.map(e => [e.id, e]));
  const vendorInvoices = orgInvoices.filter(inv => expenseById.has(inv.expenseId));

  const urgentStatuses = new Set(['assigned', 'rejected', 'failed']);
  const processingStatuses = new Set(['processing', 'matched', 'mismatch', 'proposed']);

  const urgentExpenses = expenses
    .filter(e => urgentStatuses.has(e.status))
    .sort((a, b) => {
      const pa = a.status === 'rejected' || a.status === 'failed' ? 0 : 1;
      const pb = b.status === 'rejected' || b.status === 'failed' ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return (a.dueDate ?? '9999-12-31').localeCompare(b.dueDate ?? '9999-12-31');
    });

  let processingCount = 0;
  let approvedCount = 0;
  let approvedTotalVnd = 0;
  let pendingTotalVnd = 0;
  let submittedExpensesCount = 0;
  let firstPassCleanCount = 0;

  const invoicesByExpense = new Map<string, ExpenseInvoiceEntity[]>();
  for (const inv of vendorInvoices) {
    const list = invoicesByExpense.get(inv.expenseId) ?? [];
    list.push(inv);
    invoicesByExpense.set(inv.expenseId, list);
  }

  for (const exp of expenses) {
    if (processingStatuses.has(exp.status)) {
      processingCount += 1;
      pendingTotalVnd += exp.expectedTotalVnd;
    } else if (exp.status === 'approved') {
      approvedCount += 1;
      approvedTotalVnd += exp.expectedTotalVnd;
    } else if (urgentStatuses.has(exp.status)) {
      pendingTotalVnd += exp.expectedTotalVnd;
    }

    const versions = invoicesByExpense.get(exp.id) ?? [];
    if (versions.length > 0) {
      submittedExpensesCount += 1;
      const v1 = versions.find(v => v.version === 1);
      if (v1 && v1.matchStatus === 'matched' && v1.fraudFindings.length === 0) {
        firstPassCleanCount += 1;
      }
    }
  }

  const invoiceHistory: VendorInvoiceHistoryItem[] = vendorInvoices.map(inv => {
    const exp = expenseById.get(inv.expenseId)!;
    const merged = mergeExtractedFields(inv.extractedFields, inv.editedFields);
    return {
      invoiceId: inv.id,
      expenseId: exp.id,
      expenseCode: exp.code,
      expenseTitle: exp.title,
      expenseStatus: exp.status,
      decisionReason: exp.decisionReason,
      dueDate: exp.dueDate,
      version: inv.version,
      isActive: inv.isActive,
      filename: inv.filename,
      matchStatus: inv.matchStatus,
      mismatchCount: inv.mismatchReasons.length,
      fraudCount: inv.fraudFindings.length,
      expectedTotalVnd: exp.expectedTotalVnd,
      extractedTotalVnd: merged ? merged.totalVnd : null,
      createdAt: inv.createdAt.toISOString(),
    };
  });

  return {
    vendor: vendor ? toVendorRecord(vendor) : null,
    kpis: {
      totalAssigned: expenses.length,
      urgentActionCount: urgentExpenses.length,
      processingCount,
      approvedCount,
      approvedTotalVnd,
      pendingTotalVnd,
      firstPassRatePct:
        submittedExpensesCount > 0 ? Math.round((firstPassCleanCount / submittedExpensesCount) * 100) : 100,
    },
    urgentExpenses: urgentExpenses.map(toExpenseRecord),
    invoiceHistory,
  };
}

export function formatVendorStatementsCsv(portal: VendorPortalResponse): string {
  const header = [
    'Mã chi phí',
    'Nội dung',
    'Phiên bản HĐ',
    'Tệp hóa đơn',
    'Trạng thái hồ sơ',
    'Kết quả đối chiếu',
    'Giá trị dự kiến (VND)',
    'Giá trị trích xuất (VND)',
    'Hạn nộp',
    'Ngày tải lên',
    'Ghi chú duyệt/từ chối',
  ];
  const rows = portal.invoiceHistory.map(row =>
    [
      row.expenseCode,
      row.expenseTitle,
      `v${row.version}`,
      row.filename,
      row.expenseStatus,
      row.matchStatus,
      row.expectedTotalVnd,
      row.extractedTotalVnd ?? '',
      row.dueDate ?? '',
      row.createdAt.slice(0, 10),
      row.decisionReason ?? '',
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return `\uFEFF${[header.map(escapeCsvCell).join(','), ...rows].join('\r\n')}\r\n`;
}

export function formatAuditCsv(
  events: Array<{
    seq: number;
    createdAt: Date;
    actorRole: string;
    actorId: string | null;
    action: string;
    targetType: string;
    targetId: string;
    prevHash: string;
    eventHash: string;
    payload: Record<string, unknown> | null;
  }>,
): string {
  const header = [
    'seq',
    'created_at',
    'actor_role',
    'actor_id',
    'action',
    'target_type',
    'target_id',
    'prev_hash',
    'event_hash',
    'payload',
  ]
    .map(escapeCsvCell)
    .join(',');
  const lines = events.map(e =>
    [
      e.seq,
      e.createdAt.toISOString(),
      e.actorRole,
      e.actorId ?? '',
      e.action,
      e.targetType,
      e.targetId,
      e.prevHash,
      e.eventHash,
      JSON.stringify(e.payload ?? {}),
    ]
      .map(escapeCsvCell)
      .join(','),
  );
  return `\uFEFF${[header, ...lines].join('\r\n')}\r\n`;
}
