import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLocale, setLocale, useI18n } from './i18n';
import { formatCompactVnd, formatVnd, getRoleLabel } from '../lib/format';

vi.mock('react', async importOriginal => {
  const actual = await importOriginal<typeof import('react')>();
  return {
    ...actual,
    useSyncExternalStore: (_sub: unknown, getSnapshot: () => unknown) => getSnapshot(),
  };
});

describe('i18n locale store and bilingual currency/role formatting', () => {
  afterEach(() => {
    setLocale('vi');
  });

  it('defaults to vi, switches between vi and en, and formats compact VND strictly with ₫ symbol', () => {
    expect(getLocale()).toBe('vi');
    expect(formatCompactVnd(51_700_000)).toBe('51,7 tr ₫');
    expect(formatCompactVnd(1_250_000_000)).toBe('1,25 tỷ ₫');
    expect(formatCompactVnd(0)).toContain('₫');
    expect(formatCompactVnd(51_700_000)).not.toMatch(/tr đ|tỷ đ/);
    expect(getRoleLabel('admin')).toBe('Quản trị viên');

    setLocale('en');
    expect(getLocale()).toBe('en');
    expect(formatCompactVnd(51_700_000)).toBe('51.7M ₫');
    expect(formatCompactVnd(1_250_000_000)).toBe('1.25B ₫');
    expect(formatVnd(13_200_000)).toBe('13,200,000 ₫');
    expect(getRoleLabel('admin')).toBe('Admin');
    expect(getRoleLabel('accountant')).toBe('Accountant');
    expect(getRoleLabel('vendor')).toBe('Vendor');
  });

  it('returns referentially stable singleton objects and bi helpers per locale', () => {
    setLocale('vi');
    const viA = useI18n();
    const viB = useI18n();
    expect(viA).toBe(viB);
    expect(viA.bi).toBe(viB.bi);
    expect(viA.bi('Chào', 'Hello')).toBe('Chào');

    setLocale('en');
    const enA = useI18n();
    const enB = useI18n();
    expect(enA).toBe(enB);
    expect(enA.bi).toBe(enB.bi);
    expect(enA).not.toBe(viA);
    expect(enA.bi('Chào', 'Hello')).toBe('Hello');
  });
});
