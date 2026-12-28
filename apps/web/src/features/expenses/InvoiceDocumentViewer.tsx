import type { ExpenseInvoiceRecord } from '@verune/contracts';
import { expensesApi } from '../../shared/api/expenses';
import {
  DocumentScanViewer,
  type ScanFieldTone,
} from '../../shared/components/scan';

export function InvoiceDocumentViewer({
  expenseId,
  invoice,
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
}: {
  expenseId: string;
  invoice: ExpenseInvoiceRecord;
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
}) {
  const fileUrl = expensesApi.invoiceFileUrl(expenseId, invoice.id);
  const effectiveFields = invoice.editedFields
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
