import type {
  AgentBenchmarkReport,
  AgentMonitorMetrics,
  AuditEventRecord,
  BatchExpenseActionInput,
  BatchExpenseActionResult,
  CancelExpenseInput,
  ChainVerifyResult,
  ConfirmExpenseUploadInput,
  CreateExpenseCommentInput,
  CreateExpenseInput,
  CreateVendorInput,
  CreateWatchlistInput,
  DashboardSummary,
  DemoAccountDescriptor,
  DemoEvaluateResponse,
  DemoSampleDescriptor,
  DemoSandboxResponse,
  EditExpenseInvoiceFieldsInput,
  ExpenseCommentRecord,
  ExpenseDecisionInput,
  ExpenseDetailResponse,
  ExpenseInvoiceRecord,
  ExpenseRecord,
  ExpenseStatus,
  ExtractionJobRecord,
  FraudAlertsResponse,
  InvoicePrecheckResponse,
  NotificationRecord,
  ParseExpenseDraftResponse,
  PresignExpenseUploadInput,
  ProposeExpenseInput,
  ReopenExpenseInput,
  ReportsSummaryResponse,
  RequestReuploadInput,
  SidebarCountsResponse,
  UpdateExpenseInput,
  UpdateVendorInput,
  VendorPortalResponse,
  VendorRecord,
  WatchlistEntry,
} from '@verune/contracts';
import { apiUrl } from './config';
import { downloadArrayBuffer, downloadText, mutation, request } from './transport';

export interface PresignUploadResponse {
  mode: 'presigned_put' | 'multipart_fallback';
  storageKey: string;
  uploadUrl: string | null;
  method: 'PUT' | 'POST';
  expiresInSec: number;
}

export const openApiDocsUrl = `${apiUrl.replace(/\/api\/v1\/?$/, '')}/api/docs`;

