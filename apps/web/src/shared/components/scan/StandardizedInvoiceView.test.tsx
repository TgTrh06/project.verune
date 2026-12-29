import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StandardizedInvoiceView } from './StandardizedInvoiceView';

describe('StandardizedInvoiceView', () => {
  it('renders legal disclaimer, partial counter, dd/mm/yyyy date, fallback line item, and action buttons', () => {
    const html = renderToStaticMarkup(
      <StandardizedInvoiceView
        filename="inv-scan-03-crease-contrast.pdf"
        extractedFields={{
          invoiceNumber: '00008801',
          invoiceSeries: '1C26TVR',
          issueDate: '2026-12-23',
          sellerTaxCode: '0312456782',
          buyerTaxCode: '',
          subtotalVnd: 10000000,
          vatAmountVnd: 1000000,
          totalVnd: 11000000,
        }}
        fieldConfidences={{
          invoiceNumber: 0.9,
          invoiceSeries: 0.88,
          issueDate: 0.9,
          sellerTaxCode: 0.86,
          subtotalVnd: 0.82,
          vatAmountVnd: 0.82,
          totalVnd: 0.88,
        }}
        lineItems={[]}
        darkSurface
      />,
    );

    expect(html).toContain('Không thay thế chứng từ gốc');
    expect(html).toContain('7/8');
    expect(html).toContain('23/12/2026');
    expect(html).toContain('Chưa đọc được');
    expect(html).toContain('Tổng hợp theo chứng từ gốc');
    expect(html).toContain('In / Lưu PDF');
    expect(html).toContain('Sao chép JSON NĐ123');
  });
});
