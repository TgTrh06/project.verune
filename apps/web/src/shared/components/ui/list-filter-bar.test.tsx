import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import {
  classifyDueState,
  formatAmountRangeLabel,
  formatDateRangeLabel,
  getDateRangePreset,
  matchesAmountRange,
  matchesDateRange,
} from '../../lib/listFilters';
import { ActiveFilterChips, ListFilterPanel } from './list-filter-bar';

describe('listFilters helpers', () => {
  it('matches date ranges inclusively for ISO dates and timestamps', () => {
    expect(matchesDateRange('2026-05-15', '2026-05-01', '2026-05-31')).toBe(true);
    expect(matchesDateRange('2026-05-01T00:00:00+07:00', '2026-05-01', '2026-05-01')).toBe(true);
    expect(matchesDateRange('2026-04-30', '2026-05-01', '2026-05-31')).toBe(false);
    expect(matchesDateRange('2026-06-01', '2026-05-01', '2026-05-31')).toBe(false);
    expect(matchesDateRange(null, '2026-05-01', '')).toBe(false);
    expect(matchesDateRange(null, '', '')).toBe(true);
  });

  it('matches VND amount ranges accurately', () => {
    expect(matchesAmountRange(10_000_000, '5000000', '20000000')).toBe(true);
    expect(matchesAmountRange(4_999_999, '5000000', '')).toBe(false);
    expect(matchesAmountRange(25_000_000, '', '20000000')).toBe(false);
    expect(matchesAmountRange(null, '1000', '')).toBe(false);
    expect(matchesAmountRange(null, '', '')).toBe(true);
  });

  it('classifies due states relative to Vietnam today', () => {
    expect(classifyDueState(null, false, '2026-05-15')).toBe('none');
    expect(classifyDueState('2026-05-10', true, '2026-05-15')).toBe('upcoming');
    expect(classifyDueState('2026-05-14', false, '2026-05-15')).toBe('overdue');
    expect(classifyDueState('2026-05-15', false, '2026-05-15')).toBe('due_soon');
    expect(classifyDueState('2026-05-22', false, '2026-05-15')).toBe('due_soon');
    expect(classifyDueState('2026-05-23', false, '2026-05-15')).toBe('upcoming');
  });

  it('formats range labels and presets consistently in dd/mm/yyyy', () => {
    expect(formatAmountRangeLabel('5000000', '20000000', 'vi')).toBe('5 triệu – 20 triệu');
    expect(formatAmountRangeLabel('100000000', '', 'vi')).toBe('≥ 100 triệu');
    expect(formatDateRangeLabel('2026-05-01', '2026-05-31', 'vi')).toBe('01/05/2026 – 31/05/2026');
    const monthPreset = getDateRangePreset('thisMonth');
    expect(monthPreset.from).toMatch(/^\d{4}-\d{2}-01$/);
    expect(monthPreset.to).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(monthPreset.from <= monthPreset.to).toBe(true);
  });
});

describe('ListFilterPanel & ActiveFilterChips SSR rendering', () => {
  it('renders filter badge when activeCount > 0 and omits it when 0', () => {
    const emptyHtml = renderToStaticMarkup(
      <ListFilterPanel activeCount={0} onResetAll={vi.fn()}>
        <div>Controls</div>
      </ListFilterPanel>,
    );
    expect(emptyHtml).toContain('data-testid="list-filter-trigger"');
    expect(emptyHtml).not.toContain('data-testid="list-filter-badge"');

    const activeHtml = renderToStaticMarkup(
      <ListFilterPanel activeCount={3} onResetAll={vi.fn()}>
        <div>Controls</div>
      </ListFilterPanel>,
    );
    expect(activeHtml).toContain('data-testid="list-filter-badge"');
    expect(activeHtml).toContain('>3<');
  });

  it('renders nothing for empty chips and displays chips + clear-all when populated', () => {
    const emptyHtml = renderToStaticMarkup(
      <ActiveFilterChips chips={[]} onClearAll={vi.fn()} />,
    );
    expect(emptyHtml).toBe('');

    const html = renderToStaticMarkup(
      <ActiveFilterChips
        chips={[
          { key: 'vendor', label: 'NCC: Minh An', onRemove: vi.fn() },
          { key: 'amount', label: '5 triệu – 20 triệu', onRemove: vi.fn() },
        ]}
        onClearAll={vi.fn()}
      />,
    );
    expect(html).toContain('data-testid="active-filter-chips"');
    expect(html).toContain('data-testid="filter-chip-vendor"');
    expect(html).toContain('NCC: Minh An');
    expect(html).toContain('data-testid="filter-clear-all"');
  });
});
