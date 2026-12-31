import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react';
import { useI18n } from '../../i18n';
import { cn } from '../../lib/cn';
import { Button } from './button';
import { Input } from './input';
import { AppSelect } from './select';

export const PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export type PaginationItem = number | 'ellipsis';

/** Computes a compact, balanced page sequence with ellipsis gaps. */
export function buildPaginationItems(page: number, totalPages: number): PaginationItem[] {
  const safeTotal = Math.max(1, totalPages);
  const current = Math.min(Math.max(1, page), safeTotal);
  if (safeTotal <= 7) {
    return Array.from({ length: safeTotal }, (_, i) => i + 1);
  }
  const items: PaginationItem[] = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(safeTotal - 1, current + 1);

  if (left > 2) items.push('ellipsis');
  for (let p = left; p <= right; p += 1) {
    items.push(p);
  }
  if (right < safeTotal - 1) items.push('ellipsis');
  items.push(safeTotal);
  return items;
}

function readStoredPageSize(
  storageKey: string,
  fallback: number,
  options: readonly number[],
): number {
  if (typeof window === 'undefined') return fallback;
  try {
    const raw = window.localStorage.getItem(`verune.pageSize.${storageKey}`);
    if (!raw) return fallback;
    const parsed = Number.parseInt(raw, 10);
    return options.includes(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function writeStoredPageSize(storageKey: string, pageSize: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(`verune.pageSize.${storageKey}`, String(pageSize));
  } catch {
    // Ignore storage quota or private browsing errors.
  }
}

export interface UsePaginationStateOptions {
  storageKey: string;
  defaultPageSize?: number;
  initialPage?: number;
  totalItems: number;
  resetKey?: string;
  pageSizeOptions?: readonly number[];
}

export function usePaginationState({
  storageKey,
  defaultPageSize = 10,
  initialPage = 1,
  totalItems,
  resetKey = '',
  pageSizeOptions = PAGE_SIZE_OPTIONS,
}: UsePaginationStateOptions) {
  const [pageSize, setPageSizeState] = useState<number>(() =>
    readStoredPageSize(storageKey, defaultPageSize, pageSizeOptions),
  );
  const [page, setPageState] = useState<number>(() => Math.max(1, initialPage));
  const prevResetKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (prevResetKeyRef.current === null) {
      prevResetKeyRef.current = resetKey;
      return;
    }
    if (prevResetKeyRef.current !== resetKey) {
      prevResetKeyRef.current = resetKey;
      setPageState(1);
    }
  }, [resetKey]);

  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalItems) / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const startIndex = (safePage - 1) * pageSize;
  const endIndex = startIndex + pageSize;

  const setPage = useCallback((next: number | ((prev: number) => number)) => {
    setPageState(prev => {
      const resolved = typeof next === 'function' ? next(prev) : next;
      return Math.max(1, resolved);
    });
  }, []);

  const setPageSize = useCallback(
    (nextSize: number) => {
      if (!pageSizeOptions.includes(nextSize)) return;
      setPageSizeState(nextSize);
      writeStoredPageSize(storageKey, nextSize);
      setPageState(1);
    },
    [pageSizeOptions, storageKey],
  );

  return {
    page: safePage,
    rawPage: page,
    pageSize,
    totalPages,
    startIndex,
    endIndex,
    setPage,
    setPageSize,
  };
}

export interface DataPaginationProps {
  page: number;
  pageSize: number;
  totalItems: number;
  onPageChange: (nextPage: number) => void;
  onPageSizeChange: (nextSize: number) => void;
  itemLabel?: string;
  scrollTargetRef?: RefObject<HTMLElement | null>;
  pageSizeOptions?: readonly number[];
  loading?: boolean;
  className?: string;
  'data-testid'?: string;
}

