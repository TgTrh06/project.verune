import type { OcrBoundingBox } from '@verune/contracts';

export type ScanFieldKey =
  | 'invoiceNumber'
  | 'invoiceSeries'
  | 'issueDate'
  | 'sellerTaxCode'
  | 'buyerTaxCode'
  | 'subtotalVnd'
  | 'vatAmountVnd'
  | 'totalVnd';

export type ScanFieldTone = 'ok' | 'lowConf' | 'mismatch' | 'edited';

export interface ScanFieldMeta {
  key: ScanFieldKey;
  labelVi: string;
  labelEn: string;
}

export const SCAN_CORE_FIELDS: readonly ScanFieldMeta[] = [
  { key: 'invoiceNumber', labelVi: 'Số hóa đơn', labelEn: 'Invoice No.' },
  { key: 'invoiceSeries', labelVi: 'Ký hiệu', labelEn: 'Series' },
  { key: 'issueDate', labelVi: 'Ngày lập', labelEn: 'Issue Date' },
  { key: 'sellerTaxCode', labelVi: 'MST bên bán', labelEn: 'Seller Tax ID' },
  { key: 'buyerTaxCode', labelVi: 'MST bên mua', labelEn: 'Buyer Tax ID' },
  { key: 'subtotalVnd', labelVi: 'Tiền trước thuế', labelEn: 'Subtotal' },
  { key: 'vatAmountVnd', labelVi: 'Thuế GTGT', labelEn: 'VAT Amount' },
  { key: 'totalVnd', labelVi: 'Tổng thanh toán', labelEn: 'Grand Total' },
] as const;

export const SCAN_FIELD_LABEL_MAP = new Map<string, ScanFieldMeta>(
  SCAN_CORE_FIELDS.map(f => [f.key, f]),
);

export const SCAN_TONE_COLORS: Record<
  ScanFieldTone,
  { stroke: string; fill: string; ring: string; pillBg: string; dot: string }
> = {
  ok: {
    stroke: '#2ec4d6',
    fill: 'rgba(46, 196, 214, 0.16)',
    ring: 'border-[#2ec4d6] bg-[#2ec4d6]/16',
    pillBg: 'bg-[#08242a] text-[#9ff2fb] border-[#2ec4d6]/70',
    dot: '#2ec4d6',
  },
  lowConf: {
    stroke: '#f59e0b',
    fill: 'rgba(245, 158, 11, 0.18)',
    ring: 'border-[#f59e0b] bg-[#f59e0b]/18',
    pillBg: 'bg-[#2f2008] text-[#fde68a] border-[#f59e0b]/75',
    dot: '#f59e0b',
  },
  mismatch: {
    stroke: '#f43f5e',
    fill: 'rgba(244, 63, 94, 0.18)',
    ring: 'border-[#f43f5e] bg-[#f43f5e]/18',
    pillBg: 'bg-[#360f19] text-[#fecdd3] border-[#f43f5e]/75',
    dot: '#f43f5e',
  },
  edited: {
    stroke: '#14b8a6',
    fill: 'rgba(20, 184, 166, 0.16)',
    ring: 'border-[#14b8a6] bg-[#14b8a6]/16',
    pillBg: 'bg-[#072622] text-[#99f6e4] border-[#14b8a6]/70',
    dot: '#14b8a6',
  },
};

/**
 * Selects the best single overlay bounding box per core invoice field for a given page.
 * Prefers `unique` over `ambiguous` and `measured` over `synthetic`.
 */
export function selectDisplayBoxes(
  boxes: readonly OcrBoundingBox[] | undefined,
  page: number,
): OcrBoundingBox[] {
  if (!boxes || boxes.length === 0) return [];
  const bestByField = new Map<string, { score: number; box: OcrBoundingBox }>();
  for (const box of boxes) {
    if (box.page !== page) continue;
    if (!SCAN_FIELD_LABEL_MAP.has(box.fieldKey)) continue;
    const mappingScore = box.mapping === 'unique' ? 20 : box.mapping === 'ambiguous' ? 5 : 0;
    const sourceScore = box.source === 'measured' ? 10 : box.source === 'synthetic' ? 2 : 0;
    const score = mappingScore + sourceScore + box.confidence;
    const prev = bestByField.get(box.fieldKey);
    if (!prev || score > prev.score) {
      bestByField.set(box.fieldKey, { score, box });
    }
  }
  return Array.from(bestByField.values()).map(item => item.box);
}

/**
 * Rotates a normalized [0..1] top-left box clockwise by 0/90/180/270 degrees.
 */
export function transformNormalizedBox(
  bbox: readonly [number, number, number, number],
  rotationDeg: number,
): { leftPct: number; topPct: number; widthPct: number; heightPct: number } {
  const [x, y, w, h] = bbox;
  const rot = ((rotationDeg % 360) + 360) % 360;
  let rx = x;
  let ry = y;
  let rw = w;
  let rh = h;
  if (rot === 90) {
    rx = 1 - (y + h);
    ry = x;
    rw = h;
    rh = w;
  } else if (rot === 180) {
    rx = 1 - (x + w);
    ry = 1 - (y + h);
    rw = w;
    rh = h;
  } else if (rot === 270) {
    rx = y;
    ry = 1 - (x + w);
    rw = h;
    rh = w;
  }
  return {
    leftPct: Math.max(0, Math.min(100, rx * 100)),
    topPct: Math.max(0, Math.min(100, ry * 100)),
    widthPct: Math.max(0.5, Math.min(100, rw * 100)),
    heightPct: Math.max(0.8, Math.min(100, rh * 100)),
  };
}
