import type { OcrBoundingBox } from '@verune/contracts';
import { describe, expect, it } from 'vitest';
import { computeBezierPath } from './FieldConnectorOverlay';
import { selectDisplayBoxes, transformNormalizedBox } from './scanFieldConfig';

describe('scanFieldConfig & FieldConnectorOverlay helpers', () => {
  it('selects the best single overlay box per core field preferring unique & measured', () => {
    const boxes: OcrBoundingBox[] = [
      {
        id: 'b1',
        fieldKey: 'totalVnd',
        page: 1,
        text: '100',
        bbox: [0.1, 0.1, 0.2, 0.05],
        confidence: 0.99,
        needsReview: false,
        source: 'measured',
        coordinateSpace: 'normalized-top-left',
        rotation: 0,
        mapping: 'ambiguous',
      },
      {
        id: 'b2',
        fieldKey: 'totalVnd',
        page: 1,
        text: '13,750,000',
        bbox: [0.6, 0.3, 0.2, 0.03],
        confidence: 0.88,
        needsReview: false,
        source: 'measured',
        coordinateSpace: 'normalized-top-left',
        rotation: 0,
        mapping: 'unique',
      },
      {
        id: 'b3',
        fieldKey: 'token',
        page: 1,
        text: 'noise',
        bbox: [0.05, 0.05, 0.05, 0.02],
        confidence: 0.9,
        needsReview: false,
        source: 'measured',
        coordinateSpace: 'normalized-top-left',
        rotation: 0,
        mapping: 'unmapped',
      },
      {
        id: 'b4',
        fieldKey: 'sellerTaxCode',
        page: 2,
        text: '0312456782',
        bbox: [0.2, 0.2, 0.15, 0.03],
        confidence: 0.95,
        needsReview: false,
        source: 'measured',
        coordinateSpace: 'normalized-top-left',
        rotation: 0,
        mapping: 'unique',
      },
    ];

    const page1 = selectDisplayBoxes(boxes, 1);
    expect(page1).toHaveLength(1);
    expect(page1[0].id).toBe('b2');

    const page2 = selectDisplayBoxes(boxes, 2);
    expect(page2).toHaveLength(1);
    expect(page2[0].id).toBe('b4');
  });

  it('rotates normalized boxes accurately across 0/90/180/270 degrees', () => {
    const base: [number, number, number, number] = [0.1, 0.2, 0.3, 0.1];
    expect(transformNormalizedBox(base, 0)).toEqual({
      leftPct: 10,
      topPct: 20,
      widthPct: 30,
      heightPct: 10,
    });
    const r90 = transformNormalizedBox(base, 90);
    expect(Math.round(r90.leftPct)).toBe(70);
    expect(Math.round(r90.topPct)).toBe(10);
    expect(Math.round(r90.widthPct)).toBe(10);
    expect(Math.round(r90.heightPct)).toBe(30);
    const r180 = transformNormalizedBox(base, 180);
    expect(Math.round(r180.leftPct)).toBe(60);
    expect(Math.round(r180.topPct)).toBe(70);
    const r270 = transformNormalizedBox(base, 270);
    expect(Math.round(r270.leftPct)).toBe(20);
    expect(Math.round(r270.topPct)).toBe(60);
  });

  it('produces valid cubic Bezier path strings', () => {
    const d = computeBezierPath(120, 200, 480, 320);
    expect(d.startsWith('M 120.0 200.0 C ')).toBe(true);
    expect(d.endsWith('480.0 320.0')).toBe(true);
  });
});
