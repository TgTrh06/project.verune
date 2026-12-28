import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { AuthSession } from '../../shared/auth/auth';
import { TooltipProvider } from '../../shared/components/ui';
import { PublicStageShell } from '../PublicStageShell';
import { getMobileBottomNavItems, getNavigationItemsForRole } from '../router';
import { AppSidebar } from './AppSidebar';

const adminSession: AuthSession = {
  subject: '12345678-1234-4234-8234-123456789abc',
  email: 'admin@verune.vn',
  fullName: 'Quản trị viên',
  role: 'admin',
  organizationId: '22345678-1234-4234-8234-123456789abc',
  organizationName: 'Verune Corp',
  vendorId: null,
};

describe('AppSidebar & PublicStageShell Ocean Teal craft', () => {
  it('renders left Aqua Teal accent bar on active sidebar tab and gradient hairline group titles', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <AppSidebar
          session={adminSession}
          items={getNavigationItemsForRole('admin')}
          route={{ view: 'users' }}
          compact={false}
          toggle={vi.fn()}
          navigate={vi.fn()}
        />
      </TooltipProvider>,
    );

    expect(html).toContain('data-sidebar-active-pill="true"');
    expect(html).toContain('data-sidebar-accent-bar="true"');
    expect(html).toContain('data-sidebar-group-heading="true"');
    expect(html).toContain('Vận hành');
    expect(html).toContain('Kiểm soát');
    expect(html).toContain('Quản trị');
    expect(html).not.toContain('Kiểm soát &amp; Báo cáo');
    for (const label of [
      'Tổng quan',
      'Hóa đơn',
      'Rà soát',
      'Fraud Shield',
      'Báo cáo GTGT',
      'Nhà cung cấp',
      'Kiểm toán',
      'Thành viên',
      'Thông báo',
      'Hướng dẫn',
      'Cài đặt',
    ]) {
      expect(html).toContain(label);
    }
  });

  it('keeps all navigation tab titles concise, ampersand-free, and searchable with legacy terms', () => {
    const roles = ['admin', 'accountant', 'vendor'] as const;
    const allItems = roles.flatMap(role => getNavigationItemsForRole(role));

    for (const item of allItems) {
      expect(item.label).not.toContain('&');
      expect(item.labelEn).not.toContain('&');
      expect(item.group ?? '').not.toContain('&');
      expect(item.groupEn ?? '').not.toContain('&');
      expect(item.label.length).toBeLessThanOrEqual(14);
      expect(item.labelEn.length).toBeLessThanOrEqual(14);
    }

    const joinedKeywords = allItems.map(item => item.searchKeywords ?? '').join(' ');
    for (const legacyTerm of ['watchlist', 'nd123', 'bang ke', 'phan quyen', 'hang doi', 'nhat ky']) {
      expect(joinedKeywords).toContain(legacyTerm);
    }
  });

  it('renders PublicStageShell with persistent Ocean Teal backdrop across login and demo views', () => {
    const loginHtml = renderToStaticMarkup(
      <PublicStageShell view="login" direction={1}>
        <div>Login content</div>
      </PublicStageShell>,
    );
    expect(loginHtml).toContain('data-testid="public-stage-shell"');
    expect(loginHtml).toContain('data-stage-view="login"');
    expect(loginHtml).toContain('/login-stage-vero.webp');
    expect(loginHtml).toContain('Login content');

    const demoHtml = renderToStaticMarkup(
      <PublicStageShell view="demo" direction={-1}>
        <div>Demo content</div>
      </PublicStageShell>,
    );
    expect(demoHtml).toContain('data-stage-view="demo"');
    expect(demoHtml).toContain('Demo content');
  });

  it('returns exact role-specific mobile bottom nav items (Admin 5, Accountant 5, Vendor 4)', () => {
    expect(getMobileBottomNavItems('admin').map(i => i.key)).toEqual([
      'overview',
      'expenses',
      'review-queue',
      'fraud-center',
      'settings',
    ]);
    expect(getMobileBottomNavItems('accountant').map(i => i.key)).toEqual([
      'overview',
      'expenses',
      'review-queue',
      'fraud-center',
      'reports',
    ]);
    expect(getMobileBottomNavItems('vendor').map(i => i.key)).toEqual([
      'overview',
      'vendor-submit',
      'vendor-statements',
      'notifications',
    ]);
  });
});