export function DataPagination({
  page,
  pageSize,
  totalItems,
  onPageChange,
  onPageSizeChange,
  itemLabel,
  scrollTargetRef,
  pageSizeOptions = PAGE_SIZE_OPTIONS,
  loading = false,
  className,
  'data-testid': testId = 'data-pagination',
}: DataPaginationProps) {
  const { bi } = useI18n();
  const [jumpInput, setJumpInput] = useState('');

  const totalPages = Math.max(1, Math.ceil(Math.max(0, totalItems) / pageSize));
  const safePage = Math.min(Math.max(1, page), totalPages);
  const from = totalItems === 0 ? 0 : (safePage - 1) * pageSize + 1;
  const to = Math.min(totalItems, safePage * pageSize);

  const items = useMemo(() => buildPaginationItems(safePage, totalPages), [safePage, totalPages]);
  const sizeOptions = useMemo(
    () =>
      pageSizeOptions.map(size => ({
        value: String(size),
        label: bi(`${size} / trang`, `${size} / page`),
      })),
    [bi, pageSizeOptions],
  );

  if (totalItems <= 0) return null;

  const goToPage = (target: number) => {
    const clamped = Math.min(Math.max(1, target), totalPages);
    if (clamped === safePage) return;
    onPageChange(clamped);
    if (scrollTargetRef?.current && typeof scrollTargetRef.current.scrollIntoView === 'function') {
      scrollTargetRef.current.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  const commitJump = () => {
    const parsed = Number.parseInt(jumpInput.trim(), 10);
    setJumpInput('');
    if (Number.isFinite(parsed) && parsed >= 1 && parsed <= totalPages) {
      goToPage(parsed);
    }
  };

  const resolvedLabel = itemLabel ?? bi('bản ghi', 'records');

  return (
    <div
      data-testid={testId}
      className={cn(
        'flex flex-col gap-3 border-t border-border bg-card px-3.5 py-3 text-[12.5px] text-muted-foreground sm:flex-row sm:flex-wrap sm:items-center sm:justify-between sm:px-4',
        className,
      )}
    >
      {/* Left: Range summary + Page size selector */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 sm:justify-start">
        <span className="font-mono tabular-nums" data-testid="pagination-range">
          {bi('Hiển thị', 'Showing')}{' '}
          <strong className="font-semibold text-foreground">
            {from}–{to}
          </strong>{' '}
          / <strong className="font-semibold text-foreground">{totalItems}</strong> {resolvedLabel}
        </span>
        <div className="w-[116px] shrink-0" data-testid="pagination-page-size">
          <AppSelect
            value={String(pageSize)}
            onValueChange={val => {
              const next = Number.parseInt(val, 10);
              if (Number.isFinite(next)) onPageSizeChange(next);
            }}
            options={sizeOptions}
            ariaLabel={bi('Số dòng mỗi trang', 'Rows per page')}
            disabled={loading}
            className="h-8 text-xs"
          />
        </div>
      </div>

      {/* Right: Mobile compact navigation */}
      <div className="flex items-center justify-between gap-2 sm:hidden">
        <Button
          size="sm"
          variant="outline"
          className="h-8 px-2.5 text-xs"
          disabled={loading || safePage <= 1}
          onClick={() => goToPage(safePage - 1)}
          aria-label={bi('Trang trước', 'Previous page')}
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
          <span>{bi('Trước', 'Prev')}</span>
        </Button>
        <span className="font-mono text-xs tabular-nums text-foreground">
          {bi('Trang', 'Page')} {safePage} / {totalPages}
        </span>
        <Button
          size="sm"
          variant="outline"
          className="h-8 px-2.5 text-xs"
          disabled={loading || safePage >= totalPages}
          onClick={() => goToPage(safePage + 1)}
          aria-label={bi('Trang sau', 'Next page')}
        >
          <span>{bi('Sau', 'Next')}</span>
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </Button>
      </div>

      {/* Right: Desktop full Enterprise page controls */}
      <nav
        aria-label={bi('Phân trang', 'Pagination')}
        className="hidden flex-wrap items-center gap-1 sm:flex"
      >
        <Button
          size="sm"
          variant="outline"
          className="size-8 p-0"
          disabled={loading || safePage <= 1}
          onClick={() => goToPage(1)}
          aria-label={bi('Trang đầu', 'First page')}
          title={bi('Trang đầu', 'First page')}
        >
          <ChevronsLeft className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="size-8 p-0"
          disabled={loading || safePage <= 1}
          onClick={() => goToPage(safePage - 1)}
          aria-label={bi('Trang trước', 'Previous page')}
          title={bi('Trang trước', 'Previous page')}
        >
          <ChevronLeft className="size-3.5" aria-hidden="true" />
        </Button>

        {items.map((item, idx) =>
          item === 'ellipsis' ? (
            <span
              key={`ellipsis-${idx}`}
              aria-hidden="true"
              className="inline-flex h-8 w-6 select-none items-center justify-center font-mono text-xs text-muted-foreground"
            >
              …
            </span>
          ) : (
            <Button
              key={item}
              size="sm"
              variant={item === safePage ? 'default' : 'outline'}
              disabled={loading}
              onClick={() => goToPage(item)}
              aria-current={item === safePage ? 'page' : undefined}
              aria-label={bi(`Trang ${item}`, `Page ${item}`)}
              className={cn(
                'h-8 min-w-8 px-2 font-mono text-xs tabular-nums',
                item === safePage && 'border border-primary font-semibold',
              )}
            >
              {item}
            </Button>
          ),
        )}

        <Button
          size="sm"
          variant="outline"
          className="size-8 p-0"
          disabled={loading || safePage >= totalPages}
          onClick={() => goToPage(safePage + 1)}
          aria-label={bi('Trang sau', 'Next page')}
          title={bi('Trang sau', 'Next page')}
        >
          <ChevronRight className="size-3.5" aria-hidden="true" />
        </Button>
        <Button
          size="sm"
          variant="outline"
          className="size-8 p-0"
          disabled={loading || safePage >= totalPages}
          onClick={() => goToPage(totalPages)}
          aria-label={bi('Trang cuối', 'Last page')}
          title={bi('Trang cuối', 'Last page')}
        >
          <ChevronsRight className="size-3.5" aria-hidden="true" />
        </Button>

        {totalPages >= 7 && (
          <div className="ml-2 flex items-center gap-1.5 border-l border-border pl-2">
            <span className="text-[11.5px] text-muted-foreground whitespace-nowrap">
              {bi('Đến', 'Go')}
            </span>
            <Input
              type="text"
              inputMode="numeric"
              value={jumpInput}
              onChange={e => setJumpInput(e.target.value.replace(/[^\d]/g, '').slice(0, 4))}
              onKeyDown={e => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  commitJump();
                }
              }}
              onBlur={commitJump}
              placeholder={String(safePage)}
              aria-label={bi('Chuyển đến trang số', 'Jump to page number')}
              data-testid="pagination-jump-input"
              className="h-8 w-14 px-2 text-center font-mono text-xs tabular-nums"
            />
          </div>
        )}
      </nav>
    </div>
  );
}
