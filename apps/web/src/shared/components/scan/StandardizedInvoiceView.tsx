import { useMemo, useState } from 'react';
import type { InvoiceExtractedFields, InvoiceLineItem } from '@verune/contracts';
import {
  AlertTriangle,
  Check,
  Copy,
  FileCheck2,
  Printer,
  ShieldAlert,
} from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { formatDateVi, formatVnd } from '../../lib/format';
import { Badge, Button } from '../ui';
import { SCAN_CORE_FIELDS, SCAN_TONE_COLORS, type ScanFieldTone } from './scanFieldConfig';

export interface StandardizedInvoiceViewProps {
  filename: string;
  extractedFields?: Partial<InvoiceExtractedFields> | null;
  sellerName?: string | null;
  buyerName?: string | null;
  vendorName?: string;
  organizationName?: string;
  templateCode?: string | null;
  taxAuthorityCode?: string | null;
  sellerBankAccount?: string | null;
  sellerBankName?: string | null;
  discountVnd?: number;
  feeVnd?: number;
  lineItems?: InvoiceLineItem[];
  fieldConfidences?: Record<string, number>;
  fieldTones?: Record<string, ScanFieldTone>;
  activeField?: string | null;
  onHoverField?: (fieldKey: string | null) => void;
  onSelectField?: (fieldKey: string) => void;
  registerDocAnchor?: (fieldKey: string, el: HTMLElement | null) => void;
  onSwitchToOriginal?: () => void;
  darkSurface?: boolean;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function countPopulatedCoreFields(ext: Partial<InvoiceExtractedFields>): number {
  let count = 0;
  for (const f of SCAN_CORE_FIELDS) {
    const val = ext[f.key as keyof InvoiceExtractedFields];
    if (f.key === 'subtotalVnd' || f.key === 'totalVnd') {
      if (typeof val === 'number' && val > 0) count += 1;
    } else if (f.key === 'vatAmountVnd') {
      if (typeof val === 'number' && val >= 0 && (ext.totalVnd ?? 0) > 0) count += 1;
    } else if (String(val ?? '').trim()) {
      count += 1;
    }
  }
  return count;
}

function ReconstructedAnchor({
  fieldKey,
  value,
  missing,
  confidence,
  tone = 'ok',
  activeField,
  onHoverField,
  onSelectField,
  registerDocAnchor,
  onSwitchToOriginal,
  darkSurface,
  className,
}: {
  fieldKey: string;
  value: string;
  missing: boolean;
  confidence?: number;
  tone?: ScanFieldTone;
  activeField?: string | null;
  onHoverField?: (fieldKey: string | null) => void;
  onSelectField?: (fieldKey: string) => void;
  registerDocAnchor?: (fieldKey: string, el: HTMLElement | null) => void;
  onSwitchToOriginal?: () => void;
  darkSurface?: boolean;
  className?: string;
}) {
  const { bi } = useI18n();
  const isActive = activeField === fieldKey;
  const palette = SCAN_TONE_COLORS[missing ? 'lowConf' : tone];
  const confPct = typeof confidence === 'number' ? Math.round(confidence * 100) : null;

  return (
    <button
      ref={el => registerDocAnchor?.(fieldKey, el)}
      type="button"
      data-testid={`recon-field-${fieldKey}`}
      onMouseEnter={() => onHoverField?.(fieldKey)}
      onMouseLeave={() => onHoverField?.(null)}
      onFocus={() => onHoverField?.(fieldKey)}
      onBlur={() => onHoverField?.(null)}
      onClick={() => {
        if (onSelectField) onSelectField(fieldKey);
        else if (missing && onSwitchToOriginal) onSwitchToOriginal();
      }}
      className={cn(
        'inline-flex cursor-pointer flex-wrap items-center gap-1.5 rounded border px-1.5 py-0.5 font-mono transition-colors',
        isActive
          ? palette.ring
          : missing
            ? darkSurface
              ? 'border-[#ffce86]/45 bg-[#3c2d17]/55 text-[#ffce86] hover:border-[#ffce86]'
              : 'border-amber/40 bg-amber-soft/55 text-amber hover:border-amber'
            : darkSurface
              ? 'border-transparent bg-white/[0.06] text-[#f2fafb] hover:border-[#2ec4d6]/55'
              : 'border-transparent bg-primary/8 text-foreground hover:border-primary/45',
        className,
      )}
    >
      <span>{missing ? bi('Chưa đọc được', 'Unread') : value}</span>
      {confPct !== null && !missing && (
        <span
          className={cn(
            'rounded px-1 py-0.2 font-mono text-[10px] font-semibold',
            confPct >= 85
              ? darkSurface
                ? 'bg-[#143528] text-[#9ee7c3]'
                : 'bg-emerald-soft text-emerald'
              : darkSurface
                ? 'bg-[#3c2d17] text-[#ffce86]'
                : 'bg-amber-soft text-amber',
          )}
        >
          {confPct}%
        </span>
      )}
    </button>
  );
}

export function StandardizedInvoiceView({
  filename,
  extractedFields,
  sellerName,
  buyerName,
  vendorName,
  organizationName = '—',
  templateCode,
  taxAuthorityCode,
  sellerBankAccount,
  sellerBankName,
  discountVnd = 0,
  feeVnd = 0,
  lineItems = [],
  fieldConfidences = {},
  fieldTones,
  activeField,
  onHoverField,
  onSelectField,
  registerDocAnchor,
  onSwitchToOriginal,
  darkSurface = false,
}: StandardizedInvoiceViewProps) {
  const { locale, bi } = useI18n();
  const [copiedJson, setCopiedJson] = useState(false);

  const ext = extractedFields ?? {};
  const populatedCount = useMemo(() => countPopulatedCoreFields(ext), [ext]);
  const isComplete = populatedCount === 8;
  const resolvedSellerName = (sellerName || vendorName || '').trim() || bi('Chưa đọc được', 'Unread');
  const resolvedBuyerName = (buyerName || organizationName || '').trim() || '—';
  const issueDateLabel = ext.issueDate ? formatDateVi(ext.issueDate, locale) : '';

  const structuredPayload = useMemo(
    () => ({
      source: 'verune_ocr_ai_reconstruction',
      disclaimer: 'Bản tái lập từ OCR/AI — Không thay thế chứng từ gốc theo NĐ123/TT78',
      filename,
      templateCode: templateCode ?? '1',
      invoiceSeries: ext.invoiceSeries ?? '',
      invoiceNumber: ext.invoiceNumber ?? '',
      issueDate: ext.issueDate ?? '',
      issueDateFormatted: issueDateLabel || null,
      taxAuthorityCode: taxAuthorityCode ?? null,
      seller: {
        name: sellerName || vendorName || '',
        taxCode: ext.sellerTaxCode ?? '',
        bankAccount: sellerBankAccount ?? null,
        bankName: sellerBankName ?? null,
      },
      buyer: {
        name: buyerName || organizationName || '',
        taxCode: ext.buyerTaxCode ?? '',
      },
      totals: {
        currency: 'VND',
        subtotalVnd: ext.subtotalVnd ?? 0,
        discountVnd,
        feeVnd,
        vatAmountVnd: ext.vatAmountVnd ?? 0,
        totalVnd: ext.totalVnd ?? 0,
      },
      lineItems,
      fieldConfidences,
    }),
    [
      buyerName,
      discountVnd,
      ext.buyerTaxCode,
      ext.invoiceNumber,
      ext.invoiceSeries,
      ext.issueDate,
      ext.sellerTaxCode,
      ext.subtotalVnd,
      ext.totalVnd,
      ext.vatAmountVnd,
      feeVnd,
      fieldConfidences,
      filename,
      issueDateLabel,
      lineItems,
      organizationName,
      sellerBankAccount,
      sellerBankName,
      sellerName,
      taxAuthorityCode,
      templateCode,
      vendorName,
    ],
  );

  const handleCopyJson = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(structuredPayload, null, 2));
      setCopiedJson(true);
      window.setTimeout(() => setCopiedJson(false), 1800);
    } catch {
      // Clipboard API unavailable in restricted headless contexts
    }
  };

  const handlePrintA4 = () => {
    const popup = window.open('', '_blank', 'width=900,height=1050');
    if (!popup) return;
    const rowsHtml =
      lineItems.length > 0
        ? lineItems
            .map(
              it => `<tr>
                <td style="text-align:center">${it.lineNo}</td>
                <td>${escapeHtml(it.description)}</td>
                <td style="text-align:center">${escapeHtml(it.unit)}</td>
                <td style="text-align:right">${it.quantity}</td>
                <td style="text-align:right">${formatVnd(it.unitPriceVnd, locale)}</td>
                <td style="text-align:right">${it.vatRate}%</td>
                <td style="text-align:right;font-weight:600">${formatVnd(it.lineTotalVnd, locale)}</td>
              </tr>`,
            )
            .join('')
        : `<tr>
            <td style="text-align:center">1</td>
            <td>Tổng hợp theo chứng từ gốc (chưa tách dòng chi tiết)</td>
            <td style="text-align:center">Gói</td>
            <td style="text-align:right">1</td>
            <td style="text-align:right">${formatVnd(ext.subtotalVnd ?? 0, locale)}</td>
            <td style="text-align:right">—</td>
            <td style="text-align:right;font-weight:600">${formatVnd(ext.subtotalVnd ?? 0, locale)}</td>
          </tr>`;

    popup.document.write(`<!doctype html>
<html lang="vi"><head><meta charset="utf-8"/>
<title>Bản tái lập NĐ123 — ${escapeHtml(filename)}</title>
<style>
  @page { size: A4; margin: 16mm; }
  body { font-family: "Segoe UI", Arial, sans-serif; color: #111827; background: #fff; margin: 0; position: relative; font-size: 13px; }
  .wm { position: fixed; top: 44%; left: 50%; transform: translate(-50%, -50%) rotate(-30deg); font-size: 28px; font-weight: 800; color: rgba(185,28,28,0.09); white-space: nowrap; pointer-events: none; z-index: 0; letter-spacing: 0.06em; }
  .sheet { position: relative; z-index: 1; border: 1.5px solid #0B2545; padding: 20px 24px; }
  .notice { background: #FEF2F2; border: 1px solid #FCA5A5; color: #991B1B; padding: 8px 12px; font-size: 12px; font-weight: 600; margin-bottom: 16px; }
  .hdr { display: flex; justify-content: space-between; border-bottom: 2px solid #0B2545; padding-bottom: 12px; margin-bottom: 14px; }
  .title { font-size: 19px; font-weight: 800; color: #0B2545; margin: 0 0 4px; }
  .meta { font-family: Consolas, monospace; font-size: 12px; line-height: 1.6; }
  .grid { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 16px; }
  .box { border: 1px solid #CBD5E1; padding: 10px 12px; }
  .lbl { font-size: 11px; font-weight: 700; color: #475569; text-transform: uppercase; margin-bottom: 4px; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 16px; font-size: 12px; }
  th, td { border: 1px solid #CBD5E1; padding: 7px 8px; }
  th { background: #F1F5F9; color: #0B2545; font-weight: 700; }
  .totals { width: 320px; margin-left: auto; font-size: 13px; }
  .totals div { display: flex; justify-content: space-between; padding: 4px 0; }
  .grand { border-top: 2px solid #0B2545; margin-top: 4px; padding-top: 6px; font-weight: 800; color: #0B2545; font-size: 15px; }
  .foot { margin-top: 22px; font-size: 11px; color: #64748B; display: flex; justify-content: space-between; }
</style></head>
<body>
  <div class="wm">BẢN TÁI LẬP OCR/AI — KHÔNG THAY THẾ CHỨNG TỪ GỐC</div>
  <div class="sheet">
    <div class="notice">LƯU Ý PHÁP LÝ: Đây là bản tái lập chuẩn hóa NĐ123 từ dữ liệu trích xuất OCR/AI (${populatedCount}/8 trường). Chỉ dùng cho mục đích đối chiếu nội bộ — không thay thế hóa đơn điện tử gốc.</div>
    <div class="hdr">
      <div>
        <h1 class="title">HÓA ĐƠN GIÁ TRỊ GIA TĂNG (BẢN TÁI LẬP NĐ123)</h1>
        <div>Ngày lập: <strong>${escapeHtml(issueDateLabel || 'Chưa đọc được')}</strong></div>
      </div>
      <div class="meta">
        <div>Mẫu số: <strong>${escapeHtml(templateCode || '1')}</strong></div>
        <div>Ký hiệu: <strong>${escapeHtml(ext.invoiceSeries || 'Chưa đọc được')}</strong></div>
        <div>Số HĐ: <strong>${escapeHtml(ext.invoiceNumber || 'Chưa đọc được')}</strong></div>
      </div>
    </div>
    <div class="grid">
      <div class="box">
        <div class="lbl">Đơn vị bán hàng (NBan)</div>
        <div><strong>${escapeHtml(resolvedSellerName)}</strong></div>
        <div class="meta">MST: ${escapeHtml(ext.sellerTaxCode || 'Chưa đọc được')}</div>
        ${sellerBankAccount ? `<div class="meta">STK: ${escapeHtml(sellerBankAccount)}${sellerBankName ? ` · ${escapeHtml(sellerBankName)}` : ''}</div>` : ''}
      </div>
      <div class="box">
        <div class="lbl">Đơn vị mua hàng (NMua)</div>
        <div><strong>${escapeHtml(resolvedBuyerName)}</strong></div>
        <div class="meta">MST: ${escapeHtml(ext.buyerTaxCode || 'Chưa đọc được')}</div>
        ${taxAuthorityCode ? `<div class="meta">MCCQT: ${escapeHtml(taxAuthorityCode)}</div>` : ''}
      </div>
    </div>
    <table>
      <thead><tr><th>#</th><th>Tên hàng hóa / dịch vụ</th><th>ĐVT</th><th>SL</th><th>Đơn giá</th><th>VAT</th><th>Thành tiền</th></tr></thead>
      <tbody>${rowsHtml}</tbody>
    </table>
    <div class="totals">
      <div><span>Cộng tiền hàng:</span><strong class="meta">${formatVnd(ext.subtotalVnd ?? 0, locale)}</strong></div>
      ${discountVnd ? `<div><span>Chiết khấu:</span><strong class="meta">-${formatVnd(discountVnd, locale)}</strong></div>` : ''}
      ${feeVnd ? `<div><span>Phí khác:</span><strong class="meta">+${formatVnd(feeVnd, locale)}</strong></div>` : ''}
      <div><span>Tiền thuế GTGT:</span><strong class="meta">${formatVnd(ext.vatAmountVnd ?? 0, locale)}</strong></div>
      <div class="grand"><span>Tổng thanh toán:</span><span class="meta">${formatVnd(ext.totalVnd ?? 0, locale)}</span></div>
    </div>
    <div class="foot">
      <span>Tệp chứng từ gốc: ${escapeHtml(filename)}</span>
      <span>Xuất bởi Verune AP Reconciliation · ${formatDateVi(new Date().toISOString(), locale)}</span>
    </div>
  </div>
</body></html>`);
    popup.document.close();
    popup.focus();
    window.setTimeout(() => popup.print(), 250);
  };

  return (
    <div
      data-testid="standardized-invoice-view"
      className={cn(
        'space-y-3.5 rounded-xl border p-3.5 text-xs sm:p-4',
        darkSurface
          ? 'border-white/14 bg-[#07161a] text-[#eef6f8]'
          : 'border-border bg-card text-foreground shadow-xs',
      )}
    >
      {/* Legal Disclaimer Banner + Status Pill */}
      <div
        className={cn(
          'flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-[11.5px]',
          darkSurface
            ? 'border-[#d3b77a]/35 bg-[#3c2d17]/40 text-[#f4dfc0]'
            : 'border-amber/35 bg-amber-soft/55 text-amber',
        )}
      >
        <div className="flex min-w-0 items-center gap-1.5 font-medium">
          <ShieldAlert className="size-3.5 shrink-0" aria-hidden="true" />
          <span>
            {bi(
              'Bản tái lập từ OCR/AI · Không thay thế chứng từ gốc',
              'OCR/AI Reconstructed View · Not a legal substitute for original',
            )}
          </span>
        </div>
        <Badge
          variant={isComplete ? 'success' : 'chestnut'}
          className="shrink-0 font-mono text-[10.5px]"
        >
          {isComplete
            ? bi('Đầy đủ (8/8 trường)', 'Complete (8/8 fields)')
            : bi(`Tái lập một phần (${populatedCount}/8 trường)`, `Partial (${populatedCount}/8 fields)`)}
        </Badge>
      </div>

      {/* Decree 123 Formal Header */}
      <div
        className={cn(
          'flex flex-wrap items-start justify-between gap-3 border-b pb-3',
          darkSurface ? 'border-white/12' : 'border-border',
        )}
      >
        <div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wider text-primary uppercase">
            <FileCheck2 className="size-3.5" aria-hidden="true" />
            <span>
              {templateCode === '2'
                ? bi('HÓA ĐƠN BÁN HÀNG (TÁI LẬP NĐ123)', 'SALES INVOICE (RECONSTRUCTED)')
                : bi('HÓA ĐƠN GIÁ TRỊ GIA TĂNG (TÁI LẬP NĐ123)', 'VAT INVOICE (RECONSTRUCTED DECREE 123)')}
            </span>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[12px]">
            <span className="text-muted-foreground">{bi('Ký hiệu:', 'Series:')}</span>
            <ReconstructedAnchor
              fieldKey="invoiceSeries"
              value={ext.invoiceSeries ?? ''}
              missing={!String(ext.invoiceSeries ?? '').trim()}
              confidence={fieldConfidences.invoiceSeries}
              tone={fieldTones?.invoiceSeries}
              activeField={activeField}
              onHoverField={onHoverField}
              onSelectField={onSelectField}
              registerDocAnchor={registerDocAnchor}
              onSwitchToOriginal={onSwitchToOriginal}
              darkSurface={darkSurface}
              className="font-semibold"
            />
            <span className="text-muted-foreground">· {bi('Số:', 'No.:')}</span>
            <ReconstructedAnchor
              fieldKey="invoiceNumber"
              value={ext.invoiceNumber ?? ''}
              missing={!String(ext.invoiceNumber ?? '').trim()}
              confidence={fieldConfidences.invoiceNumber}
              tone={fieldTones?.invoiceNumber}
              activeField={activeField}
              onHoverField={onHoverField}
              onSelectField={onSelectField}
              registerDocAnchor={registerDocAnchor}
              onSwitchToOriginal={onSwitchToOriginal}
              darkSurface={darkSurface}
              className="font-semibold"
            />
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-muted-foreground">
            <span>{bi('Ngày lập:', 'Issue Date:')}</span>
            <ReconstructedAnchor
              fieldKey="issueDate"
              value={issueDateLabel}
              missing={!issueDateLabel}
              confidence={fieldConfidences.issueDate}
              tone={fieldTones?.issueDate}
              activeField={activeField}
              onHoverField={onHoverField}
              onSelectField={onSelectField}
              registerDocAnchor={registerDocAnchor}
              onSwitchToOriginal={onSwitchToOriginal}
              darkSurface={darkSurface}
            />
          </div>
        </div>

        {/* Action Buttons */}
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={handlePrintA4}
            className={cn(
              'h-8 px-2.5 text-[11.5px]',
              darkSurface && 'border-white/20 bg-white/[0.05] text-[#e6f4f7] hover:bg-white/12 hover:text-white',
            )}
          >
            <Printer className="size-3.5" aria-hidden="true" />
            <span>{bi('In / Lưu PDF', 'Print / PDF')}</span>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleCopyJson()}
            className={cn(
              'h-8 px-2.5 text-[11.5px]',
              darkSurface && 'border-white/20 bg-white/[0.05] text-[#e6f4f7] hover:bg-white/12 hover:text-white',
            )}
          >
            {copiedJson ? (
              <Check className="size-3.5 text-emerald" aria-hidden="true" />
            ) : (
              <Copy className="size-3.5" aria-hidden="true" />
            )}
            <span>
              {copiedJson
                ? bi('Đã chép JSON', 'Copied')
                : bi('Sao chép JSON NĐ123', 'Copy NĐ123 JSON')}
            </span>
          </Button>
        </div>
      </div>

      {/* Seller / Buyer Cards */}
      <div className="grid gap-2.5 sm:grid-cols-2">
        <div
          className={cn(
            'rounded-lg border p-2.5',
            darkSurface ? 'border-white/10 bg-white/[0.03]' : 'border-border/80 bg-muted/25',
          )}
        >
          <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">
            {bi('Đơn vị bán hàng (NBan)', 'Seller (NBan)')}
          </div>
          <div className="mt-1 font-semibold">{resolvedSellerName}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[11.5px] text-muted-foreground">
            <span>MST:</span>
            <ReconstructedAnchor
              fieldKey="sellerTaxCode"
              value={ext.sellerTaxCode ?? ''}
              missing={!String(ext.sellerTaxCode ?? '').trim()}
              confidence={fieldConfidences.sellerTaxCode}
              tone={fieldTones?.sellerTaxCode}
              activeField={activeField}
              onHoverField={onHoverField}
              onSelectField={onSelectField}
              registerDocAnchor={registerDocAnchor}
              onSwitchToOriginal={onSwitchToOriginal}
              darkSurface={darkSurface}
            />
          </div>
          {sellerBankAccount && (
            <div className="mt-1 font-mono text-[11px] text-muted-foreground">
              STK: {sellerBankAccount}
              {sellerBankName ? ` · ${sellerBankName}` : ''}
            </div>
          )}
        </div>

        <div
          className={cn(
            'rounded-lg border p-2.5',
            darkSurface ? 'border-white/10 bg-white/[0.03]' : 'border-border/80 bg-muted/25',
          )}
        >
          <div className="text-[10.5px] font-semibold text-muted-foreground uppercase">
            {bi('Đơn vị mua hàng (NMua)', 'Buyer (NMua)')}
          </div>
          <div className="mt-1 font-semibold">{resolvedBuyerName}</div>
          <div className="mt-1 flex flex-wrap items-center gap-1 text-[11.5px] text-muted-foreground">
            <span>MST:</span>
            <ReconstructedAnchor
              fieldKey="buyerTaxCode"
              value={ext.buyerTaxCode ?? ''}
              missing={!String(ext.buyerTaxCode ?? '').trim()}
              confidence={fieldConfidences.buyerTaxCode}
              tone={fieldTones?.buyerTaxCode}
              activeField={activeField}
              onHoverField={onHoverField}
              onSelectField={onSelectField}
              registerDocAnchor={registerDocAnchor}
              onSwitchToOriginal={onSwitchToOriginal}
              darkSurface={darkSurface}
            />
          </div>
          {taxAuthorityCode && (
            <div className="mt-1 break-all font-mono text-[11px] text-muted-foreground">
              MCCQT: <span>{taxAuthorityCode}</span>
            </div>
          )}
        </div>
      </div>

      {/* Line Items Table (or clean summary row fallback) */}
      <div
        className={cn(
          'overflow-x-auto rounded-lg border',
          darkSurface ? 'border-white/12' : 'border-border',
        )}
      >
        <table className="w-full border-collapse text-left text-[12px]">
          <thead>
            <tr
              className={cn(
                'border-b text-[11px] text-muted-foreground',
                darkSurface ? 'border-white/12 bg-white/[0.05]' : 'border-border bg-muted/40',
              )}
            >
              <th className="px-2.5 py-2 font-medium">#</th>
              <th className="px-2.5 py-2 font-medium">{bi('Hàng hóa / Dịch vụ', 'Description')}</th>
              <th className="px-2.5 py-2 text-right font-medium">{bi('SL', 'Qty')}</th>
              <th className="px-2.5 py-2 text-right font-medium">{bi('Đơn giá', 'Unit Price')}</th>
              <th className="px-2.5 py-2 text-right font-medium">VAT</th>
              <th className="px-2.5 py-2 text-right font-medium">{bi('Thành tiền', 'Line Total')}</th>
            </tr>
          </thead>
          <tbody className={cn('divide-y', darkSurface ? 'divide-white/10' : 'divide-border')}>
            {lineItems.length > 0 ? (
              lineItems.map(item => (
                <tr key={item.lineNo}>
                  <td className="px-2.5 py-2 font-mono text-muted-foreground">{item.lineNo}</td>
                  <td className="px-2.5 py-2 font-medium">{item.description}</td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums">
                    {item.quantity} {item.unit}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums">
                    {formatVnd(item.unitPriceVnd, locale)}
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono tabular-nums text-muted-foreground">
                    {item.vatRate}%
                  </td>
                  <td className="whitespace-nowrap px-2.5 py-2 text-right font-mono font-semibold tabular-nums">
                    {formatVnd(item.lineTotalVnd, locale)}
                  </td>
                </tr>
              ))
            ) : (
              <tr className={darkSurface ? 'bg-white/[0.02]' : 'bg-muted/15'}>
                <td className="px-2.5 py-2.5 font-mono text-muted-foreground">1</td>
                <td className="px-2.5 py-2.5 text-muted-foreground italic">
                  {bi(
                    'Tổng hợp theo chứng từ gốc (chưa tách dòng chi tiết)',
                    'Summary per source document (line items not split)',
                  )}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2.5 text-right font-mono tabular-nums">1</td>
                <td className="whitespace-nowrap px-2.5 py-2.5 text-right font-mono tabular-nums">
                  {formatVnd(ext.subtotalVnd ?? 0, locale)}
                </td>
                <td className="whitespace-nowrap px-2.5 py-2.5 text-right font-mono text-muted-foreground">—</td>
                <td className="whitespace-nowrap px-2.5 py-2.5 text-right font-mono font-semibold tabular-nums">
                  {formatVnd(ext.subtotalVnd ?? 0, locale)}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Totals */}
      <div
        className={cn(
          'flex flex-col items-end gap-1.5 border-t pt-3 text-[12.5px] tabular-nums',
          darkSurface ? 'border-white/12' : 'border-border',
        )}
      >
        <div className="flex w-full items-center justify-between text-muted-foreground sm:max-w-[320px]">
          <span>{bi('Cộng tiền hàng:', 'Subtotal:')}</span>
          <ReconstructedAnchor
            fieldKey="subtotalVnd"
            value={formatVnd(ext.subtotalVnd ?? 0, locale)}
            missing={!(typeof ext.subtotalVnd === 'number' && ext.subtotalVnd > 0)}
            confidence={fieldConfidences.subtotalVnd}
            tone={fieldTones?.subtotalVnd}
            activeField={activeField}
            onHoverField={onHoverField}
            onSelectField={onSelectField}
            registerDocAnchor={registerDocAnchor}
            onSwitchToOriginal={onSwitchToOriginal}
            darkSurface={darkSurface}
          />
        </div>
        <div className="flex w-full items-center justify-between text-muted-foreground sm:max-w-[320px]">
          <span>{bi('Tiền thuế GTGT:', 'VAT Amount:')}</span>
          <ReconstructedAnchor
            fieldKey="vatAmountVnd"
            value={formatVnd(ext.vatAmountVnd ?? 0, locale)}
            missing={typeof ext.vatAmountVnd !== 'number'}
            confidence={fieldConfidences.vatAmountVnd}
            tone={fieldTones?.vatAmountVnd}
            activeField={activeField}
            onHoverField={onHoverField}
            onSelectField={onSelectField}
            registerDocAnchor={registerDocAnchor}
            onSwitchToOriginal={onSwitchToOriginal}
            darkSurface={darkSurface}
          />
        </div>
        <div
          className={cn(
            'flex w-full items-center justify-between border-t pt-1.5 text-[13.5px] font-bold text-primary sm:max-w-[320px]',
            darkSurface ? 'border-white/12' : 'border-border',
          )}
        >
          <span>{bi('Tổng thanh toán:', 'Grand Total:')}</span>
          <ReconstructedAnchor
            fieldKey="totalVnd"
            value={formatVnd(ext.totalVnd ?? 0, locale)}
            missing={!(typeof ext.totalVnd === 'number' && ext.totalVnd > 0)}
            confidence={fieldConfidences.totalVnd}
            tone={fieldTones?.totalVnd}
            activeField={activeField}
            onHoverField={onHoverField}
            onSelectField={onSelectField}
            registerDocAnchor={registerDocAnchor}
            onSwitchToOriginal={onSwitchToOriginal}
            darkSurface={darkSurface}
            className="font-bold text-primary"
          />
        </div>
      </div>

      {!isComplete && (
        <div className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <AlertTriangle className="size-3 text-amber" aria-hidden="true" />
          <span>
            {bi(
              'Bấm vào trường "Chưa đọc được" để nhập tay hoặc quay lại bản gốc đối chiếu.',
              'Click any "Unread" field to edit manually or return to the original scan.',
            )}
          </span>
        </div>
      )}
    </div>
  );
}
