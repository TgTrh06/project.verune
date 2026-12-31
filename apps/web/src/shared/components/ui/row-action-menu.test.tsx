import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { RowActionMenu } from './row-action-menu';

describe('RowActionMenu', () => {
  it('renders accessible right-aligned overflow trigger for combo actions', () => {
    const html = renderToStaticMarkup(
      <RowActionMenu
        label="Thao tác thành viên"
        data-testid="row-menu-test"
        items={[
          { id: 'reset', label: 'Đổi mật khẩu', onSelect: vi.fn() },
          { id: 'lock', label: 'Khóa tài khoản', destructive: true, separatorBefore: true, onSelect: vi.fn() },
        ]}
      />,
    );
    expect(html).toContain('data-testid="row-menu-test"');
    expect(html).toContain('aria-label="Thao tác thành viên"');
    expect(html).toContain('size-9');
  });

  it('renders nothing when items list is empty', () => {
    const html = renderToStaticMarkup(<RowActionMenu items={[]} />);
    expect(html).toBe('');
  });
});
