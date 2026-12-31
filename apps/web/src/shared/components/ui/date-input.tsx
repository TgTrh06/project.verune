import * as React from 'react';
import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { Popover, PopoverAnchor, PopoverContent } from './popover';

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function daysInMonth(year: number, month1To12: number): number {
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2100) return false;
  if (month < 1 || month > 12) return false;
  return day >= 1 && day <= daysInMonth(year, month);
}

/** Converts canonical ISO `YYYY-MM-DD` to Vietnamese display `dd/mm/yyyy`. */
export function isoToDisplayDate(iso: string | null | undefined): string {
  if (!iso) return '';
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso.trim());
  if (!match) return '';
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidYmd(year, month, day)) return '';
  return `${pad2(day)}/${pad2(month)}/${match[1]}`;
}

/** Parses `dd/mm/yyyy`, `d/m/yyyy`, `dd-mm-yyyy`, or `YYYY-MM-DD` into canonical `YYYY-MM-DD`. */
export function parseDisplayOrIsoDate(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const isoMatch = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]);
    const day = Number(isoMatch[3]);
    return isValidYmd(year, month, day) ? `${year}-${pad2(month)}-${pad2(day)}` : null;
  }

  const dmyMatch = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(trimmed);
  if (dmyMatch) {
    const day = Number(dmyMatch[1]);
    const month = Number(dmyMatch[2]);
    const year = Number(dmyMatch[3]);
    return isValidYmd(year, month, day) ? `${year}-${pad2(month)}-${pad2(day)}` : null;
  }

  return null;
}

