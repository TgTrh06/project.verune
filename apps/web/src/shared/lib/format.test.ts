import { describe, expect, it } from 'vitest';
import { formatDateTimeVi, formatDateVi } from './format';

describe('system-wide dd/mm/yyyy date formatting', () => {
  it('formats ISO date-only strings as dd/mm/yyyy in both VI and EN without timezone drift', () => {
    expect(formatDateVi('2026-12-23', 'vi')).toBe('23/12/2026');
    expect(formatDateVi('2026-12-23', 'en')).toBe('23/12/2026');
    expect(formatDateVi('2026-01-05', 'en')).toBe('05/01/2026');
    expect(formatDateVi(null, 'vi')).toBe('—');
  });

  it('formats ISO timestamps as HH:mm · dd/mm/yyyy in both VI and EN', () => {
    const sample = new Date(2026, 11, 23, 14, 5, 0).toISOString();
    expect(formatDateTimeVi(sample, 'vi')).toBe('14:05 · 23/12/2026');
    expect(formatDateTimeVi(sample, 'en')).toBe('14:05 · 23/12/2026');
  });
});
