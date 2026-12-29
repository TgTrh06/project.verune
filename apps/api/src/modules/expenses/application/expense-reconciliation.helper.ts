import type {
  ApprovalPolicy,
  InvoicePrecheckResponse,
  ParseExpenseDraftResponse,
} from '@verune/contracts';
import { BusinessError } from '../../../shared/kernel/business-error';
import {
  inferAllowedExpenseMimeType,
  inferExpenseDocType,
  validateMagicBytes,
  type ExpenseEntity,
} from '../domain/expenses';
import type {
  ExpenseAgentPort,
  ExpensesPrincipal,
  ExpensesRepository,
} from './expenses.ports';

export function isUniqueError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const rec = err as { code?: unknown; cause?: { code?: unknown } };
  return rec.code === '23505' || rec.cause?.code === '23505';
}

export async function runInvoicePrecheck(deps: {
  repo: ExpensesRepository;
  agent: ExpenseAgentPort;
  actor: ExpensesPrincipal;
  expense: ExpenseEntity;
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer; sha256: string };
  policy: ApprovalPolicy;
}): Promise<InvoicePrecheckResponse> {
  const { repo, agent, actor, expense, file, policy } = deps;
  const safeMime = inferAllowedExpenseMimeType(file.originalname, file.mimetype);
  if (!safeMime) throw new BusinessError('VALIDATION_FAILED');
  if (file.size <= 0 || file.size > 25 * 1024 * 1024) throw new BusinessError('VALIDATION_FAILED');
  if (!validateMagicBytes(safeMime, file.buffer)) {
    throw new BusinessError('VALIDATION_FAILED', {
      message: 'Nội dung tệp không khớp định dạng XML/PDF/JPG/PNG hợp lệ.',
    });
  }

  const docType = inferExpenseDocType(file.originalname, safeMime);
  const extracted = await agent.extract({
    filename: file.originalname,
    mimeType: safeMime,
    docType,
    content: file.buffer,
  });

  const [buyerTaxCode, watchlist, existing] = await Promise.all([
    repo.getOrganizationTaxCode(actor.organizationId),
    repo.listWatchlistTaxCodes(actor.organizationId),
    repo.listExistingHashesAndKeys(actor.organizationId, { excludeExpenseId: expense.id }),
  ]);

  const match = await agent.match({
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
    sha256: file.sha256,
    existingDocHashes: existing.hashes,
    existingInvoiceKeys: existing.invoiceKeys,
    hasDigitalSignature: extracted.hasDigitalSignature,
    watchlistTaxCodes: watchlist,
  });

  return {
    filename: file.originalname,
    extractionProvider: extracted.provider,
    hasDigitalSignature: extracted.hasDigitalSignature,
    signatureValid: extracted.signatureValid ?? null,
    signatureDetails: extracted.signatureDetails ?? null,
    templateCode: extracted.templateCode ?? null,
    taxAuthorityCode: extracted.taxAuthorityCode ?? null,
    lineItems: extracted.lineItems ?? [],
    boundingBoxes: extracted.boundingBoxes ?? [],
    fieldConfidences: extracted.fieldConfidences ?? {},
    extractedFields: extracted.fields,
    matchStatus: match.matchStatus,
    mismatchReasons: match.mismatchReasons,
    fraudFindings: match.fraudFindings,
    withinTolerance: match.withinTolerance,
    deltaTotalVnd: match.deltaTotalVnd,
  };
}