/** Auto-inserts `/` while typing digits (`21052026` -> `21/05/2026`), or converts pasted ISO dates. */
export function formatAutoSlashDate(raw: string): string {
  const trimmed = raw.trim();
  const pastedIso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (pastedIso) {
    return `${pastedIso[3]}/${pastedIso[2]}/${pastedIso[1]}`;
  }
  const digits = raw.replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 2) return digits;
  if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
  return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4)}`;
}

/** Returns today's date in Vietnam time (UTC+7) as `YYYY-MM-DD`. */
export function getVietnamTodayIso(): string {
  return new Date(Date.now() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

const WEEKDAYS_VI = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];
const WEEKDAYS_EN = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
const MONTHS_VI = [
  'Th1', 'Th2', 'Th3', 'Th4', 'Th5', 'Th6',
  'Th7', 'Th8', 'Th9', 'Th10', 'Th11', 'Th12',
];
const MONTHS_EN = [
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun',
  'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
];

function buildMonthGrid(year: number, month1To12: number): Array<{ iso: string; day: number; outside: boolean }> {
  const firstDow = new Date(Date.UTC(year, month1To12 - 1, 1)).getUTCDay(); // 0=Sun..6=Sat
  const leading = (firstDow + 6) % 7; // Monday-first offset
  const curDays = daysInMonth(year, month1To12);
  const prevMonth = month1To12 === 1 ? 12 : month1To12 - 1;
  const prevYear = month1To12 === 1 ? year - 1 : year;
  const prevDays = daysInMonth(prevYear, prevMonth);

  const cells: Array<{ iso: string; day: number; outside: boolean }> = [];
  for (let i = leading - 1; i >= 0; i -= 1) {
    const d = prevDays - i;
    cells.push({ iso: `${prevYear}-${pad2(prevMonth)}-${pad2(d)}`, day: d, outside: true });
  }
  for (let d = 1; d <= curDays; d += 1) {
    cells.push({ iso: `${year}-${pad2(month1To12)}-${pad2(d)}`, day: d, outside: false });
  }
  const nextMonth = month1To12 === 12 ? 1 : month1To12 + 1;
  const nextYear = month1To12 === 12 ? year + 1 : year;
  let nd = 1;
  while (cells.length < 42) {
    cells.push({ iso: `${nextYear}-${pad2(nextMonth)}-${pad2(nd)}`, day: nd, outside: true });
    nd += 1;
  }
  return cells;
}

export interface DateInputProps {
  id?: string;
  name?: string;
  value: string;
  onChange: (nextIso: string) => void;
  disabled?: boolean;
  placeholder?: string;
  className?: string;
  inputClassName?: string;
  'aria-label'?: string;
  'aria-invalid'?: boolean;
  'data-testid'?: string;
  clearable?: boolean;
  onFocus?: React.FocusEventHandler<HTMLInputElement>;
  onBlur?: React.FocusEventHandler<HTMLInputElement>;
}

export const DateInput = React.forwardRef<HTMLInputElement, DateInputProps>(
  (
    {
      id,
      name,
      value,
      onChange,
      disabled = false,
      placeholder = 'dd/mm/yyyy',
      className,
      inputClassName,
      'aria-label': ariaLabel,
      'aria-invalid': ariaInvalid,
      'data-testid': testId,
      clearable = true,
      onFocus,
      onBlur,
    },
    ref,
  ) => {
    const { locale, bi } = useI18n();
    const [open, setOpen] = React.useState(false);
    const [text, setText] = React.useState(() => isoToDisplayDate(value));
    const [viewMode, setViewMode] = React.useState<'days' | 'jump'>('days');

    const todayIso = React.useMemo(() => getVietnamTodayIso(), []);
    const initialParts = React.useMemo(() => {
      const target = isoToDisplayDate(value) ? value : todayIso;
      const [y, m] = target.split('-').map(Number);
      return { year: y || 2026, month: m || 1 };
    }, [value, todayIso]);

    const [viewYear, setViewYear] = React.useState(initialParts.year);
    const [viewMonth, setViewMonth] = React.useState(initialParts.month);

    React.useEffect(() => {
      setText(isoToDisplayDate(value));
      if (value && /^(\d{4})-(\d{2})-(\d{2})/.test(value)) {
        const [y, m] = value.split('-').map(Number);
        if (y && m) {
          setViewYear(y);
          setViewMonth(m);
        }
      }
    }, [value]);

    const handleOpenChange = (nextOpen: boolean) => {
      if (disabled) return;
      setOpen(nextOpen);
      if (nextOpen) {
        setViewMode('days');
        const target = parseDisplayOrIsoDate(value) ?? todayIso;
        const [y, m] = target.split('-').map(Number);
        if (y && m) {
          setViewYear(y);
          setViewMonth(m);
        }
      }
    };

    const handleTextChange = (e: React.ChangeEvent<HTMLInputElement>) => {
      const raw = e.target.value;
      if (raw.trim() === '') {
        setText('');
        onChange('');
        return;
      }
      const formatted = formatAutoSlashDate(raw);
      setText(formatted);
      if (formatted.length === 10) {
        const parsed = parseDisplayOrIsoDate(formatted);
        if (parsed) {
          onChange(parsed);
        }
      }
    };

    const handleBlur = (e: React.FocusEvent<HTMLInputElement>) => {
      if (text.trim() === '') {
        if (value) onChange('');
      } else {
        const parsed = parseDisplayOrIsoDate(text);
        if (parsed) {
          setText(isoToDisplayDate(parsed));
          if (parsed !== value) onChange(parsed);
        } else {
          setText(isoToDisplayDate(value));
        }
      }
      onBlur?.(e);
    };

    const stepMonth = (delta: number) => {
      const dt = new Date(Date.UTC(viewYear, viewMonth - 1 + delta, 1));
      setViewYear(dt.getUTCFullYear());
      setViewMonth(dt.getUTCMonth() + 1);
    };

    const grid = React.useMemo(() => buildMonthGrid(viewYear, viewMonth), [viewYear, viewMonth]);
    const weekdays = locale === 'en' ? WEEKDAYS_EN : WEEKDAYS_VI;
    const months = locale === 'en' ? MONTHS_EN : MONTHS_VI;
    const selectedIso = parseDisplayOrIsoDate(value);

    const monthTitle =
      locale === 'en'
        ? `${months[viewMonth - 1]} ${viewYear}`
        : `Tháng ${viewMonth}/${viewYear}`;

    return (
      <Popover open={open} onOpenChange={handleOpenChange}>
        <PopoverAnchor asChild>
          <div className={cn('relative flex w-full items-center', className)}>
            <input
              ref={ref}
              id={id}
              name={name}
              type="text"
              inputMode="numeric"
              autoComplete="off"
              disabled={disabled}
              value={text}
              placeholder={placeholder}
              aria-label={ariaLabel}
              aria-invalid={ariaInvalid}
              data-testid={testId}
              onChange={handleTextChange}
              onFocus={onFocus}
              onBlur={handleBlur}
              className={cn(
                'flex h-11 w-full rounded-lg border border-input bg-card pl-3.5 pr-11 py-2 font-mono text-base tabular-nums text-foreground transition-colors placeholder:text-muted-foreground hover:border-foreground/65 aria-invalid:border-destructive focus-visible:outline-none focus-visible:border-ring disabled:cursor-not-allowed disabled:opacity-50 sm:text-sm',
                inputClassName,
              )}
            />
            <button
              type="button"
              disabled={disabled}
              onClick={() => handleOpenChange(!open)}
              aria-label={bi('Chọn ngày', 'Pick date')}
              title={bi('Chọn ngày', 'Pick date')}
              aria-expanded={open}
              data-testid={testId ? `${testId}-trigger` : undefined}
              className={cn(
                'absolute right-1.5 top-1/2 inline-flex size-8 -translate-y-1/2 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-[background-color,color,transform] duration-150 hover:scale-[1.04] hover:bg-primary/14 hover:text-primary active:scale-[0.96] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45',
                open && 'bg-primary/16 text-primary',
              )}
            >
              <Calendar className="size-4" aria-hidden="true" />
            </button>
          </div>
        </PopoverAnchor>

        <PopoverContent
          align="end"
          sideOffset={6}
          data-verune-nested-popover="date"
          className="z-[90] w-[288px] max-w-[calc(100vw-24px)] p-3"
          aria-label={bi('Lịch chọn ngày', 'Date picker calendar')}
        >
          {/* Calendar Header */}
          <div className="mb-2.5 flex items-center justify-between gap-1">
            <button
              type="button"
              onClick={() => (viewMode === 'days' ? stepMonth(-1) : setViewYear(y => y - 1))}
              aria-label={viewMode === 'days' ? bi('Tháng trước', 'Previous month') : bi('Năm trước', 'Previous year')}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronLeft className="size-4" aria-hidden="true" />
            </button>
            <button
              type="button"
              onClick={() => setViewMode(m => (m === 'days' ? 'jump' : 'days'))}
              className="inline-flex h-8 cursor-pointer items-center rounded-lg px-2.5 text-[13.5px] font-semibold text-foreground transition-colors hover:bg-primary/12 hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {viewMode === 'days' ? monthTitle : viewYear}
            </button>
            <button
              type="button"
              onClick={() => (viewMode === 'days' ? stepMonth(1) : setViewYear(y => y + 1))}
              aria-label={viewMode === 'days' ? bi('Tháng sau', 'Next month') : bi('Năm sau', 'Next year')}
              className="inline-flex size-8 cursor-pointer items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <ChevronRight className="size-4" aria-hidden="true" />
            </button>
          </div>

          {viewMode === 'days' ? (
            <>
              <div className="mb-1 grid grid-cols-7 gap-0.5 text-center">
                {weekdays.map(day => (
                  <span
                    key={day}
                    className="py-1 text-[11px] font-semibold uppercase tracking-wide text-muted-foreground"
                  >
                    {day}
                  </span>
                ))}
              </div>
              <div className="grid grid-cols-7 gap-0.5">
                {grid.map(cell => {
                  const isSelected = selectedIso === cell.iso;
                  const isToday = todayIso === cell.iso;
                  return (
                    <button
                      key={cell.iso}
                      type="button"
                      onClick={() => {
                        onChange(cell.iso);
                        setText(isoToDisplayDate(cell.iso));
                        setOpen(false);
                      }}
                      className={cn(
                        'inline-flex h-8 w-full cursor-pointer items-center justify-center rounded-lg font-mono text-[12.5px] tabular-nums transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
                        isSelected
                          ? 'bg-primary font-semibold text-primary-foreground shadow-xs'
                          : isToday
                            ? 'font-semibold text-primary ring-1 ring-primary/60 hover:bg-primary/14'
                            : cell.outside
                              ? 'text-muted-foreground/50 hover:bg-muted/70 hover:text-foreground'
                              : 'text-foreground hover:bg-primary/14 hover:text-primary',
                      )}
                    >
                      {cell.day}
                    </button>
                  );
                })}
              </div>
            </>
          ) : (
            <div className="space-y-2.5">
              <div className="grid grid-cols-4 gap-1">
                {months.map((label, idx) => {
                  const mNum = idx + 1;
                  const active = viewMonth === mNum;
                  return (
                    <button
                      key={label}
                      type="button"
                      onClick={() => {
                        setViewMonth(mNum);
                        setViewMode('days');
                      }}
                      className={cn(
                        'h-8 cursor-pointer rounded-lg text-[12px] font-medium transition-colors',
                        active
                          ? 'bg-primary font-semibold text-primary-foreground'
                          : 'text-foreground hover:bg-primary/14 hover:text-primary',
                      )}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
              <div className="grid grid-cols-4 gap-1 border-t border-border/70 pt-2">
                {Array.from({ length: 12 }, (_, i) => viewYear - 4 + i).map(yr => (
                  <button
                    key={yr}
                    type="button"
                    onClick={() => setViewYear(yr)}
                    className={cn(
                      'h-7 cursor-pointer rounded-md font-mono text-[11.5px] tabular-nums transition-colors',
                      yr === viewYear
                        ? 'bg-primary/18 font-semibold text-primary'
                        : 'text-muted-foreground hover:bg-muted hover:text-foreground',
                    )}
                  >
                    {yr}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Footer shortcuts */}
          <div className="mt-2.5 flex items-center justify-between gap-2 border-t border-border/70 pt-2">
            <button
              type="button"
              onClick={() => {
                onChange(todayIso);
                setText(isoToDisplayDate(todayIso));
                setOpen(false);
              }}
              className="h-7 cursor-pointer rounded-md px-2 text-[12px] font-semibold text-primary transition-colors hover:bg-primary/12"
            >
              {bi('Hôm nay', 'Today')}
            </button>
            {clearable && (
              <button
                type="button"
                disabled={!text && !value}
                onClick={() => {
                  setText('');
                  onChange('');
                  setOpen(false);
                }}
                className="h-7 cursor-pointer rounded-md px-2 text-[12px] font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-40"
              >
                {bi('Xóa', 'Clear')}
              </button>
            )}
          </div>
        </PopoverContent>
      </Popover>
    );
  },
);
DateInput.displayName = 'DateInput';