export const expensesApi = {
  getDashboard: (signal?: AbortSignal) => request<DashboardSummary>('/expenses/dashboard', { signal }),
  getSidebarCounts: (signal?: AbortSignal) =>
    request<SidebarCountsResponse>('/expenses/sidebar-counts', { signal }),
  listFraudAlerts: (signal?: AbortSignal) =>
    request<FraudAlertsResponse>('/expenses/fraud-alerts', { signal }),
  getReportsSummary: (range?: { from?: string; to?: string }, signal?: AbortSignal) => {
    const params = new URLSearchParams();
    if (range?.from) params.set('from', range.from);
    if (range?.to) params.set('to', range.to);
    const qs = params.toString();
    return request<ReportsSummaryResponse>(
      qs ? `/expenses/reports/summary?${qs}` : '/expenses/reports/summary',
      { signal },
    );
  },
  reportsExportUrl: (
    format: 'xlsx' | 'vat_csv' | 'vendor_csv' | 'misa_csv',
    range?: { from?: string; to?: string },
  ) => {
    const params = new URLSearchParams({ format });
    if (range?.from) params.set('from', range.from);
    if (range?.to) params.set('to', range.to);
    return `${apiUrl}/expenses/reports/export?${params.toString()}`;
  },
  getVendorPortal: (signal?: AbortSignal) =>
    request<VendorPortalResponse>('/expenses/vendor/portal', { signal }),
  vendorStatementsExportUrl: () => `${apiUrl}/expenses/vendor/statements/export`,
  precheckInvoice: (expenseId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<InvoicePrecheckResponse>(
      `/expenses/${encodeURIComponent(expenseId)}/invoices/precheck`,
      { method: 'POST', body: form },
    );
  },
  parseExpenseDraft: (file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<ParseExpenseDraftResponse>('/expenses/parse-draft', {
      method: 'POST',
      body: form,
    });
  },

  listVendors: (signal?: AbortSignal) =>
    request<{ vendors: VendorRecord[] }>('/vendors', { signal }),
  createVendor: (input: CreateVendorInput) =>
    mutation<{ vendor: VendorRecord }>('/vendors', 'POST', input),
  updateVendor: (id: string, input: UpdateVendorInput) =>
    mutation<{ vendor: VendorRecord }>(`/vendors/${encodeURIComponent(id)}`, 'PATCH', input),

  listWatchlist: (signal?: AbortSignal) =>
    request<{ entries: WatchlistEntry[] }>('/watchlist', { signal }),
  createWatchlist: (input: CreateWatchlistInput) =>
    mutation<{ entry: WatchlistEntry }>('/watchlist', 'POST', input),
  deleteWatchlist: (id: string) =>
    mutation<{ ok: boolean }>(`/watchlist/${encodeURIComponent(id)}`, 'DELETE'),

  listAuditEvents: (
    limit = 100,
    offset = 0,
    signal?: AbortSignal,
    filter?: {
      q?: string;
      action?: string;
      targetType?: string;
      actorRole?: string;
      from?: string;
      to?: string;
    },
  ) => {
    const params = new URLSearchParams({
      limit: String(limit),
      offset: String(offset),
    });
    if (filter?.q?.trim()) params.set('q', filter.q.trim());
    if (filter?.action?.trim()) params.set('action', filter.action.trim());
    if (filter?.targetType?.trim()) params.set('targetType', filter.targetType.trim());
    if (filter?.actorRole?.trim()) params.set('actorRole', filter.actorRole.trim());
    if (filter?.from?.trim()) params.set('from', filter.from.trim());
    if (filter?.to?.trim()) params.set('to', filter.to.trim());
    return request<{ events: AuditEventRecord[]; total?: number; hasMore?: boolean }>(
      `/audit-events?${params.toString()}`,
      { signal },
    );
  },
  verifyAuditChain: () => mutation<ChainVerifyResult>('/audit-events/verify', 'POST'),
  auditExportUrl: (format: 'csv' | 'json') => `${apiUrl}/audit-events/export?format=${format}`,

  listExpenses: (status?: ExpenseStatus, signal?: AbortSignal) =>
    request<{ expenses: ExpenseRecord[] }>(
      status ? `/expenses?status=${encodeURIComponent(status)}` : '/expenses',
      { signal },
    ),
  getExpenseDetail: (id: string, signal?: AbortSignal) =>
    request<ExpenseDetailResponse>(`/expenses/${encodeURIComponent(id)}`, { signal }),
  createExpense: (input: CreateExpenseInput) =>
    mutation<{ expense: ExpenseRecord }>('/expenses', 'POST', input),
  updateExpense: (id: string, input: UpdateExpenseInput) =>
    mutation<{ expense: ExpenseRecord }>(`/expenses/${encodeURIComponent(id)}`, 'PATCH', input),

  presignUpload: (expenseId: string, input: PresignExpenseUploadInput) =>
    mutation<PresignUploadResponse>(`/expenses/${encodeURIComponent(expenseId)}/invoices/presign`, 'POST', input),
  confirmUpload: (expenseId: string, input: ConfirmExpenseUploadInput) =>
    mutation<{ invoice: ExpenseInvoiceRecord; job: ExtractionJobRecord }>(
      `/expenses/${encodeURIComponent(expenseId)}/invoices/confirm`,
      'POST',
      input,
    ),
  uploadMultipart: (expenseId: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ invoice: ExpenseInvoiceRecord; job: ExtractionJobRecord }>(
      `/expenses/${encodeURIComponent(expenseId)}/invoices/upload`,
      { method: 'POST', body: form },
    );
  },

  invoiceFileUrl: (expenseId: string, invoiceId: string) =>
    `${apiUrl}/expenses/${encodeURIComponent(expenseId)}/invoices/${encodeURIComponent(invoiceId)}/file`,
  fetchInvoiceText: (expenseId: string, invoiceId: string) =>
    downloadText(`/expenses/${encodeURIComponent(expenseId)}/invoices/${encodeURIComponent(invoiceId)}/file`),
  fetchInvoiceBuffer: (expenseId: string, invoiceId: string) =>
    downloadArrayBuffer(`/expenses/${encodeURIComponent(expenseId)}/invoices/${encodeURIComponent(invoiceId)}/file`),

  editFields: (expenseId: string, invoiceId: string, edits: EditExpenseInvoiceFieldsInput) =>
    mutation<{ expense: ExpenseRecord; invoice: ExpenseInvoiceRecord }>(
      `/expenses/${encodeURIComponent(expenseId)}/invoices/${encodeURIComponent(invoiceId)}/fields`,
      'PATCH',
      edits,
    ),
  retryJob: (expenseId: string, jobId: string) =>
    mutation<{ job: ExtractionJobRecord }>(
      `/expenses/${encodeURIComponent(expenseId)}/jobs/${encodeURIComponent(jobId)}/retry`,
      'POST',
    ),
  propose: (expenseId: string, input?: ProposeExpenseInput) =>
    mutation<{ expense: ExpenseRecord }>(`/expenses/${encodeURIComponent(expenseId)}/propose`, 'POST', input),
  batchPropose: (input: BatchExpenseActionInput) =>
    mutation<BatchExpenseActionResult>('/expenses/batch-propose', 'POST', input),
  batchApprove: (input: BatchExpenseActionInput) =>
    mutation<BatchExpenseActionResult>('/expenses/batch-approve', 'POST', input),
  requestReupload: (expenseId: string, input: RequestReuploadInput) =>
    mutation<{ expense: ExpenseRecord }>(`/expenses/${encodeURIComponent(expenseId)}/request-reupload`, 'POST', input),
  decide: (expenseId: string, input: ExpenseDecisionInput) =>
    mutation<{ expense: ExpenseRecord }>(`/expenses/${encodeURIComponent(expenseId)}/decision`, 'POST', input),
  reopen: (expenseId: string, input: ReopenExpenseInput) =>
    mutation<{ expense: ExpenseRecord }>(`/expenses/${encodeURIComponent(expenseId)}/reopen`, 'POST', input),
  cancel: (expenseId: string, input: CancelExpenseInput) =>
    mutation<{ expense: ExpenseRecord }>(`/expenses/${encodeURIComponent(expenseId)}/cancel`, 'POST', input),
  listComments: (expenseId: string) =>
    request<{ comments: ExpenseCommentRecord[] }>(`/expenses/${encodeURIComponent(expenseId)}/comments`),
  addComment: (expenseId: string, input: CreateExpenseCommentInput) =>
    mutation<{ comment: ExpenseCommentRecord }>(`/expenses/${encodeURIComponent(expenseId)}/comments`, 'POST', input),

  listNotifications: (limit = 30, signal?: AbortSignal) =>
    request<{ notifications: NotificationRecord[]; unreadCount: number }>(
      `/notifications?limit=${limit}`,
      { signal },
    ),
  markNotificationRead: (id: string) =>
    mutation<{ ok: boolean }>(`/notifications/${encodeURIComponent(id)}/read`, 'PATCH'),
  markAllNotificationsRead: () =>
    mutation<{ ok: boolean; count: number }>('/notifications/read-all', 'POST'),
  notificationsStreamUrl: () => `${apiUrl}/notifications/stream`,

  getDemoConfig: (signal?: AbortSignal) =>
    request<{ demoMode: boolean; accounts: DemoAccountDescriptor[] }>('/demo/config', { signal }),
  createDemoSandbox: () => request<DemoSandboxResponse>('/demo/sandbox', { method: 'POST' }),
  listDemoSamples: (signal?: AbortSignal) =>
    request<{ samples: DemoSampleDescriptor[] }>('/demo/samples', { signal }),
  downloadDemoSampleUrl: (sampleId: string) => `${apiUrl}/demo/samples/${encodeURIComponent(sampleId)}/download`,
  downloadDemoSamplesZip: async (sampleIds: string[]): Promise<{ blob: Blob; filename: string }> => {
    const response = await fetch(`${apiUrl}/demo/samples/download-zip`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sampleIds }),
    });
    if (!response.ok) {
      throw new Error(`Không thể nén gói tài liệu mẫu (HTTP ${response.status}).`);
    }
    const disp = response.headers.get('content-disposition') ?? '';
    const match = /filename="([^"]+)"/i.exec(disp);
    const filename = match?.[1] ?? `verune-sample-invoices-${sampleIds.length}-files.zip`;
    const blob = await response.blob();
    return { blob, filename };
  },
  evaluateDemoSample: (sampleId: string, options?: { forceVlm?: boolean }) =>
    request<DemoEvaluateResponse>(
      options?.forceVlm
        ? `/demo/samples/${encodeURIComponent(sampleId)}/evaluate?forceVlm=true`
        : `/demo/samples/${encodeURIComponent(sampleId)}/evaluate`,
      { method: 'POST' },
    ),
  evaluateDemoUpload: (file: File, options?: { forceVlm?: boolean }) => {
    const form = new FormData();
    form.append('file', file);
    if (options?.forceVlm) form.append('forceVlm', 'true');
    return request<DemoEvaluateResponse>(
      options?.forceVlm ? '/demo/evaluate-upload?forceVlm=true' : '/demo/evaluate-upload',
      {
        method: 'POST',
        body: form,
      },
    );
  },
  rescanInvoice: (expenseId: string, invoiceId: string, options?: { forceVlm?: boolean }) =>
    mutation<
      ExpenseDetailResponse & {
        rescannedInvoice: ExpenseInvoiceRecord;
        warnings?: string[];
        sellerName?: string | null;
        buyerName?: string | null;
      }
    >(
      `/expenses/${encodeURIComponent(expenseId)}/invoices/${encodeURIComponent(invoiceId)}/rescan`,
      'POST',
      { forceVlm: options?.forceVlm ?? true },
    ),

  getAdminAgentMonitor: (signal?: AbortSignal) =>
    request<AgentMonitorMetrics>('/admin/agent/monitor', { signal }),
  runAdminAgentBenchmark: () =>
    mutation<AgentBenchmarkReport>('/admin/agent/benchmark', 'POST'),
};