export async function runParseExpenseDraft(deps: {
  repo: ExpensesRepository;
  agent: ExpenseAgentPort;
  actor: ExpensesPrincipal;
  file: { originalname: string; mimetype: string; size: number; buffer: Buffer };
}): Promise<ParseExpenseDraftResponse> {
  const { repo, agent, actor, file } = deps;
  const safeMime = inferAllowedExpenseMimeType(file.originalname, file.mimetype);
  if (!safeMime) throw new BusinessError('VALIDATION_FAILED');
  if (file.size <= 0 || file.size > 25 * 1024 * 1024) throw new BusinessError('VALIDATION_FAILED');
  if (!validateMagicBytes(safeMime, file.buffer)) {
    throw new BusinessError('VALIDATION_FAILED', {
      message: 'Nội dung tệp không khớp định dạng XML/PDF/JPG/PNG hợp lệ.',
    });
  }

  const docType = inferExpenseDocType(file.originalname, safeMime);
  const [extracted, vendors] = await Promise.all([
    agent.extract({
      filename: file.originalname,
      mimeType: safeMime,
      docType,
      content: file.buffer,
    }),
    repo.listVendors(actor.organizationId),
  ]);

  const sellerMst = extracted.fields.sellerTaxCode.trim();
  const matchedVendor = sellerMst
    ? vendors.find(v => v.status === 'active' && v.taxCode.trim() === sellerMst) ?? null
    : null;

  let suggestedVatRatePct: number | null = null;
  if (extracted.lineItems && extracted.lineItems.length > 0) {
    suggestedVatRatePct = Math.round(extracted.lineItems[0].vatRate);
  } else if (extracted.fields.subtotalVnd > 0) {
    const ratio = (extracted.fields.vatAmountVnd / extracted.fields.subtotalVnd) * 100;
    const standardRates = [0, 5, 8, 10];
    const closest = standardRates.reduce((best, r) =>
      Math.abs(r - ratio) < Math.abs(best - ratio) ? r : best,
    );
    if (Math.abs(closest - ratio) <= 1.2) suggestedVatRatePct = closest;
  }

  const firstDesc = extracted.lineItems?.[0]?.description?.trim();
  const suggestedTitle =
    firstDesc ||
    (extracted.fields.invoiceNumber
      ? `Hóa đơn ${extracted.fields.invoiceSeries ? `${extracted.fields.invoiceSeries}-` : ''}${extracted.fields.invoiceNumber}${matchedVendor ? ` · ${matchedVendor.name}` : ''}`.slice(0, 140)
      : file.originalname.replace(/\.[^.]+$/, '').slice(0, 140));

  return {
    filename: file.originalname,
    extractionProvider: extracted.provider,
    suggestedTitle,
    suggestedVatRatePct,
    matchedVendorId: matchedVendor?.id ?? null,
    matchedVendorName: matchedVendor?.name ?? null,
    templateCode: extracted.templateCode ?? null,
    taxAuthorityCode: extracted.taxAuthorityCode ?? null,
    hasDigitalSignature: extracted.hasDigitalSignature,
    signatureValid: extracted.signatureValid ?? null,
    signatureDetails: extracted.signatureDetails ?? null,
    lineItems: extracted.lineItems ?? [],
    boundingBoxes: extracted.boundingBoxes ?? [],
    fieldConfidences: extracted.fieldConfidences ?? {},
    extractedFields: extracted.fields,
  };
}

export async function buildAgentMonitorReport(
  agent: ExpenseAgentPort,
  repo: ExpensesRepository,
  organizationId: string,
) {
  const [agentMetrics, dbStats] = await Promise.all([
    agent.getMonitorMetrics
      ? agent.getMonitorMetrics()
      : Promise.resolve({
          status: 'degraded' as const,
          service: 'verune-invoice-agent',
          contractVersion: '2.1.0',
          startedAtIso: null,
          capturedAtIso: new Date().toISOString(),
          tesseractAvailable: false,
          tesseractLanguages: [],
          llmMode: 'unavailable',
          llmLiveConfigured: false,
          circuitBreakers: {},
          cacheSize: 0,
          cacheMaxSize: 128,
          counters: {},
          cacheHitRatePct: 0,
          smartSkipRatePct: 0,
          latencyOverall: { count: 0, avgMs: 0, p50Ms: 0, p95Ms: 0 },
          latencyByFormat: {},
          recentTraces: [],
          errorMessage: 'Agent monitor adapter not configured',
        }),
    repo.getAgentExtractionStats
      ? repo.getAgentExtractionStats(organizationId)
      : Promise.resolve({
          totalInvoices: 0,
          totalOverrides: 0,
          invoicesWithoutOverride: 0,
          firstPassAccuracyPct: 100,
          fieldOverrideCounts: {},
          jobTotalCount: 0,
          jobCompletedCount: 0,
          jobFailedCount: 0,
          jobSuccessRatePct: 100,
          avgJobDurationMs: 0,
        }),
  ]);
  return {
    ...agentMetrics,
    dbStats,
  };
}
