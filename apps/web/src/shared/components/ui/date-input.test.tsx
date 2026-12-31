import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  DateInput,
  formatAutoSlashDate,
  isoToDisplayDate,
  parseDisplayOrIsoDate,
} from './date-input';

describe('DateInput helpers and SSR rendering', () => {
  it('converts ISO YYYY-MM-DD to dd/mm/yyyy display format', () => {
    expect(isoToDisplayDate('2026-05-21')).toBe('21/05/2026');
    expect(isoToDisplayDate('2026-12-31T10:30:00Z')).toBe('31/12/2026');
    expect(isoToDisplayDate('')).toBe('');
    expect(isoToDisplayDate('invalid')).toBe('');
  });

  it('parses dd/mm/yyyy, d/m/yyyy, dd-mm-yyyy, ISO and validates leap years', () => {
    expect(parseDisplayOrIsoDate('21/05/2026')).toBe('2026-05-21');
    expect(parseDisplayOrIsoDate('5/6/2026')).toBe('2026-06-05');
    expect(parseDisplayOrIsoDate('21-05-2026')).toBe('2026-05-21');
    expect(parseDisplayOrIsoDate('2026-05-21')).toBe('2026-05-21');
    expect(parseDisplayOrIsoDate('29/02/2028')).toBe('2028-02-29'); // leap year
    expect(parseDisplayOrIsoDate('29/02/2026')).toBeNull(); // non-leap year
    expect(parseDisplayOrIsoDate('31/02/2026')).toBeNull();
    expect(parseDisplayOrIsoDate('32/01/2026')).toBeNull();
  });

  it('auto-inserts slashes while typing digits and converts pasted ISO dates', () => {
    expect(formatAutoSlashDate('21')).toBe('21');
    expect(formatAutoSlashDate('2105')).toBe('21/05');
    expect(formatAutoSlashDate('21052026')).toBe('21/05/2026');
    expect(formatAutoSlashDate('2026-05-21')).toBe('21/05/2026');
  });

  it('renders dd/mm/yyyy input with right-aligned calendar trigger', () => {
    const html = renderToStaticMarkup(
      <DateInput id="d-test" data-testid="d-test" value="2026-05-21" onChange={vi.fn()} />,
    );
    expect(html).toContain('placeholder="dd/mm/yyyy"');
    expect(html).toContain('value="21/05/2026"');
    expect(html).toContain('data-testid="d-test-trigger"');
    expect(html).toContain('right-1.5');
    expect(html).toContain('pr-11');
  });
});
