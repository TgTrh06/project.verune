import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import type { DemoSampleDescriptor } from '@verune/contracts';
import { SampleLibraryModal } from './SampleLibraryModal';
import { getDemoSampleCopy } from '../../shared/i18n';

const mockSamples: DemoSampleDescriptor[] = [
  {
    id: 'SAMPLE_EDU_KCT_B2B_XML',
    titleVi: 'Đào tạo B2B — XML v2.1.0 KCT chuẩn',
    subtitleVi: 'Đủ 2 chữ ký số NBan + CQT.',
    titleEn: 'B2B Training — Clean KCT XML v2.1.0',
    subtitleEn: 'Includes dual NBan + CQT signatures.',
    category: 'clean',
    filename: 'EDU-2026-0006-kct-b2b.xml',
    mimeType: 'application/xml',
    expectedSubtotalVnd: 12_000_000,
    expectedVatVnd: 0,
    expectedTotalVnd: 12_000_000,
    vendorTaxCode: '0109123458',
    buyerTaxCode: '0101245486',
    featured: false,
    format: 'xml',
    group: 'xml_nd123',
    difficulty: 'standard',
    tags: ['NĐ123 v2.1.0', 'KCT'],
    fileSizeBytes: 2048,
    invoiceNumber: '00000006',
    invoiceSeries: '1C26TMT',
    issueDate: '2026-05-21',
  },
];

describe('SampleLibraryModal & DemoSampleCopy', () => {
  it('prefers explicit English descriptor fields when locale is en', () => {
    const en = getDemoSampleCopy(mockSamples[0], 'en');
    expect(en.title).toBe('B2B Training — Clean KCT XML v2.1.0');
    expect(en.subtitle).toBe('Includes dual NBan + CQT signatures.');

    const viCopy = getDemoSampleCopy(mockSamples[0], 'vi');
    expect(viCopy.title).toBe('Đào tạo B2B — XML v2.1.0 KCT chuẩn');
  });

  it('safely renders null during SSR when document is undefined', () => {
    const html = renderToStaticMarkup(
      <SampleLibraryModal
        open={true}
        samples={mockSamples}
        onClose={vi.fn()}
        onEvaluateSample={vi.fn()}
      />,
    );
    expect(html).toBe('');
  });
});
