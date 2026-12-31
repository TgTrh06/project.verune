import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ThemeCompactControl, ThemeSettingsSection, ThemeToggle } from './ThemeSelect';

describe('ThemeToggle, ThemeCompactControl and ThemeSettingsSection', () => {
  it('renders accessible Light/Dark toggle button', () => {
    const html = renderToStaticMarkup(<ThemeToggle />);
    expect(html).toContain('data-testid="theme-toggle-btn"');
    expect(html).toContain('aria-label=');
  });

  it('renders 3-option sliding pill ThemeCompactControl for User Menu', () => {
    const html = renderToStaticMarkup(<ThemeCompactControl persistServer={false} />);
    expect(html).toContain('data-testid="theme-compact-switcher"');
    expect(html).toContain('data-testid="theme-option-light"');
    expect(html).toContain('data-testid="theme-option-dark"');
    expect(html).toContain('data-testid="theme-option-system"');
    expect(html).toContain('Giao diện');
  });

  it('renders 3-option Light/Dark/System radiogroup in settings', () => {
    const html = renderToStaticMarkup(<ThemeSettingsSection />);
    expect(html).toContain('role="radiogroup"');
    expect(html).toContain('Sáng');
    expect(html).toContain('Tối');
    expect(html).toContain('Hệ thống');
  });
});
