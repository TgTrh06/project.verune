import { useEffect, useState, type ReactNode } from 'react';
import { RotateCcw, SlidersHorizontal, X } from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { getDateRangePreset, parseAmountFilter } from '../../lib/listFilters';
import { Button } from './button';
import { DateInput } from './date-input';
import { Input } from './input';
import { Label } from './label';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Sheet } from './sheet';

export interface ActiveFilterChip {
  key: string;
  label: string;
  onRemove: () => void;
}

function useIsDesktopFilterView(): boolean {
  const [isDesktop, setIsDesktop] = useState<boolean>(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return true;
    return window.matchMedia('(min-width: 768px)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (event: MediaQueryListEvent) => setIsDesktop(event.matches);
    setIsDesktop(mq.matches);
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', onChange);
      return () => mq.removeEventListener('change', onChange);
    }
    return undefined;
  }, []);

  return isDesktop;
}

function isNestedPopperTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return Boolean(
    target.closest('[data-verune-nested-popover]') ||
      target.closest('[data-radix-select-content]') ||
      target.closest('[role="listbox"]'),
  );
}

export interface ListFilterPanelProps {
  activeCount: number;
  onResetAll: () => void;
  title?: string;
  description?: string;
  children: ReactNode;
  triggerLabel?: string;
  'data-testid'?: string;
}

/**
 * Responsive advanced filter panel:
 * - Desktop (`>= 768px`): compact Radix Popover anchored under the trigger.
 * - Mobile (`< 768px`): touch-friendly side Sheet drawer.
 */