const INVOICE_EXT_MIME_MAP: Record<string, string> = {
  '.xml': 'application/xml',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
};

export function inferInvoiceMimeType(file: { name: string; type?: string }): string {
  const raw = (file.type ?? '').split(';', 1)[0].trim().toLowerCase();
  if (raw && raw !== 'application/octet-stream') return raw === 'image/jpg' ? 'image/jpeg' : raw;
  const lower = file.name.trim().toLowerCase();
  const dot = lower.lastIndexOf('.');
  if (dot >= 0) {
    const ext = lower.slice(dot);
    if (ext in INVOICE_EXT_MIME_MAP) return INVOICE_EXT_MIME_MAP[ext];
  }
  return raw || 'application/octet-stream';
}

export async function computeFileSha256Hex(file: File): Promise<string> {
  if (typeof globalThis.crypto?.subtle?.digest !== 'function') return '';
  try {
    const buffer = await file.arrayBuffer();
    const digest = await globalThis.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export async function uploadExpenseInvoiceSmart(expenseId: string, file: File) {
  // Always stream through the authenticated multipart API endpoint so browser uploads
  // never hit third-party S3 CORS restrictions; the API handles S3 persistence, magic-byte
  // validation, and server-side SHA-256 hashing cleanly.
  return expensesApi.uploadMultipart(expenseId, file);
}
