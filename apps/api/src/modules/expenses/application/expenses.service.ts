import { createHash } from 'node:crypto';
import type {
  ApprovalPolicy,
  BatchExpenseActionInput,
  BatchExpenseActionResult,
  CancelExpenseInput,
  ChainVerifyResult,
  CreateExpenseCommentInput,
  CreateExpenseInput,
  CreateVendorInput,
  CreateWatchlistInput,
  DashboardSummary,
  EditExpenseInvoiceFieldsInput,
  ExpenseDecisionInput,
  FraudAlertsResponse,
  InvoiceExtractedFields,
  InvoiceOverrideRecord,
  InvoicePrecheckResponse,
  NotificationType,
  ParseExpenseDraftResponse,
  ProposeExpenseInput,
  ReopenExpenseInput,
  ReportsSummaryResponse,
  RequestReuploadInput,
  SidebarCountsResponse,
  UpdateExpenseInput,
  UpdateVendorInput,
  VendorPortalResponse,
} from '@verune/contracts';
import { BusinessError } from '../../../shared/kernel/business-error';
import type { IdentityAuditEvent, PasswordResetRequestedEvent } from '../../identity/public-api';
import {
  inferAllowedExpenseMimeType,
  inferExpenseDocType,
  mergeExtractedFields,
  toAuditEventRecord,
  toExpenseCommentRecord,
  toExpenseRecord,
  toInvoiceRecord,
  toJobRecord,
  toNotificationRecord,
  toVendorRecord,
  toWatchlistRecord,
  validateMagicBytes,
  type ExpenseEntity,
  type ExpenseInvoiceEntity,
} from '../domain/expenses';
import { verifyAuditEventChain } from '../domain/hash-chain';
import {
  buildAgentMonitorReport,
  isUniqueError,
  runInvoicePrecheck,
  runParseExpenseDraft,
} from './expense-reconciliation.helper';
import {
  buildDashboardSummary,
  buildFraudAlerts,
  buildReportsSummary,
  buildReportsXlsx,
  buildSidebarCounts,
  buildVendorPortal,
  escapeCsvCell,
  formatAuditCsv,
  formatReportsCsv,
  formatVendorStatementsCsv,
} from './expense-reports.helper';
import type {
  DocumentStoragePort,
  ExpenseAgentPort,
  ExpensesPrincipal,
  ExpensesRepository,
  ExtractionQueuePort,
  MailerPort,
  NotificationEventsPort,
} from './expenses.ports';

export { escapeCsvCell };

export class ExpensesService {
  private readonly retryBaseMs: number;
  private readonly actionHits = new Map<string, number[]>();

  constructor(
    private readonly repo: ExpensesRepository,
    private readonly storage: DocumentStoragePort,
    private readonly agent: ExpenseAgentPort,
    private readonly queue: ExtractionQueuePort,
    private readonly mailer: MailerPort,
    private readonly events: NotificationEventsPort,
    options?: { retryBaseMs?: number },
  ) {
    this.retryBaseMs = options?.retryBaseMs ?? 250;
  }

  private enforceRateLimit(bucket: string, key: string, maxRequests: number, windowMs = 60_000): void {
    const now = Date.now();
    const cutoff = now - windowMs;
    const mapKey = `${bucket}:${key}`;
    const existing = (this.actionHits.get(mapKey) ?? []).filter(ts => ts > cutoff);
    if (existing.length >= maxRequests) {
      throw new BusinessError('RATE_LIMITED');
    }
    existing.push(now);
    this.actionHits.set(mapKey, existing);
    if (this.actionHits.size > 2000) {
      for (const [k, hits] of this.actionHits.entries()) {
        const recent = hits.filter(ts => ts > cutoff);
        if (recent.length === 0) this.actionHits.delete(k);
        else this.actionHits.set(k, recent);
      }
    }
  }

  private ensureCanAccessExpense(actor: ExpensesPrincipal, expense: ExpenseEntity) {
    if (expense.organizationId !== actor.organizationId) throw new BusinessError('NOT_FOUND');
    if (actor.role === 'vendor' && (!actor.vendorId || expense.vendorId !== actor.vendorId)) {
      throw new BusinessError('FORBIDDEN');
    }
  }

  private async recordAudit(
    actor: { id: string | null; role: string; organizationId: string },
    action: string,
    targetType: string,
    targetId: string,
    payload: Record<string, unknown>,
  ) {
    await this.repo.appendAuditEvent({
      organizationId: actor.organizationId,
      actorId: actor.id,
      actorRole: actor.role,
      action,
      targetType,
      targetId,
      payload,
    });
  }

  async recordExternalAudit(event: IdentityAuditEvent): Promise<void> {
    try {
      await this.repo.appendAuditEvent(event);
    } catch {
      // Never block secondary identity event observers on transient audit append errors.
    }
  }

  private async getApprovalPolicy(organizationId: string): Promise<ApprovalPolicy> {
    if (this.repo.getOrganizationApprovalPolicy) {
      return this.repo.getOrganizationApprovalPolicy(organizationId);
    }
    return {
      tolerancePct: 2,
      toleranceVnd: 50000,
      accountantSelfApproveMaxVnd: 0,
      enforceSeparationOfDuties: false,
    };
  }

  private async notifyUser(input: {
    organizationId: string;
    recipientUserId: string;
    recipientEmail: string;
    type: NotificationType;
    title: string;
    body: string;
    linkPath: string;
    metadata?: Record<string, unknown>;
  }) {
    const notification = await this.repo.createNotification({
      organizationId: input.organizationId,
      recipientUserId: input.recipientUserId,
      type: input.type,
      title: input.title,
      body: input.body,
      linkPath: input.linkPath,
      metadata: input.metadata,
      emailStatus: 'pending',
    });
    this.events.publish(input.recipientUserId, notification);

    void this.mailer
      .send({ to: input.recipientEmail, subject: `[Verune] ${input.title}`, text: input.body })
      .then(result => this.repo.updateNotificationEmailStatus(notification.id, result.status, result.error ?? null))
      .catch(() => this.repo.updateNotificationEmailStatus(notification.id, 'failed', 'Email dispatch error'));
  }

  async notifyAdminsPasswordResetRequested(event: PasswordResetRequestedEvent): Promise<void> {
    try {
      const staff = await this.repo.listStaffRecipients(event.organizationId);
      const admins = staff.filter(member => member.role === 'admin');
      const roleLabel =
        event.role === 'admin' ? 'Quản trị viên' : event.role === 'accountant' ? 'Kế toán' : 'Nhà cung cấp';

      for (const admin of admins) {
        const notification = await this.repo.createNotification({
          organizationId: event.organizationId,
          recipientUserId: admin.id,
          type: 'PASSWORD_RESET_REQUESTED',
          title: `Yêu cầu đặt lại mật khẩu: ${event.fullName}`,
          body: `${event.fullName} (${event.email} · ${roleLabel}) vừa yêu cầu mã xác nhận 6 số. Nếu chưa cấu hình email hoặc người dùng cần hỗ trợ gấp, Quản trị viên có thể cấp mật khẩu mới ngay tại trang Nhân sự.`,
          linkPath: '#users',
          metadata: {
            priority: 'important',
            important: true,
            badgeLabel: 'Quan trọng · Bảo mật',
            actionLabel: 'Mở Nhân sự',
            targetUserId: event.userId,
            targetEmail: event.email,
            targetRole: event.role,
          },
          emailStatus: admin.id === event.userId ? 'skipped' : 'pending',
        });
        this.events.publish(admin.id, notification);

        if (admin.id !== event.userId) {
          void this.mailer
            .send({
              to: admin.email,
              subject: `[Verune] ${notification.title}`,
              text: notification.body,
            })
            .then(result => this.repo.updateNotificationEmailStatus(notification.id, result.status, result.error ?? null))
            .catch(() => this.repo.updateNotificationEmailStatus(notification.id, 'failed', 'Email dispatch error'));
        }
      }
    } catch {
      // Never block public forgot-password response on secondary admin notification failure.
    }
  }

  // ---- Dashboard ----

  async getDashboardSummary(actor: ExpensesPrincipal): Promise<DashboardSummary> {
    return buildDashboardSummary(this.repo, actor);
  }

  async getSidebarCounts(actor: ExpensesPrincipal): Promise<SidebarCountsResponse> {
    return buildSidebarCounts(this.repo, actor);
  }

