import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildPaginationItems, DataPagination } from './data-pagination';

describe('buildPaginationItems', () => {
  it('returns all pages without ellipsis when totalPages <= 7', () => {
    expect(buildPaginationItems(1, 1)).toEqual([1]);
    expect(buildPaginationItems(2, 5)).toEqual([1, 2, 3, 4, 5]);
    expect(buildPaginationItems(4, 7)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  it('adds right ellipsis when near the start of a long list', () => {
    expect(buildPaginationItems(1, 12)).toEqual([1, 2, 'ellipsis', 12]);
    expect(buildPaginationItems(2, 12)).toEqual([1, 2, 3, 'ellipsis', 12]);
  });

  it('adds both ellipses when in the middle of a long list', () => {
    expect(buildPaginationItems(6, 12)).toEqual([1, 'ellipsis', 5, 6, 7, 'ellipsis', 12]);
  });

  it('adds left ellipsis when near the end of a long list', () => {
    expect(buildPaginationItems(11, 12)).toEqual([1, 'ellipsis', 10, 11, 12]);
    expect(buildPaginationItems(12, 12)).toEqual([1, 'ellipsis', 11, 12]);
  });
});

describe('DataPagination SSR rendering', () => {
  it('returns empty markup when totalItems is 0', () => {
    const html = renderToStaticMarkup(
      <DataPagination
        page={1}
        pageSize={10}
        totalItems={0}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(html).toBe('');
  });

  it('renders range summary, page size selector, and hides quick jump when totalPages < 7', () => {
    const html = renderToStaticMarkup(
      <DataPagination
        page={1}
        pageSize={10}
        totalItems={48}
        itemLabel="hồ sơ"
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(html).toContain('data-testid="data-pagination"');
    expect(html).toContain('data-testid="pagination-range"');
    expect(html).toContain('1–10');
    expect(html).toContain('48');
    expect(html).toContain('hồ sơ');
    expect(html).toContain('data-testid="pagination-page-size"');
    expect(html).not.toContain('data-testid="pagination-jump-input"');
  });

  it('shows quick jump input when totalPages >= 7', () => {
    const html = renderToStaticMarkup(
      <DataPagination
        page={3}
        pageSize={10}
        totalItems={95}
        onPageChange={vi.fn()}
        onPageSizeChange={vi.fn()}
      />,
    );
    expect(html).toContain('21–30');
    expect(html).toContain('95');
    expect(html).toContain('data-testid="pagination-jump-input"');
    expect(html).toContain('aria-current="page"');
  });
});
