import { formatDateVi } from './format';

/** Returns today's date in Vietnam time (UTC+7) as canonical ISO `YYYY-MM-DD`. */
export function todayVnIso(): string {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Shifts an ISO `YYYY-MM-DD` date by `deltaDays` days. */
export function addDaysIso(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.slice(0, 10).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, (d || 1) + deltaDays));
  return dt.toISOString().slice(0, 10);
}

/** Returns start & end ISO dates for common quick presets. */
export function getDateRangePreset(
  preset: 'today' | 'last7' | 'last30' | 'thisMonth' | 'thisQuarter',
): { from: string; to: string } {
  const today = todayVnIso();
  if (preset === 'today') return { from: today, to: today };
  if (preset === 'last7') return { from: addDaysIso(today, -6), to: today };
  if (preset === 'last30') return { from: addDaysIso(today, -29), to: today };
  const [y, m] = today.split('-').map(Number);
  if (preset === 'thisMonth') {
    const from = new Date(Date.UTC(y, m - 1, 1)).toISOString().slice(0, 10);
    const to = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return { from, to };
  }
  const qStartMonth = Math.floor((m - 1) / 3) * 3;
  const from = new Date(Date.UTC(y, qStartMonth, 1)).toISOString().slice(0, 10);
  const to = new Date(Date.UTC(y, qStartMonth + 3, 0)).toISOString().slice(0, 10);
  return { from, to };
}

/** Extracts `YYYY-MM-DD` date key in UTC+7 for timestamps, or preserves plain ISO dates. */
export function toVnDateKey(raw: string | null | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) {
    const prefix = trimmed.slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(prefix) ? prefix : '';
  }
  return new Date(parsed + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

/** Checks whether an ISO date or timestamp falls within `[fromIso, toIso]` (inclusive). */
export function matchesDateRange(
  isoDateOrTimestamp: string | null | undefined,
  fromIso: string,
  toIso: string,
): boolean {
  if (!fromIso && !toIso) return true;
  const key = toVnDateKey(isoDateOrTimestamp);
  if (!key) return false;
  if (fromIso && key < fromIso) return false;
  if (toIso && key > toIso) return false;
  return true;
}

/** Parses user-entered VND numeric string (strips dots, commas, spaces). Returns null if empty/invalid. */
export function parseAmountFilter(raw: string): number | null {
  const cleaned = raw.replace(/[^\d]/g, '');
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

/** Checks whether a VND amount falls within `[minStr, maxStr]` (inclusive). */
export function matchesAmountRange(
  amountVnd: number | null | undefined,
  minStr: string,
  maxStr: string,
): boolean {
  const minVal = parseAmountFilter(minStr);
  const maxVal = parseAmountFilter(maxStr);
  if (minVal === null && maxVal === null) return true;
  if (amountVnd === null || amountVnd === undefined || !Number.isFinite(amountVnd)) return false;
  if (minVal !== null && amountVnd < minVal) return false;
  if (maxVal !== null && amountVnd > maxVal) return false;
  return true;
}

export type DueStateFilter = 'all' | 'overdue' | 'due_soon' | 'upcoming' | 'none';

/** Classifies a due date into overdue, due_soon (0–7 days), upcoming (> 7 days), or none. */
export function classifyDueState(
  dueDate: string | null | undefined,
  completed: boolean,
  todayIso: string = todayVnIso(),
): Exclude<DueStateFilter, 'all'> {
  if (!dueDate) return 'none';
  if (completed) return 'upcoming';
  const key = dueDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return 'none';
  if (key < todayIso) return 'overdue';
  const soonCutoff = addDaysIso(todayIso, 7);
  if (key <= soonCutoff) return 'due_soon';
  return 'upcoming';
}

/** Compact VND label for active filter chips (e.g. `5 triệu`, `1,2 tỷ`). */
export function formatVndCompactShort(vnd: number, locale: 'vi' | 'en' = 'vi'): string {
  if (vnd >= 1_000_000_000) {
    const val = (vnd / 1_000_000_000).toFixed(vnd % 1_000_000_000 === 0 ? 0 : 1);
    return locale === 'en' ? `${val}B` : `${val.replace('.', ',')} tỷ`;
  }
  if (vnd >= 1_000_000) {
    const val = (vnd / 1_000_000).toFixed(vnd % 1_000_000 === 0 ? 0 : 1);
    return locale === 'en' ? `${val}M` : `${val.replace('.', ',')} triệu`;
  }
  return `${new Intl.NumberFormat(locale === 'en' ? 'en-US' : 'vi-VN').format(vnd)}đ`;
}

export function formatDateRangeLabel(from: string, to: string, locale: 'vi' | 'en' = 'vi'): string {
  if (from && to) return `${formatDateVi(from, locale)} – ${formatDateVi(to, locale)}`;
  if (from) return `≥ ${formatDateVi(from, locale)}`;
  if (to) return `≤ ${formatDateVi(to, locale)}`;
  return '';
}

export function formatAmountRangeLabel(minStr: string, maxStr: string, locale: 'vi' | 'en' = 'vi'): string {
  const minVal = parseAmountFilter(minStr);
  const maxVal = parseAmountFilter(maxStr);
  if (minVal !== null && maxVal !== null) {
    return `${formatVndCompactShort(minVal, locale)} – ${formatVndCompactShort(maxVal, locale)}`;
  }
  if (minVal !== null) return `≥ ${formatVndCompactShort(minVal, locale)}`;
  if (maxVal !== null) return `≤ ${formatVndCompactShort(maxVal, locale)}`;
  return '';
}

/** Reads URLSearchParams from `window.location.hash` ONLY if it matches `baseRoute`. */
export function readHashQuery(baseRoute: string): URLSearchParams {
  if (typeof window === 'undefined') return new URLSearchParams();
  const normalizedBase = `#${baseRoute.replace(/^#/, '')}`;
  const hash = window.location.hash;
  const [path, query] = hash.split('?');
  if (path !== normalizedBase || !query) return new URLSearchParams();
  return new URLSearchParams(query);
}

/** Safely writes URLSearchParams to `window.location.hash` when currently on `baseRoute`. */
export function writeHashQuery(baseRoute: string, params: URLSearchParams): void {
  if (typeof window === 'undefined') return;
  const normalizedBase = `#${baseRoute.replace(/^#/, '')}`;
  const currentPath = window.location.hash.split('?')[0];
  if (currentPath !== normalizedBase) return;
  const qs = params.toString();
  const nextHash = qs ? `${normalizedBase}?${qs}` : normalizedBase;
  if (window.location.hash !== nextHash) {
    window.history.replaceState(null, '', nextHash);
  }
}