  async listFraudAlerts(actor: ExpensesPrincipal): Promise<FraudAlertsResponse> {
    return buildFraudAlerts(this.repo, actor);
  }

  async getReportsSummary(
    actor: ExpensesPrincipal,
    range?: { from?: string; to?: string },
  ): Promise<ReportsSummaryResponse> {
    return buildReportsSummary(this.repo, actor, range);
  }

  async exportReportsXlsx(
    actor: ExpensesPrincipal,
    range?: { from?: string; to?: string },
  ): Promise<Buffer> {
    return buildReportsXlsx(this.repo, actor, range);
  }

  async exportReportsCsv(
    actor: ExpensesPrincipal,
    format: 'vat_csv' | 'vendor_csv' | 'misa_csv',
    range?: { from?: string; to?: string },
  ): Promise<string> {
    const summary = await this.getReportsSummary(actor, range);
    return formatReportsCsv(summary, format);
  }

  async getVendorPortal(actor: ExpensesPrincipal): Promise<VendorPortalResponse> {
    return buildVendorPortal(this.repo, actor);
  }

  async exportVendorStatementsCsv(actor: ExpensesPrincipal): Promise<string> {
    const portal = await this.getVendorPortal(actor);
    return formatVendorStatementsCsv(portal);
  }

  async precheckInvoice(
    actor: ExpensesPrincipal,
    expenseId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer; sha256: string },
  ): Promise<InvoicePrecheckResponse> {
    this.enforceRateLimit('precheck', `${actor.organizationId}:${actor.id}`, 20, 60_000);
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    const policy = await this.getApprovalPolicy(actor.organizationId);
    return runInvoicePrecheck({ repo: this.repo, agent: this.agent, actor, expense, file, policy });
  }

  async parseExpenseDraft(
    actor: ExpensesPrincipal,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ): Promise<ParseExpenseDraftResponse> {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    this.enforceRateLimit('parse-draft', `${actor.organizationId}:${actor.id}`, 20, 60_000);
    return runParseExpenseDraft({ repo: this.repo, agent: this.agent, actor, file });
  }

  // ---- Vendors & Watchlist ----

  async listVendors(actor: ExpensesPrincipal) {
    if (actor.role === 'vendor') {
      if (!actor.vendorId) return [];
      const v = await this.repo.getVendor(actor.organizationId, actor.vendorId);
      return v ? [toVendorRecord(v)] : [];
    }
    const rows = await this.repo.listVendors(actor.organizationId);
    return rows.map(toVendorRecord);
  }

  async createVendor(actor: ExpensesPrincipal, input: CreateVendorInput) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const code =
      input.code?.trim() ||
      (this.repo.nextSequenceCode
        ? await this.repo.nextSequenceCode(actor.organizationId, 'vendor', 'NCC-', 4)
        : `NCC-${Math.floor(1000 + Math.random() * 9000)}`);
    try {
      const created = await this.repo.createVendor({
        organizationId: actor.organizationId,
        code,
        name: input.name.trim(),
        taxCode: input.taxCode.trim(),
        email: input.email.trim().toLowerCase(),
      });
      await this.recordAudit(actor, 'vendor.created', 'vendor', created.id, {
        code: created.code,
        taxCode: created.taxCode,
      });
      return toVendorRecord(created);
    } catch (err) {
      if (isUniqueError(err)) {
        throw new BusinessError('STATE_CONFLICT', {
          message: 'Mã số thuế hoặc mã nhà cung cấp này đã tồn tại trong doanh nghiệp.',
        });
      }
      throw err;
    }
  }

  async updateVendor(actor: ExpensesPrincipal, vendorId: string, input: UpdateVendorInput) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    try {
      const updated = await this.repo.updateVendor(actor.organizationId, vendorId, {
        ...(input.name !== undefined ? { name: input.name.trim() } : {}),
        ...(input.taxCode !== undefined ? { taxCode: input.taxCode.trim() } : {}),
        ...(input.email !== undefined ? { email: input.email.trim().toLowerCase() } : {}),
        ...(input.status !== undefined ? { status: input.status } : {}),
      });
      if (!updated) throw new BusinessError('NOT_FOUND');
      await this.recordAudit(actor, 'vendor.updated', 'vendor', updated.id, {
        status: updated.status,
        taxCode: updated.taxCode,
      });
      return toVendorRecord(updated);
    } catch (err) {
      if (isUniqueError(err)) {
        throw new BusinessError('STATE_CONFLICT', {
          message: 'Mã số thuế hoặc mã nhà cung cấp này đã tồn tại trong doanh nghiệp.',
        });
      }
      throw err;
    }
  }

  async listWatchlist(actor: ExpensesPrincipal) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const rows = await this.repo.listWatchlist(actor.organizationId);
    return rows.map(toWatchlistRecord);
  }

  async createWatchlistEntry(actor: ExpensesPrincipal, input: CreateWatchlistInput) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    try {
      const created = await this.repo.createWatchlistEntry({
        organizationId: actor.organizationId,
        taxCode: input.taxCode.trim(),
        companyName: input.companyName.trim(),
        riskLevel: input.riskLevel,
        reason: input.reason.trim(),
        createdBy: actor.id,
      });
      await this.recordAudit(actor, 'watchlist.added', 'watchlist', created.id, {
        taxCode: created.taxCode,
        riskLevel: created.riskLevel,
      });
      return toWatchlistRecord(created);
    } catch (err) {
      if (isUniqueError(err)) {
        throw new BusinessError('STATE_CONFLICT', {
          message: 'Mã số thuế này đã có trong danh sách cảnh báo (Watchlist).',
        });
      }
      throw err;
    }
  }

  async deleteWatchlistEntry(actor: ExpensesPrincipal, entryId: string) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const ok = await this.repo.deleteWatchlistEntry(actor.organizationId, entryId);
    if (!ok) throw new BusinessError('NOT_FOUND');
    await this.recordAudit(actor, 'watchlist.removed', 'watchlist', entryId, {});
    return { ok: true };
  }

  // ---- Audit Hash Chain ----

  async listAuditEvents(actor: ExpensesPrincipal, limit = 100, offset = 0) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const safeLimit = Math.max(1, Math.min(500, limit));
    const safeOffset = Math.max(0, offset);
    const rows = await this.repo.listAuditEvents(actor.organizationId, safeLimit, safeOffset);
    return rows.map(toAuditEventRecord);
  }

  async listAuditEventsPage(
    actor: ExpensesPrincipal,
    limit = 100,
    offset = 0,
    filter?: { q?: string; action?: string; targetType?: string; actorRole?: string; from?: string; to?: string },
  ) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const safeLimit = Math.max(1, Math.min(500, limit));
    const safeOffset = Math.max(0, offset);
    const hasFilter = Boolean(
      filter &&
        (filter.q || filter.action || filter.targetType || filter.actorRole || filter.from || filter.to),
    );
    const normalizedFilter = hasFilter ? filter : undefined;
    const [rows, countResult] = await Promise.all([
      this.repo.listAuditEvents(actor.organizationId, safeLimit, safeOffset, normalizedFilter),
      this.repo.countAuditEvents
        ? this.repo.countAuditEvents(actor.organizationId, normalizedFilter)
        : Promise.resolve<number | null>(null),
    ]);
    const events = rows.map(toAuditEventRecord);
    const total = countResult !== null ? countResult : safeOffset + events.length;
    return {
      events,
      total,
      hasMore: countResult !== null ? safeOffset + events.length < countResult : events.length === safeLimit,
    };
  }

  async verifyAuditChain(actor: ExpensesPrincipal): Promise<ChainVerifyResult> {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const all = await this.repo.listAllAuditEventsAsc(actor.organizationId);
    return verifyAuditEventChain(all);
  }

  async exportAuditCsv(actor: ExpensesPrincipal): Promise<string> {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const all = await this.repo.listAllAuditEventsAsc(actor.organizationId);
    return formatAuditCsv(all);
  }

  // ---- Expenses & Invoice Extraction ----

  async listExpenses(actor: ExpensesPrincipal, statusFilter?: ExpenseEntity['status']) {
    const filter =
      actor.role === 'vendor'
        ? { vendorId: actor.vendorId ?? '00000000-0000-0000-0000-000000000000', status: statusFilter }
        : { status: statusFilter };
    const rows = await this.repo.listExpenses(actor.organizationId, filter);
    return rows.map(toExpenseRecord);
  }

  async getExpenseDetail(actor: ExpensesPrincipal, expenseId: string) {
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    const [invoices, jobs, comments] = await Promise.all([
      this.repo.listInvoices(actor.organizationId, expenseId),
      this.repo.listJobs(actor.organizationId, expenseId),
      this.repo.listComments ? this.repo.listComments(actor.organizationId, expenseId) : Promise.resolve([]),
    ]);
    const activeInvoice =
      invoices.find(i => i.id === expense.activeInvoiceId) ?? invoices.find(i => i.isActive) ?? null;
    return {
      expense: toExpenseRecord(expense),
      activeInvoice: activeInvoice ? toInvoiceRecord(activeInvoice) : null,
      invoices: invoices.map(toInvoiceRecord),
      jobs: jobs.map(toJobRecord),
      comments: comments.map(toExpenseCommentRecord),
    };
  }

  async createExpense(actor: ExpensesPrincipal, input: CreateExpenseInput) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const vendor = await this.repo.getVendor(actor.organizationId, input.vendorId);
    if (!vendor) throw new BusinessError('NOT_FOUND');
    if (vendor.status !== 'active') {
      throw new BusinessError('STATE_CONFLICT', {
        message: 'Nhà cung cấp đang tạm ngưng hoạt động, không thể giao khoản chi mới.',
      });
    }
    const expectedTotalVnd = input.expectedTotalVnd ?? input.expectedSubtotalVnd + input.expectedVatVnd;
    const explicitCode = input.code?.trim();
    const year = new Date().getUTCFullYear();
    let expense: ExpenseEntity | undefined;
    const maxAttempts = explicitCode ? 1 : 3;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      const code =
        explicitCode ||
        (this.repo.nextSequenceCode
          ? await this.repo.nextSequenceCode(actor.organizationId, `expense:${year}`, `EXP-${year}-`, 4)
          : `EXP-${year}-${Math.floor(1000 + Math.random() * 9000)}`);
      try {
        expense = await this.repo.createExpense({
          organizationId: actor.organizationId,
          vendorId: input.vendorId,
          code,
          title: input.title,
          description: input.description ?? '',
          currency: input.currency ?? 'VND',
          expectedSubtotalVnd: input.expectedSubtotalVnd,
          expectedVatVnd: input.expectedVatVnd,
          expectedTotalVnd,
          vatRatePct: input.vatRatePct ?? null,
          dueDate: input.dueDate ?? null,
          createdBy: actor.id,
        });
        break;
      } catch (err) {
        if (!isUniqueError(err)) throw err;
        if (explicitCode || attempt === maxAttempts) {
          throw new BusinessError('STATE_CONFLICT');
        }
      }
    }
    if (!expense) throw new BusinessError('STATE_CONFLICT');

    await this.recordAudit(actor, 'expense.created', 'expense', expense.id, {
      code: expense.code,
      vendorId: expense.vendorId,
      expectedTotalVnd: expense.expectedTotalVnd,
    });

    const vendorUsers = await this.repo.listRecipientsByVendor(actor.organizationId, vendor.id);
    for (const user of vendorUsers) {
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: user.id,
        recipientEmail: user.email,
        type: 'EXPENSE_ASSIGNED',
        title: `Khoản chi phí mới: ${expense.code}`,
        body: `Bạn được giao khoản chi phí "${expense.title}" (dự kiến ${expense.expectedTotalVnd.toLocaleString('vi-VN')} ${expense.currency}). Vui lòng tải hóa đơn lên hệ thống.`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, code: expense.code, priority: 'important', important: true },
      });
    }

    return toExpenseRecord(expense);
  }

  async updateExpense(actor: ExpensesPrincipal, expenseId: string, input: UpdateExpenseInput) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    if (expense.status === 'approved' || expense.status === 'cancelled') {
      throw new BusinessError('STATE_CONFLICT');
    }

    const subtotal = input.expectedSubtotalVnd ?? expense.expectedSubtotalVnd;
    const vat = input.expectedVatVnd ?? expense.expectedVatVnd;
    const total =
      input.expectedTotalVnd ??
      (input.expectedSubtotalVnd !== undefined || input.expectedVatVnd !== undefined
        ? subtotal + vat
        : expense.expectedTotalVnd);

    const amountsChanged =
      subtotal !== expense.expectedSubtotalVnd ||
      vat !== expense.expectedVatVnd ||
      total !== expense.expectedTotalVnd;

    let updated = await this.repo.updateExpense(actor.organizationId, expenseId, {
      ...(input.title !== undefined ? { title: input.title } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
      ...(input.vatRatePct !== undefined ? { vatRatePct: input.vatRatePct } : {}),
      expectedSubtotalVnd: subtotal,
      expectedVatVnd: vat,
      expectedTotalVnd: total,
    });
    if (!updated) throw new BusinessError('NOT_FOUND');

    // Re-evaluate active invoice whenever expected amounts change so match status never goes stale.
    if (amountsChanged && updated.activeInvoiceId) {
      const activeInvoice = await this.repo.getInvoice(
        actor.organizationId,
        expense.id,
        updated.activeInvoiceId,
      );
      if (activeInvoice && (activeInvoice.extractedFields || activeInvoice.editedFields)) {
        const effective = mergeExtractedFields(activeInvoice.extractedFields, activeInvoice.editedFields);
        const [buyerTaxCode, watchlist, existing, policy] = await Promise.all([
          this.repo.getOrganizationTaxCode(actor.organizationId),
          this.repo.listWatchlistTaxCodes(actor.organizationId),
          this.repo.listExistingHashesAndKeys(actor.organizationId, { excludeExpenseId: expense.id }),
          this.getApprovalPolicy(actor.organizationId),
        ]);
        const match = await this.agent.match({
          expected: {
            code: updated.code,
            expectedSubtotalVnd: updated.expectedSubtotalVnd,
            expectedVatVnd: updated.expectedVatVnd,
            expectedTotalVnd: updated.expectedTotalVnd,
            vendorTaxCode: updated.vendorTaxCode ?? '',
            buyerTaxCode,
            currency: updated.currency,
          },
          extracted: effective,
          tolerancePct: policy.tolerancePct,
          toleranceVnd: policy.toleranceVnd,
          runFraudShield: true,
          sha256: activeInvoice.sha256,
          existingDocHashes: existing.hashes,
          existingInvoiceKeys: existing.invoiceKeys,
          hasDigitalSignature: activeInvoice.hasDigitalSignature ?? null,
          watchlistTaxCodes: watchlist,
        });
        await this.repo.updateInvoice(actor.organizationId, activeInvoice.id, {
          matchStatus: match.matchStatus,
          mismatchReasons: match.mismatchReasons,
          fraudFindings: match.fraudFindings,
        });
        if (updated.status !== 'processing') {
          updated =
            (await this.repo.updateExpense(actor.organizationId, expense.id, {
              status: match.matchStatus === 'matched' ? 'matched' : 'mismatch',
            })) ?? updated;
        }
      }
    }

    await this.recordAudit(actor, 'expense.updated', 'expense', expense.id, {
      expectedTotalVnd: updated.expectedTotalVnd,
      amountsChanged,
    });
    return toExpenseRecord(updated);
  }

  private ensureCanUploadInvoice(expense: ExpenseEntity): void {
    if (
      expense.status === 'approved' ||
      expense.status === 'proposed' ||
      expense.status === 'cancelled'
    ) {
      throw new BusinessError('STATE_CONFLICT', {
        message: 'Hồ sơ đang chờ phê duyệt, đã phê duyệt hoặc đã hủy — không thể tải thêm phiên bản hóa đơn.',
      });
    }
  }

  async presignUpload(
    actor: ExpensesPrincipal,
    expenseId: string,
    input: { filename: string; mimeType: string; byteSize: number },
  ) {
    this.enforceRateLimit('upload', `${actor.organizationId}:${actor.id}`, 30, 60_000);
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    this.ensureCanUploadInvoice(expense);
    const mimeType = inferAllowedExpenseMimeType(input.filename, input.mimeType);
    if (!mimeType) {
      throw new BusinessError('VALIDATION_FAILED');
    }
    const cleanName = input.filename.replace(/[^A-Za-z0-9._-]/g, '_') || 'invoice.bin';
    const storageKey = `${actor.organizationId}/expense-${expenseId}/${Date.now()}-${cleanName}`;
    const presigned = this.storage.presignPutObject({ storageKey, mimeType, expiresSec: 600 });
    if (!presigned) {
      return {
        mode: 'multipart_fallback' as const,
        storageKey,
        uploadUrl: null,
        method: 'POST' as const,
        expiresInSec: 0,
      };
    }
    return {
      mode: 'presigned_put' as const,
      storageKey,
      uploadUrl: presigned.uploadUrl,
      method: 'PUT' as const,
      expiresInSec: presigned.expiresInSec,
    };
  }

  async confirmPresignedUpload(
    actor: ExpensesPrincipal,
    expenseId: string,
    input: { storageKey: string; filename: string; mimeType: string; byteSize: number; sha256?: string },
  ) {
    this.enforceRateLimit('upload', `${actor.organizationId}:${actor.id}`, 30, 60_000);
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    this.ensureCanUploadInvoice(expense);
    if (!input.storageKey.startsWith(`${actor.organizationId}/expense-${expenseId}/`)) {
      throw new BusinessError('FORBIDDEN');
    }
    const mimeType = inferAllowedExpenseMimeType(input.filename, input.mimeType);
    if (!mimeType) {
      throw new BusinessError('VALIDATION_FAILED');
    }
    const normalizedSha256 = (input.sha256 ?? '').trim().toLowerCase();
    if (normalizedSha256 && !/^[a-f0-9]{64}$/.test(normalizedSha256)) {
      throw new BusinessError('VALIDATION_FAILED');
    }

    // Verify the uploaded object exists, fits within size cap, matches magic bytes, and compute server-side SHA-256
    if (this.storage.headObject) {
      const head = await this.storage.headObject(input.storageKey, 's3');
      if (!head.exists || head.byteSize <= 0 || head.byteSize > 25 * 1024 * 1024) {
        throw new BusinessError('VALIDATION_FAILED', {
          message: 'Không tìm thấy tệp trên lưu trữ hoặc kích thước tệp không hợp lệ.',
        });
      }
    }
    let realByteSize = input.byteSize;
    let realSha256 = normalizedSha256;
    try {
      const storedBytes = await this.storage.getObject(input.storageKey, 's3');
      if (storedBytes.byteLength <= 0 || storedBytes.byteLength > 25 * 1024 * 1024) {
        throw new BusinessError('VALIDATION_FAILED');
      }
      if (!validateMagicBytes(mimeType, storedBytes)) {
        throw new BusinessError('VALIDATION_FAILED', {
          message: 'Nội dung tệp không khớp định dạng XML/PDF/JPG/PNG hợp lệ.',
        });
      }
      realByteSize = storedBytes.byteLength;
      realSha256 = createHash('sha256').update(storedBytes).digest('hex');
    } catch (err) {
      if (err instanceof BusinessError) throw err;
      throw new BusinessError('NOT_FOUND');
    }

    const invoice = await this.repo.createInvoiceVersion({
      organizationId: actor.organizationId,
      expenseId,
      filename: input.filename,
      mimeType,
      byteSize: realByteSize,
      sha256: realSha256,
      storageKey: input.storageKey,
      storageBackend: 's3',
      submittedBy: actor.id,
    });

    const job = await this.enqueueExtraction(actor, expense, invoice);
    return {
      invoice: toInvoiceRecord(invoice),
      job: toJobRecord(job),
    };
  }

  async uploadMultipartInvoice(
    actor: ExpensesPrincipal,
    expenseId: string,
    file: { originalname: string; mimetype: string; size: number; buffer: Buffer },
  ) {
    this.enforceRateLimit('upload', `${actor.organizationId}:${actor.id}`, 30, 60_000);
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    this.ensureCanUploadInvoice(expense);
    const mimeType = inferAllowedExpenseMimeType(file.originalname, file.mimetype);
    if (!mimeType) {
      throw new BusinessError('VALIDATION_FAILED');
    }
    if (!validateMagicBytes(mimeType, file.buffer)) {
      throw new BusinessError('VALIDATION_FAILED', {
        message: 'Nội dung tệp không khớp định dạng XML/PDF/JPG/PNG hợp lệ.',
      });
    }

    const stored = await this.storage.putObject({
      organizationId: actor.organizationId,
      scope: `expense-${expenseId}`,
      filename: file.originalname,
      mimeType,
      content: file.buffer,
    });

    const invoice = await this.repo.createInvoiceVersion({
      organizationId: actor.organizationId,
      expenseId,
      filename: file.originalname,
      mimeType,
      byteSize: stored.byteSize,
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      storageBackend: stored.storageBackend,
      submittedBy: actor.id,
    });

    const job = await this.enqueueExtraction(actor, expense, invoice);
    return {
      invoice: toInvoiceRecord(invoice),
      job: toJobRecord(job),
    };
  }

  private async enqueueExtraction(
    actor: ExpensesPrincipal,
    expense: ExpenseEntity,
    invoice: ExpenseInvoiceEntity,
  ) {
    await this.repo.updateExpense(actor.organizationId, expense.id, {
      activeInvoiceId: invoice.id,
      status: 'processing',
    });
    const job = await this.repo.createJob({
      organizationId: actor.organizationId,
      expenseId: expense.id,
      invoiceId: invoice.id,
      maxAttempts: 3,
    });
    const queueJobId = await this.queue.enqueue({
      organizationId: actor.organizationId,
      expenseId: expense.id,
      invoiceId: invoice.id,
      jobId: job.id,
    });
    const updated = (await this.repo.updateJob(actor.organizationId, job.id, { queueJobId })) ?? job;
    await this.recordAudit(actor, 'expense.invoice_uploaded', 'expense', expense.id, {
      invoiceId: invoice.id,
      version: invoice.version,
      filename: invoice.filename,
    });

    // Immediate real-time important push notification to the opposite party
    if (actor.role === 'vendor') {
      const staff = await this.repo.listStaffRecipients(actor.organizationId);
      for (const member of staff) {
        if (member.id === actor.id) continue;
        await this.notifyUser({
          organizationId: actor.organizationId,
          recipientUserId: member.id,
          recipientEmail: member.email,
          type: 'INVOICE_UPLOADED',
          title: `Nhà cung cấp vừa nộp hóa đơn: ${expense.code} (v${invoice.version})`,
          body: `${actor.fullName} vừa tải lên tệp "${invoice.filename}" cho khoản chi "${expense.title}". Hệ thống đang trích xuất OCR & quét Fraud Shield.`,
          linkPath: `#expenses/${expense.id}`,
          metadata: {
            expenseId: expense.id,
            invoiceId: invoice.id,
            version: invoice.version,
            filename: invoice.filename,
            uploadedByRole: actor.role,
            priority: 'important',
            important: true,
          },
        });
      }
    } else {
      const vendorUsers = await this.repo.listRecipientsByVendor(actor.organizationId, expense.vendorId);
      const roleLabel = actor.role === 'admin' ? 'Quản trị viên' : 'Kế toán';
      for (const user of vendorUsers) {
        if (user.id === actor.id) continue;
        await this.notifyUser({
          organizationId: actor.organizationId,
          recipientUserId: user.id,
          recipientEmail: user.email,
          type: 'INVOICE_UPLOADED',
          title: `Doanh nghiệp vừa tải hóa đơn/tài liệu: ${expense.code} (v${invoice.version})`,
          body: `${roleLabel} (${actor.fullName}) vừa cập nhật tệp "${invoice.filename}" cho khoản chi "${expense.title}".`,
          linkPath: `#expenses/${expense.id}`,
          metadata: {
            expenseId: expense.id,
            invoiceId: invoice.id,
            version: invoice.version,
            filename: invoice.filename,
            uploadedByRole: actor.role,
            priority: 'important',
            important: true,
          },
        });
      }
    }

    return updated;
  }

  async processExtractionJob(payload: {
    organizationId: string;
    expenseId: string;
    invoiceId: string;
    jobId: string;
  }): Promise<void> {
    const { organizationId, expenseId, invoiceId, jobId } = payload;
    const expense = await this.repo.getExpense(organizationId, expenseId);
    const invoice = await this.repo.getInvoice(organizationId, expenseId, invoiceId);
    const job = await this.repo.getJob(organizationId, expenseId, jobId);
    if (!expense || !invoice || !job) return;
    if (job.status === 'completed' || job.status === 'failed') return;

    const maxAttempts = job.maxAttempts || 3;
    const startAttempt = Math.max(1, job.attempts || 1);
    let lastError = job.lastError ?? 'Unknown extraction error';

    for (let attempt = startAttempt; attempt <= maxAttempts; attempt += 1) {
      await this.repo.updateJob(organizationId, jobId, {
        status: attempt === 1 ? 'processing' : 'retrying',
        attempts: attempt,
        startedAt: job.startedAt ?? new Date(),
        lastError: attempt === 1 ? null : lastError,
      });

      try {
        const buffer = await this.storage.getObject(invoice.storageKey, invoice.storageBackend);
        const docType = inferExpenseDocType(invoice.filename, invoice.mimeType);
        const extracted = await this.agent.extract({
          filename: invoice.filename,
          mimeType: invoice.mimeType,
          docType,
          content: buffer,
        });

        const [buyerTaxCode, watchlist, existing, policy] = await Promise.all([
          this.repo.getOrganizationTaxCode(organizationId),
          this.repo.listWatchlistTaxCodes(organizationId),
          this.repo.listExistingHashesAndKeys(organizationId, { excludeExpenseId: expense.id }),
          this.getApprovalPolicy(organizationId),
        ]);

        const match = await this.agent.match({
          expected: {
            code: expense.code,
            expectedSubtotalVnd: expense.expectedSubtotalVnd,
            expectedVatVnd: expense.expectedVatVnd,
            expectedTotalVnd: expense.expectedTotalVnd,
            vendorTaxCode: expense.vendorTaxCode ?? '',
            buyerTaxCode,
            currency: expense.currency,
          },
          extracted: {
            ...extracted.fields,
            discountVnd: extracted.discountVnd ?? 0,
            feeVnd: extracted.feeVnd ?? 0,
          },
          tolerancePct: policy.tolerancePct,
          toleranceVnd: policy.toleranceVnd,
          runFraudShield: true,
          sha256: invoice.sha256,
          existingDocHashes: existing.hashes,
          existingInvoiceKeys: existing.invoiceKeys,
          hasDigitalSignature: extracted.hasDigitalSignature,
          watchlistTaxCodes: watchlist,
        });

        await this.repo.updateInvoice(organizationId, invoice.id, {
          extractedFields: extracted.fields,
          templateCode: extracted.templateCode ?? null,
          taxAuthorityCode: extracted.taxAuthorityCode ?? null,
          sellerBankAccount: extracted.sellerBankAccount ?? null,
          sellerBankName: extracted.sellerBankName ?? null,
          hasDigitalSignature: extracted.hasDigitalSignature,
          signatureValid: extracted.signatureValid ?? null,
          signatureDetails: extracted.signatureDetails ?? null,
          lineItems: extracted.lineItems ?? [],
          boundingBoxes: extracted.boundingBoxes ?? [],
          fieldConfidences: extracted.fieldConfidences ?? {},
          extractionProvider: extracted.provider,
          matchStatus: match.matchStatus,
          mismatchReasons: match.mismatchReasons,
          fraudFindings: match.fraudFindings,
        });
        const latestExpense = await this.repo.getExpense(organizationId, expense.id);
        if (
          latestExpense &&
          latestExpense.activeInvoiceId === invoice.id &&
          latestExpense.status !== 'approved' &&
          latestExpense.status !== 'cancelled'
        ) {
          await this.repo.updateExpense(organizationId, expense.id, {
            status: match.matchStatus === 'matched' ? 'matched' : 'mismatch',
          });
        }
        await this.repo.updateJob(organizationId, jobId, {
          status: 'completed',
          lastError: null,
          lockedUntil: null,
          lockedBy: null,
          finishedAt: new Date(),
        });

        const fraudCount = match.fraudFindings.length;
        const statusSummary =
          fraudCount > 0
            ? `Cảnh báo Fraud Shield (${fraudCount})`
            : match.matchStatus === 'matched'
              ? 'Khớp 8 trường'
              : `Lệch ${match.mismatchReasons.length} trường`;
        const staff = await this.repo.listStaffRecipients(organizationId);
        for (const member of staff) {
          await this.notifyUser({
            organizationId,
            recipientUserId: member.id,
            recipientEmail: member.email,
            type: 'EXTRACTION_COMPLETED',
            title: `OCR hoàn tất: ${expense.code} · ${statusSummary}`,
            body: `Hóa đơn ${invoice.filename} (v${invoice.version}) cho ${expense.code} đã trích xuất xong. ${
              fraudCount > 0
                ? `Fraud Shield phát hiện ${fraudCount} cảnh báo cần kiểm tra ngay.`
                : match.matchStatus === 'matched'
                  ? 'Khớp toàn bộ 8 trường dữ liệu.'
                  : `Phát hiện ${match.mismatchReasons.length} điểm lệch dữ liệu.`
            }`,
            linkPath: `#expenses/${expense.id}`,
            metadata: {
              expenseId: expense.id,
              invoiceId: invoice.id,
              matchStatus: match.matchStatus,
              fraudCount,
              mismatchCount: match.mismatchReasons.length,
              priority: 'important',
              important: true,
            },
          });
        }
        return;
      } catch (err) {
        lastError = err instanceof Error ? err.message : String(err);
        if (attempt < maxAttempts && this.retryBaseMs > 0) {
          await new Promise(resolve => setTimeout(resolve, this.retryBaseMs * attempt));
        }
      }
    }

    await this.repo.updateJob(organizationId, jobId, {
      status: 'failed',
      attempts: maxAttempts,
      lastError,
      lockedUntil: null,
      lockedBy: null,
      finishedAt: new Date(),
    });
    const latestExpense = await this.repo.getExpense(organizationId, expense.id);
    if (
      latestExpense &&
      latestExpense.activeInvoiceId === invoice.id &&
      latestExpense.status !== 'approved' &&
      latestExpense.status !== 'cancelled'
    ) {
      await this.repo.updateExpense(organizationId, expense.id, { status: 'failed' });
    }

    const staff = await this.repo.listStaffRecipients(organizationId);
    for (const member of staff) {
      await this.notifyUser({
        organizationId,
        recipientUserId: member.id,
        recipientEmail: member.email,
        type: 'EXTRACTION_FAILED',
        title: `Lỗi trích xuất hóa đơn: ${expense.code}`,
        body: `Hóa đơn ${invoice.filename} (v${invoice.version}) thất bại sau ${maxAttempts} lần thử: ${lastError}`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, invoiceId: invoice.id, jobId, error: lastError, priority: 'important', important: true },
      });
    }
  }

  async retryJob(actor: ExpensesPrincipal, expenseId: string, jobId: string) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    const job = await this.repo.getJob(actor.organizationId, expenseId, jobId);
    if (!expense || !job) throw new BusinessError('NOT_FOUND');

    const queueJobId = await this.queue.enqueue({
      organizationId: actor.organizationId,
      expenseId,
      invoiceId: job.invoiceId,
      jobId: job.id,
    });
    await this.repo.updateExpense(actor.organizationId, expenseId, { status: 'processing' });
    const updated = await this.repo.updateJob(actor.organizationId, jobId, {
      queueJobId,
      status: 'queued',
      attempts: 0,
      lockedUntil: null,
      lockedBy: null,
      lastError: null,
      finishedAt: null,
    });
    return updated ? toJobRecord(updated) : toJobRecord(job);
  }

  async rescanInvoice(
    actor: ExpensesPrincipal,
    expenseId: string,
    invoiceId: string,
    options?: { forceVlm?: boolean },
  ) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    this.enforceRateLimit('rescan', actor.id, 20, 60_000);
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    const invoice = await this.repo.getInvoice(actor.organizationId, expenseId, invoiceId);
    if (!expense || !invoice) throw new BusinessError('NOT_FOUND');
    if (expense.status === 'approved' || expense.status === 'cancelled') {
      throw new BusinessError('STATE_CONFLICT');
    }

    const content = await this.storage.getObject(invoice.storageKey, invoice.storageBackend);
    const docType = inferExpenseDocType(invoice.filename, invoice.mimeType);
    const forceVlm = options?.forceVlm ?? true;
    const extracted = await this.agent.extract({
      filename: invoice.filename,
      mimeType: invoice.mimeType,
      docType,
      content,
      forceVlm,
    });

    const vendor = await this.repo.getVendor(actor.organizationId, expense.vendorId);
    const buyerTaxCode = await this.repo.getOrganizationTaxCode(actor.organizationId);
    const watchlistTaxCodes = await this.repo.listWatchlistTaxCodes(actor.organizationId);
    const existing = await this.repo.listExistingHashesAndKeys(actor.organizationId, {
      excludeInvoiceId: invoice.id,
      excludeExpenseId: expense.id,
    });
    const policy = await this.getApprovalPolicy(actor.organizationId);

    const match = await this.agent.match({
      expected: {
        code: expense.code,
        expectedSubtotalVnd: expense.expectedSubtotalVnd,
        expectedVatVnd: expense.expectedVatVnd,
        expectedTotalVnd: expense.expectedTotalVnd,
        vendorTaxCode: vendor?.taxCode ?? '',
        buyerTaxCode,
        currency: expense.currency,
      },
      extracted: {
        ...extracted.fields,
        discountVnd: extracted.discountVnd ?? 0,
        feeVnd: extracted.feeVnd ?? 0,
      },
      tolerancePct: policy.tolerancePct,
      toleranceVnd: policy.toleranceVnd,
      runFraudShield: true,
      sha256: invoice.sha256,
      existingDocHashes: existing.hashes,
      existingInvoiceKeys: existing.invoiceKeys,
      hasDigitalSignature: extracted.hasDigitalSignature,
      watchlistTaxCodes,
    });

    const updatedInvoice = await this.repo.updateInvoice(actor.organizationId, invoice.id, {
      extractedFields: extracted.fields,
      templateCode: extracted.templateCode ?? null,
      taxAuthorityCode: extracted.taxAuthorityCode ?? null,
      sellerBankAccount: extracted.sellerBankAccount ?? null,
      sellerBankName: extracted.sellerBankName ?? null,
      hasDigitalSignature: extracted.hasDigitalSignature,
      signatureValid: extracted.signatureValid ?? null,
      signatureDetails: extracted.signatureDetails ?? null,
      lineItems: extracted.lineItems ?? [],
      boundingBoxes: extracted.boundingBoxes ?? [],
      fieldConfidences: extracted.fieldConfidences ?? {},
      extractionProvider: extracted.provider,
      matchStatus: match.matchStatus,
      mismatchReasons: match.mismatchReasons,
      fraudFindings: match.fraudFindings,
    });

    if (invoice.isActive) {
      const nextStatus: ExpenseEntity['status'] =
        match.fraudFindings.length > 0 || match.matchStatus === 'mismatch' ? 'mismatch' : 'matched';
      await this.repo.updateExpense(actor.organizationId, expense.id, {
        status: expense.status === 'proposed' ? 'proposed' : nextStatus,
      });
    }

    await this.recordAudit(
      actor,
      'INVOICE_DEEP_RESCANNED',
      'expense_invoice',
      invoice.id,
      {
        expenseId: expense.id,
        forceVlm,
        provider: extracted.provider,
        matchStatus: match.matchStatus,
        fraudCount: match.fraudFindings.length,
      },
    );

    const detail = await this.getExpenseDetail(actor, expenseId);
    return {
      ...detail,
      rescannedInvoice: updatedInvoice ? toInvoiceRecord(updatedInvoice) : toInvoiceRecord(invoice),
      warnings: extracted.warnings ?? [],
      sellerName: extracted.sellerName ?? null,
      buyerName: extracted.buyerName ?? null,
    };
  }

  async editInvoiceFields(
    actor: ExpensesPrincipal,
    expenseId: string,
    invoiceId: string,
    input: EditExpenseInvoiceFieldsInput,
  ) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    const invoice = await this.repo.getInvoice(actor.organizationId, expenseId, invoiceId);
    if (!expense || !invoice) throw new BusinessError('NOT_FOUND');
    if (expense.status === 'approved' || expense.status === 'cancelled') {
      throw new BusinessError('STATE_CONFLICT');
    }
    if (!invoice.isActive || (expense.activeInvoiceId && expense.activeInvoiceId !== invoice.id)) {
      throw new BusinessError('STATE_CONFLICT');
    }

    const { overrideReason, ...edits } = input;
    const beforeEffective = mergeExtractedFields(invoice.extractedFields, invoice.editedFields);
    const mergedEdited: Partial<InvoiceExtractedFields> = {
      ...(invoice.editedFields ?? {}),
      ...edits,
    };
    const effective = mergeExtractedFields(invoice.extractedFields, mergedEdited);

    const changes: Record<string, { before: unknown; after: unknown }> = {};
    for (const key of Object.keys(edits) as Array<keyof InvoiceExtractedFields>) {
      if (edits[key] !== undefined && beforeEffective[key] !== effective[key]) {
        changes[key] = { before: beforeEffective[key], after: effective[key] };
      }
    }

    const nextOverrideHistory: InvoiceOverrideRecord[] =
      Object.keys(changes).length > 0
        ? [
            ...(invoice.overrideHistory ?? []),
            {
              at: new Date().toISOString(),
              actorId: actor.id,
              actorRole: actor.role,
              reason: (overrideReason ?? '').trim(),
              changes,
            },
          ]
        : (invoice.overrideHistory ?? []);

    const [buyerTaxCode, watchlist, existing, policy] = await Promise.all([
      this.repo.getOrganizationTaxCode(actor.organizationId),
      this.repo.listWatchlistTaxCodes(actor.organizationId),
      this.repo.listExistingHashesAndKeys(actor.organizationId, { excludeExpenseId: expense.id }),
      this.getApprovalPolicy(actor.organizationId),
    ]);

    const docType = inferExpenseDocType(invoice.filename, invoice.mimeType);
    const hasMissingSigFinding = invoice.fraudFindings.some(f => f.code === 'MISSING_DIGITAL_SIGNATURE');
    const hasDigitalSignature =
      invoice.hasDigitalSignature !== undefined && invoice.hasDigitalSignature !== null
        ? invoice.hasDigitalSignature
        : hasMissingSigFinding
          ? false
          : docType === 'invoice_xml'
            ? true
            : null;

    const match = await this.agent.match({
      expected: {
        code: expense.code,
        expectedSubtotalVnd: expense.expectedSubtotalVnd,
        expectedVatVnd: expense.expectedVatVnd,
        expectedTotalVnd: expense.expectedTotalVnd,
        vendorTaxCode: expense.vendorTaxCode ?? '',
        buyerTaxCode,
        currency: expense.currency,
      },
      extracted: effective,
      tolerancePct: policy.tolerancePct,
      toleranceVnd: policy.toleranceVnd,
      runFraudShield: true,
      sha256: invoice.sha256,
      existingDocHashes: existing.hashes,
      existingInvoiceKeys: existing.invoiceKeys,
      hasDigitalSignature,
      watchlistTaxCodes: watchlist,
    });

    const updatedInvoice = await this.repo.updateInvoice(actor.organizationId, invoice.id, {
      editedFields: mergedEdited,
      overrideHistory: nextOverrideHistory,
      matchStatus: match.matchStatus,
      mismatchReasons: match.mismatchReasons,
      fraudFindings: match.fraudFindings,
    });
    const updatedExpense = await this.repo.updateExpense(actor.organizationId, expense.id, {
      status: match.matchStatus === 'matched' ? 'matched' : 'mismatch',
    });

    await this.recordAudit(actor, 'expense.fields_edited', 'expense', expense.id, {
      invoiceId: invoice.id,
      matchStatus: match.matchStatus,
      editedKeys: Object.keys(changes),
      changes,
      overrideReason: (overrideReason ?? '').trim() || undefined,
    });

    return {
      expense: updatedExpense ? toExpenseRecord(updatedExpense) : toExpenseRecord(expense),
      invoice: updatedInvoice ? toInvoiceRecord(updatedInvoice) : toInvoiceRecord(invoice),
    };
  }

  async proposeExpense(actor: ExpensesPrincipal, expenseId: string, input?: ProposeExpenseInput) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    if (!['matched', 'mismatch', 'rejected'].includes(expense.status)) {
      throw new BusinessError('STATE_CONFLICT');
    }

    const note = input?.note?.trim() || null;
    const updated = await this.repo.updateExpense(actor.organizationId, expenseId, {
      status: 'proposed',
      proposedBy: actor.id,
      proposedAt: new Date(),
      proposalNote: note,
    });
    if (!updated) throw new BusinessError('NOT_FOUND');
    await this.recordAudit(actor, 'expense.proposed', 'expense', expense.id, {
      code: expense.code,
      ...(note ? { note } : {}),
    });

    // Notify Admins immediately so proposed expenses don't sit unseen
    const staff = await this.repo.listStaffRecipients(actor.organizationId);
    const admins = staff.filter(m => m.role === 'admin' && m.id !== actor.id);
    for (const adminUser of admins) {
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: adminUser.id,
        recipientEmail: adminUser.email,
        type: 'EXPENSE_PROPOSED',
        title: `Đề xuất phê duyệt chi phí: ${expense.code}`,
        body: `${actor.fullName} vừa đề xuất phê duyệt "${expense.title}" (${expense.expectedTotalVnd.toLocaleString('vi-VN')} ${expense.currency}).${note ? ` Ghi chú: ${note}` : ''}`,
        linkPath: `#expenses/${expense.id}`,
        metadata: {
          expenseId: expense.id,
          code: expense.code,
          proposedBy: actor.id,
          priority: 'important',
          important: true,
        },
      });
    }

    return toExpenseRecord(updated);
  }

  async requestReupload(actor: ExpensesPrincipal, expenseId: string, input: RequestReuploadInput) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new BusinessError('VALIDATION_FAILED', {
        message: 'Vui lòng nhập lý do yêu cầu nộp lại hóa đơn (tối thiểu 3 ký tự).',
      });
    }
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    if (!['matched', 'mismatch', 'proposed', 'failed'].includes(expense.status)) {
      throw new BusinessError('STATE_CONFLICT');
    }

    const updated = await this.repo.updateExpense(actor.organizationId, expenseId, {
      status: 'rejected',
      decidedBy: actor.id,
      decisionReason: reason,
      decidedAt: new Date(),
    });
    if (!updated) throw new BusinessError('NOT_FOUND');

    await this.recordAudit(actor, 'expense.reupload_requested', 'expense', expense.id, {
      code: expense.code,
      reason,
    });

    const vendorUsers = await this.repo.listRecipientsByVendor(actor.organizationId, expense.vendorId);
    for (const user of vendorUsers) {
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: user.id,
        recipientEmail: user.email,
        type: 'REUPLOAD_REQUESTED',
        title: `Yêu cầu nộp lại hóa đơn: ${expense.code}`,
        body: `${actor.fullName} yêu cầu nộp lại hóa đơn cho "${expense.title}". Lý do: ${reason}`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, code: expense.code, reason, priority: 'important', important: true },
      });
    }

    return toExpenseRecord(updated);
  }

  async decideExpense(actor: ExpensesPrincipal, expenseId: string, input: ExpenseDecisionInput) {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const [expense, policy] = await Promise.all([
      this.repo.getExpense(actor.organizationId, expenseId),
      this.getApprovalPolicy(actor.organizationId),
    ]);
    if (!expense) throw new BusinessError('NOT_FOUND');

    const activeInvoice = expense.activeInvoiceId
      ? await this.repo.getInvoice(actor.organizationId, expense.id, expense.activeInvoiceId)
      : undefined;

    if (actor.role === 'accountant') {
      const eligibleForSelfApprove =
        input.decision === 'approved' &&
        policy.accountantSelfApproveMaxVnd > 0 &&
        expense.expectedTotalVnd <= policy.accountantSelfApproveMaxVnd &&
        expense.status === 'matched' &&
        activeInvoice?.matchStatus === 'matched' &&
        (activeInvoice?.fraudFindings.length ?? 0) === 0;
      if (!eligibleForSelfApprove) {
        throw new BusinessError('FORBIDDEN', {
          message: 'Kế toán chỉ có thể tự phê duyệt các hồ sơ khớp sạch dưới hạn mức tự duyệt doanh nghiệp.',
        });
      }
    }

    if (
      policy.enforceSeparationOfDuties &&
      input.decision === 'approved' &&
      expense.proposedBy &&
      expense.proposedBy === actor.id
    ) {
      throw new BusinessError('FORBIDDEN', {
        message: 'Chính sách phân tách nhiệm vụ (SoD) không cho phép người đề xuất tự phê duyệt khoản chi này.',
      });
    }

    const allowedStatuses =
      input.decision === 'approved'
        ? ['matched', 'mismatch', 'proposed']
        : ['matched', 'mismatch', 'proposed', 'failed'];
    if (!allowedStatuses.includes(expense.status)) {
      throw new BusinessError('STATE_CONFLICT');
    }

    const trimmedReason = (input.reason ?? '').trim();
    if (input.decision === 'rejected' && trimmedReason.length < 3) {
      throw new BusinessError('VALIDATION_FAILED', {
        message: 'Vui lòng nhập lý do từ chối (tối thiểu 3 ký tự) để thông báo cho nhà cung cấp.',
      });
    }

    if (input.decision === 'approved') {
      const hasRiskOrMismatch =
        expense.status === 'mismatch' ||
        activeInvoice?.matchStatus === 'mismatch' ||
        (activeInvoice?.fraudFindings.length ?? 0) > 0;
      if (hasRiskOrMismatch && trimmedReason.length < 3) {
        throw new BusinessError('VALIDATION_FAILED', {
          message: 'Hồ sơ có sai lệch hoặc cảnh báo Fraud Shield — bắt buộc nhập lý do phê duyệt (tối thiểu 3 ký tự).',
        });
      }
    }

    const updated = await this.repo.updateExpense(actor.organizationId, expenseId, {
      status: input.decision,
      decidedBy: actor.id,
      decisionReason: trimmedReason || null,
      decidedAt: new Date(),
    });
    if (!updated) throw new BusinessError('NOT_FOUND');

    await this.recordAudit(actor, `expense.${input.decision}`, 'expense', expense.id, {
      code: expense.code,
      reason: trimmedReason,
    });

    const vendorUsers = await this.repo.listRecipientsByVendor(actor.organizationId, expense.vendorId);
    for (const user of vendorUsers) {
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: user.id,
        recipientEmail: user.email,
        type: 'EXPENSE_DECIDED',
        title: `Chi phí ${expense.code} đã được ${input.decision === 'approved' ? 'phê duyệt' : 'từ chối'}`,
        body:
          input.decision === 'approved'
            ? `Khoản chi phí "${expense.title}" (${expense.code}) đã được phê duyệt.`
            : `Khoản chi phí "${expense.title}" (${expense.code}) bị từ chối.${trimmedReason ? ` Lý do: ${trimmedReason}` : ''} Bạn có thể tải lại hóa đơn mới.`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, decision: input.decision, reason: trimmedReason, priority: 'important', important: true },
      });
    }

    // Also notify the proposing Accountant when Admin decides
    if (expense.proposedBy && expense.proposedBy !== actor.id) {
      const staff = await this.repo.listStaffRecipients(actor.organizationId);
      const proposer = staff.find(m => m.id === expense.proposedBy);
      if (proposer) {
        await this.notifyUser({
          organizationId: actor.organizationId,
          recipientUserId: proposer.id,
          recipientEmail: proposer.email,
          type: 'EXPENSE_DECIDED',
          title: `Quản trị viên đã ${input.decision === 'approved' ? 'phê duyệt' : 'từ chối'}: ${expense.code}`,
          body: `Hồ sơ "${expense.title}" bạn đề xuất đã được ${input.decision === 'approved' ? 'phê duyệt' : 'từ chối'}.${trimmedReason ? ` Ghi chú: ${trimmedReason}` : ''}`,
          linkPath: `#expenses/${expense.id}`,
          metadata: { expenseId: expense.id, decision: input.decision, reason: trimmedReason, priority: 'important', important: true },
        });
      }
    }

    return toExpenseRecord(updated);
  }

  async batchProposeExpenses(
    actor: ExpensesPrincipal,
    input: BatchExpenseActionInput,
  ): Promise<BatchExpenseActionResult> {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const succeededIds: string[] = [];
    const failed: BatchExpenseActionResult['failed'] = [];
    const seen = new Set<string>();
    for (const expenseId of input.expenseIds) {
      if (seen.has(expenseId)) continue;
      seen.add(expenseId);
      const exp = await this.repo.getExpense(actor.organizationId, expenseId);
      const code = exp?.code ?? expenseId.slice(0, 8);
      try {
        await this.proposeExpense(actor, expenseId, input.note ? { note: input.note } : undefined);
        succeededIds.push(expenseId);
      } catch (err) {
        const message =
          err instanceof BusinessError
            ? err.message
            : 'Không thể đề xuất phê duyệt hồ sơ này.';
        failed.push({ expenseId, code, reason: message });
      }
    }
    return { succeededIds, failed };
  }

  async batchApproveExpenses(
    actor: ExpensesPrincipal,
    input: BatchExpenseActionInput,
  ): Promise<BatchExpenseActionResult> {
    if (actor.role === 'vendor') throw new BusinessError('FORBIDDEN');
    const succeededIds: string[] = [];
    const failed: BatchExpenseActionResult['failed'] = [];
    const seen = new Set<string>();
    for (const expenseId of input.expenseIds) {
      if (seen.has(expenseId)) continue;
      seen.add(expenseId);
      const exp = await this.repo.getExpense(actor.organizationId, expenseId);
      const code = exp?.code ?? expenseId.slice(0, 8);
      try {
        await this.decideExpense(actor, expenseId, {
          decision: 'approved',
          reason: input.reason ?? '',
        });
        succeededIds.push(expenseId);
      } catch (err) {
        const message =
          err instanceof BusinessError
            ? err.message
            : 'Không thể phê duyệt hồ sơ này.';
        failed.push({ expenseId, code, reason: message });
      }
    }
    return { succeededIds, failed };
  }

  async reopenExpense(actor: ExpensesPrincipal, expenseId: string, input: ReopenExpenseInput) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new BusinessError('VALIDATION_FAILED', {
        message: 'Bắt buộc nhập lý do mở lại hồ sơ đã phê duyệt (tối thiểu 3 ký tự).',
      });
    }
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    if (expense.status !== 'approved') throw new BusinessError('STATE_CONFLICT');

    const activeInvoice = expense.activeInvoiceId
      ? await this.repo.getInvoice(actor.organizationId, expense.id, expense.activeInvoiceId)
      : undefined;
    const restoredStatus =
      activeInvoice?.matchStatus === 'matched'
        ? 'matched'
        : activeInvoice?.matchStatus === 'mismatch'
          ? 'mismatch'
          : 'assigned';

    const updated = await this.repo.updateExpense(actor.organizationId, expenseId, {
      status: restoredStatus,
      reopenedAt: new Date(),
      reopenedReason: reason,
    });
    if (!updated) throw new BusinessError('NOT_FOUND');

    await this.recordAudit(actor, 'expense.reopened', 'expense', expense.id, {
      code: expense.code,
      restoredStatus,
      reason,
    });

    const [staff, vendorUsers] = await Promise.all([
      this.repo.listStaffRecipients(actor.organizationId),
      this.repo.listRecipientsByVendor(actor.organizationId, expense.vendorId),
    ]);
    for (const recipient of [...staff, ...vendorUsers]) {
      if (recipient.id === actor.id) continue;
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: recipient.id,
        recipientEmail: recipient.email,
        type: 'EXPENSE_REOPENED',
        title: `Đã mở lại hồ sơ chi phí: ${expense.code}`,
        body: `Quản trị viên (${actor.fullName}) vừa mở lại hồ sơ "${expense.title}" để kiểm tra bổ sung. Lý do: ${reason}`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, code: expense.code, reason, priority: 'important', important: true },
      });
    }

    return toExpenseRecord(updated);
  }

  async cancelExpense(actor: ExpensesPrincipal, expenseId: string, input: CancelExpenseInput) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new BusinessError('VALIDATION_FAILED', {
        message: 'Bắt buộc nhập lý do hủy khoản chi (tối thiểu 3 ký tự).',
      });
    }
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    if (expense.status === 'approved' || expense.status === 'cancelled') {
      throw new BusinessError('STATE_CONFLICT');
    }

    const updated = await this.repo.updateExpense(actor.organizationId, expenseId, {
      status: 'cancelled',
      cancelledAt: new Date(),
      cancelledReason: reason,
    });
    if (!updated) throw new BusinessError('NOT_FOUND');

    await this.recordAudit(actor, 'expense.cancelled', 'expense', expense.id, {
      code: expense.code,
      reason,
    });

    const vendorUsers = await this.repo.listRecipientsByVendor(actor.organizationId, expense.vendorId);
    for (const user of vendorUsers) {
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: user.id,
        recipientEmail: user.email,
        type: 'EXPENSE_DECIDED',
        title: `Khoản chi phí ${expense.code} đã bị hủy`,
        body: `Khoản chi phí "${expense.title}" đã được hủy bởi Quản trị viên. Lý do: ${reason}`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, decision: 'cancelled', reason, priority: 'important', important: true },
      });
    }

    return toExpenseRecord(updated);
  }

  async listComments(actor: ExpensesPrincipal, expenseId: string) {
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    const items = this.repo.listComments
      ? await this.repo.listComments(actor.organizationId, expenseId)
      : [];
    return items.map(toExpenseCommentRecord);
  }

  async addComment(actor: ExpensesPrincipal, expenseId: string, input: CreateExpenseCommentInput) {
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    if (!expense) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    const bodyText = input.body.trim();
    if (!bodyText) throw new BusinessError('VALIDATION_FAILED');
    if (!this.repo.createComment) throw new BusinessError('STATE_CONFLICT');

    const created = await this.repo.createComment({
      organizationId: actor.organizationId,
      expenseId,
      authorId: actor.id,
      authorName: actor.fullName,
      authorRole: actor.role,
      body: bodyText,
    });

    await this.recordAudit(actor, 'expense.comment_added', 'expense', expense.id, {
      commentId: created.id,
    });

    const recipients =
      actor.role === 'vendor'
        ? await this.repo.listStaffRecipients(actor.organizationId)
        : [
            ...(await this.repo.listRecipientsByVendor(actor.organizationId, expense.vendorId)),
            ...(await this.repo.listStaffRecipients(actor.organizationId)),
          ];

    const seen = new Set<string>([actor.id]);
    for (const member of recipients) {
      if (seen.has(member.id)) continue;
      seen.add(member.id);
      await this.notifyUser({
        organizationId: actor.organizationId,
        recipientUserId: member.id,
        recipientEmail: member.email,
        type: 'COMMENT_ADDED',
        title: `Trao đổi mới trên ${expense.code}`,
        body: `${actor.fullName}: ${bodyText.slice(0, 180)}`,
        linkPath: `#expenses/${expense.id}`,
        metadata: { expenseId: expense.id, commentId: created.id },
      });
    }

    return toExpenseCommentRecord(created);
  }

  async downloadInvoiceFile(actor: ExpensesPrincipal, expenseId: string, invoiceId: string) {
    const expense = await this.repo.getExpense(actor.organizationId, expenseId);
    const invoice = await this.repo.getInvoice(actor.organizationId, expenseId, invoiceId);
    if (!expense || !invoice) throw new BusinessError('NOT_FOUND');
    this.ensureCanAccessExpense(actor, expense);
    const content = await this.storage.getObject(invoice.storageKey, invoice.storageBackend);
    return {
      filename: invoice.filename,
      mimeType: invoice.mimeType,
      content,
    };
  }

  async listNotifications(actor: ExpensesPrincipal, limit = 50) {
    const [items, unreadCount] = await Promise.all([
      this.repo.listNotifications(actor.organizationId, actor.id, limit),
      this.repo.countUnreadNotifications(actor.organizationId, actor.id),
    ]);
    return {
      notifications: items.map(toNotificationRecord),
      unreadCount,
    };
  }

  async markNotificationRead(actor: ExpensesPrincipal, notificationId: string) {
    const ok = await this.repo.markNotificationRead(actor.organizationId, actor.id, notificationId);
    if (!ok) throw new BusinessError('NOT_FOUND');
    return { ok: true };
  }

  async markAllNotificationsRead(actor: ExpensesPrincipal) {
    const count = await this.repo.markAllNotificationsRead(actor.organizationId, actor.id);
    return { ok: true, count };
  }

  async getAgentMonitor(actor: ExpensesPrincipal) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    return buildAgentMonitorReport(this.agent, this.repo, actor.organizationId);
  }

  async runAgentBenchmark(actor: ExpensesPrincipal) {
    if (actor.role !== 'admin') throw new BusinessError('FORBIDDEN');
    if (!this.agent.runBenchmark) {
      throw new BusinessError('STATE_CONFLICT', {
        message: 'Bộ chạy Benchmark chưa được kích hoạt trên môi trường này.',
      });
    }
    return this.agent.runBenchmark();
  }
}