export function ListFilterPanel({
  activeCount,
  onResetAll,
  title,
  description,
  children,
  triggerLabel,
  'data-testid': testId = 'list-filter-trigger',
}: ListFilterPanelProps) {
  const { bi } = useI18n();
  const isDesktop = useIsDesktopFilterView();
  const [open, setOpen] = useState(false);

  const label = triggerLabel ?? bi('Bộ lọc', 'Filters');
  const panelTitle = title ?? bi('Bộ lọc nâng cao', 'Advanced Filters');

  const triggerButton = (
    <Button
      type="button"
      size="sm"
      variant="outline"
      data-testid={testId}
      aria-expanded={open}
      onClick={!isDesktop ? () => setOpen(true) : undefined}
      className={cn(
        'h-9 shrink-0 gap-1.5 px-3 text-xs font-medium',
        activeCount > 0 && 'border-primary/45 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary',
      )}
    >
      <SlidersHorizontal className="size-3.5" aria-hidden="true" />
      <span>{label}</span>
      {activeCount > 0 && (
        <span
          data-testid="list-filter-badge"
          className="inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-primary px-1 font-mono text-[10.5px] font-semibold leading-none text-primary-foreground tabular-nums"
        >
          {activeCount}
        </span>
      )}
    </Button>
  );

  const footerContent = (
    <div className="flex items-center justify-between gap-2">
      <Button
        type="button"
        size="sm"
        variant="ghost"
        disabled={activeCount === 0}
        onClick={onResetAll}
        className="h-8 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground"
      >
        <RotateCcw className="size-3.5" aria-hidden="true" />
        <span>{bi('Đặt lại bộ lọc', 'Reset filters')}</span>
      </Button>
      <Button type="button" size="sm" className="h-8 px-3.5 text-xs" onClick={() => setOpen(false)}>
        {bi('Xong', 'Done')}
      </Button>
    </div>
  );

  if (!isDesktop) {
    return (
      <>
        {triggerButton}
        <Sheet
          open={open}
          onClose={() => setOpen(false)}
          title={activeCount > 0 ? `${panelTitle} (${activeCount})` : panelTitle}
          description={description ?? bi('Điều chỉnh điều kiện lọc chi tiết. Danh sách tự cập nhật tức thì.', 'Refine detailed criteria. List updates immediately.')}
          footer={footerContent}
        >
          <div className="space-y-4">{children}</div>
        </Sheet>
      </>
    );
  }

  return (
    <Popover modal={false} open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{triggerButton}</PopoverTrigger>
      <PopoverContent
        align="end"
        sideOffset={8}
        onInteractOutside={e => {
          if (isNestedPopperTarget(e.target)) {
            e.preventDefault();
          }
        }}
        onPointerDownOutside={e => {
          if (isNestedPopperTarget(e.target)) {
            e.preventDefault();
          }
        }}
        data-testid="list-filter-popover"
        className="flex max-h-[min(78dvh,38rem)] w-[min(430px,calc(100vw-24px))] flex-col overflow-hidden p-0"
      >
        <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
          <div className="min-w-0">
            <h3 className="m-0 text-[13.5px] font-semibold text-foreground">
              {panelTitle}
              {activeCount > 0 && (
                <span className="ml-1.5 font-mono text-xs font-medium text-primary tabular-nums">
                  ({activeCount})
                </span>
              )}
            </h3>
            {description && (
              <p className="m-0 mt-0.5 text-[11.5px] text-muted-foreground">{description}</p>
            )}
          </div>
          <button
            type="button"
            onClick={() => setOpen(false)}
            aria-label={bi('Đóng bộ lọc', 'Close filters')}
            className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
          >
            <X className="size-3.5" aria-hidden="true" />
          </button>
        </div>
        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-3.5">{children}</div>
        <div className="shrink-0 border-t border-border bg-muted/20 px-4 py-2.5">
          {footerContent}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Tier-2 row displaying active removable filter chips + Clear all action. */
export function ActiveFilterChips({
  chips,
  onClearAll,
  className,
}: {
  chips: ActiveFilterChip[];
  onClearAll: () => void;
  className?: string;
}) {
  const { bi } = useI18n();
  if (chips.length === 0) return null;

  return (
    <div
      data-testid="active-filter-chips"
      className={cn(
        'flex flex-wrap items-center gap-1.5 border-t border-border/70 px-3.5 py-2 sm:px-4',
        className,
      )}
    >
      <span className="mr-0.5 text-[11.5px] font-medium text-muted-foreground">
        {bi('Đang lọc:', 'Filtered:')}
      </span>
      {chips.map(chip => (
        <span
          key={chip.key}
          data-testid={`filter-chip-${chip.key}`}
          className="inline-flex max-w-full items-center gap-1 rounded-md border border-primary/25 bg-primary/8 pl-2 pr-1 py-0.5 text-[12px] text-foreground"
        >
          <span className="truncate">{chip.label}</span>
          <button
            type="button"
            onClick={chip.onRemove}
            aria-label={`${bi('Gỡ bộ lọc', 'Remove filter')} ${chip.label}`}
            className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-primary/20 hover:text-primary"
          >
            <X className="size-3" aria-hidden="true" />
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={onClearAll}
        data-testid="filter-clear-all"
        className="ml-1 cursor-pointer rounded px-1.5 py-0.5 text-[12px] font-medium text-primary transition-colors hover:bg-primary/10 hover:underline"
      >
        {bi('Xóa tất cả', 'Clear all')}
      </button>
    </div>
  );
}

const AMOUNT_PRESETS: Array<{ key: string; labelVi: string; labelEn: string; min: string; max: string }> = [
  { key: 'lt5', labelVi: '< 5tr', labelEn: '< 5M', min: '', max: '5000000' },
  { key: '5-20', labelVi: '5–20tr', labelEn: '5–20M', min: '5000000', max: '20000000' },
  { key: '20-100', labelVi: '20–100tr', labelEn: '20–100M', min: '20000000', max: '100000000' },
  { key: 'gt100', labelVi: '> 100tr', labelEn: '> 100M', min: '100000000', max: '' },
];

export function AmountRangeFilter({
  label,
  minValue,
  maxValue,
  onChange,
}: {
  label?: string;
  minValue: string;
  maxValue: string;
  onChange: (nextMin: string, nextMax: string) => void;
}) {
  const { locale, bi } = useI18n();
  const minNum = parseAmountFilter(minValue);
  const maxNum = parseAmountFilter(maxValue);

  return (
    <div className="space-y-2">
      <Label className="text-xs font-medium text-foreground">
        {label ?? bi('Khoảng số tiền (VNĐ)', 'Amount Range (VND)')}
      </Label>
      <div className="flex flex-wrap gap-1.5">
        {AMOUNT_PRESETS.map(preset => {
          const pMin = parseAmountFilter(preset.min);
          const pMax = parseAmountFilter(preset.max);
          const active = minNum === pMin && maxNum === pMax && (pMin !== null || pMax !== null);
          return (
            <button
              key={preset.key}
              type="button"
              onClick={() => (active ? onChange('', '') : onChange(preset.min, preset.max))}
              className={cn(
                'cursor-pointer rounded-md border px-2 py-1 font-mono text-[11.5px] font-medium transition-colors',
                active
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'border-border bg-card text-muted-foreground hover:border-foreground/35 hover:text-foreground',
              )}
            >
              {locale === 'en' ? preset.labelEn : preset.labelVi}
            </button>
          );
        })}
      </div>
      <div className="grid grid-cols-2 gap-2">
        <Input
          type="text"
          inputMode="numeric"
          value={minValue}
          onChange={e => onChange(e.target.value.replace(/[^\d]/g, ''), maxValue)}
          placeholder={bi('Từ (VNĐ)', 'Min (VND)')}
          aria-label={bi('Số tiền tối thiểu', 'Minimum amount')}
          className="h-9 font-mono text-xs tabular-nums"
        />
        <Input
          type="text"
          inputMode="numeric"
          value={maxValue}
          onChange={e => onChange(minValue, e.target.value.replace(/[^\d]/g, ''))}
          placeholder={bi('Đến (VNĐ)', 'Max (VND)')}
          aria-label={bi('Số tiền tối đa', 'Maximum amount')}
          className="h-9 font-mono text-xs tabular-nums"
        />
      </div>
    </div>
  );
}

export function DateRangeFilter({
  label,
  fromValue,
  toValue,
  onChange,
  presets = false,
  idPrefix,
}: {
  label: string;
  fromValue: string;
  toValue: string;
  onChange: (nextFrom: string, nextTo: string) => void;
  presets?: boolean;
  idPrefix?: string;
}) {
  const { bi } = useI18n();
  const quickPresets: Array<{ id: 'today' | 'last7' | 'last30' | 'thisMonth'; label: string }> = [
    { id: 'today', label: bi('Hôm nay', 'Today') },
    { id: 'last7', label: bi('7 ngày', '7 days') },
    { id: 'last30', label: bi('30 ngày', '30 days') },
    { id: 'thisMonth', label: bi('Tháng này', 'This month') },
  ];

  return (
    <div className="space-y-2">
      <Label className="text-xs font-medium text-foreground">{label}</Label>
      {presets && (
        <div className="flex flex-wrap gap-1.5">
          {quickPresets.map(p => {
            const range = getDateRangePreset(p.id);
            const active = fromValue === range.from && toValue === range.to;
            return (
              <button
                key={p.id}
                type="button"
                onClick={() => (active ? onChange('', '') : onChange(range.from, range.to))}
                className={cn(
                  'cursor-pointer rounded-md border px-2 py-1 text-[11.5px] font-medium transition-colors',
                  active
                    ? 'border-primary bg-primary text-primary-foreground'
                    : 'border-border bg-card text-muted-foreground hover:border-foreground/35 hover:text-foreground',
                )}
              >
                {p.label}
              </button>
            );
          })}
        </div>
      )}
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <div className="space-y-1">
          <span className="block text-[11px] text-muted-foreground">{bi('Từ ngày', 'From')}</span>
          <DateInput
            id={idPrefix ? `${idPrefix}-from` : undefined}
            value={fromValue}
            onChange={val => onChange(val, toValue)}
            aria-label={`${label} - ${bi('Từ ngày', 'From')}`}
            inputClassName="h-9 text-xs"
          />
        </div>
        <div className="space-y-1">
          <span className="block text-[11px] text-muted-foreground">{bi('Đến ngày', 'To')}</span>
          <DateInput
            id={idPrefix ? `${idPrefix}-to` : undefined}
            value={toValue}
            onChange={val => onChange(fromValue, val)}
            aria-label={`${label} - ${bi('Đến ngày', 'To')}`}
            inputClassName="h-9 text-xs"
          />
        </div>
      </div>
    </div>
  );
}
