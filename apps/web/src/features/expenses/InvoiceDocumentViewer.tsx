import type { ExpenseInvoiceRecord, InvoiceExtractedFields } from '@verune/contracts';
import { expensesApi } from '../../shared/api/expenses';
import {
  DocumentScanViewer,
  type ScanFieldTone,
} from '../../shared/components/scan';

export function InvoiceDocumentViewer({
  expenseId,
  invoice,
  liveFields,
  vendorName,
  organizationName,
  activeField,
  pinnedField,
  fieldTones,
  onHoverField,
  onSelectField,
  showOverlays = true,
  onToggleOverlays,
  registerDocAnchor,
  onViewportChange,
  scanNonce,
  onForceDeepScan,
  deepScanning = false,
  extraWarnings,
}: {
  expenseId: string;
  invoice: ExpenseInvoiceRecord;
  liveFields?: Partial<InvoiceExtractedFields> | null;
  vendorName?: string;
  organizationName: string;
  activeField?: string | null;
  pinnedField?: string | null;
  fieldTones?: Record<string, ScanFieldTone>;
  onHoverField?: (fieldKey: string | null) => void;
  onSelectField?: (fieldKey: string) => void;
  showOverlays?: boolean;
  onToggleOverlays?: () => void;
  registerDocAnchor?: (fieldKey: string, el: HTMLElement | null) => void;
  onViewportChange?: () => void;
  scanNonce?: number;
  onForceDeepScan?: () => void;
  deepScanning?: boolean;
  extraWarnings?: string[];
}) {
  const fileUrl = expensesApi.invoiceFileUrl(expenseId, invoice.id);
  const effectiveFields = liveFields
    ? { ...(invoice.extractedFields ?? {}), ...(invoice.editedFields ?? {}), ...liveFields }
    : invoice.editedFields
      ? { ...(invoice.extractedFields ?? {}), ...invoice.editedFields }
      : invoice.extractedFields;

  return (
    <DocumentScanViewer
      filename={invoice.filename}
      mimeType={invoice.mimeType}
      fileUrl={fileUrl}
      loadArrayBuffer={() => expensesApi.fetchInvoiceBuffer(expenseId, invoice.id)}
      loadText={() => expensesApi.fetchInvoiceText(expenseId, invoice.id)}
      extractedFields={effectiveFields}
      sellerName={invoice.sellerName ?? null}
      buyerName={invoice.buyerName ?? null}
      discountVnd={invoice.discountVnd ?? 0}
      feeVnd={invoice.feeVnd ?? 0}
      warnings={extraWarnings ?? invoice.warnings ?? []}
      onForceDeepScan={onForceDeepScan}
      deepScanning={deepScanning}
      templateCode={invoice.templateCode}
      taxAuthorityCode={invoice.taxAuthorityCode}
      sellerBankAccount={invoice.sellerBankAccount}
      sellerBankName={invoice.sellerBankName}
      vendorName={vendorName}
      organizationName={organizationName}
      hasDigitalSignature={invoice.hasDigitalSignature}
      signatureValid={invoice.signatureValid}
      signatureDetails={invoice.signatureDetails}
      lineItems={invoice.lineItems}
      boundingBoxes={invoice.boundingBoxes}
      fieldConfidences={invoice.fieldConfidences}
      fieldTones={fieldTones}
      activeField={activeField}
      pinnedField={pinnedField}
      onHoverField={onHoverField}
      onSelectField={onSelectField}
      showOverlays={showOverlays}
      onToggleOverlays={onToggleOverlays}
      registerDocAnchor={registerDocAnchor}
      onViewportChange={onViewportChange}
      scanNonce={scanNonce}
    />
  );
}
