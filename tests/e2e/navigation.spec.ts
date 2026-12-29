import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

const adminAccount = {
  id: '12345678-1234-4234-8234-123456789abc',
  email: 'admin@verune.vn',
  fullName: 'Quản trị viên doanh nghiệp',
  role: 'admin',
  organizationId: '12345678-1234-4234-8234-123456789abb',
  organizationName: 'Công ty Cổ phần Verune Việt Nam',
  vendorId: null,
};

async function mockAuthenticatedPortal(page: Page, role: 'admin' | 'accountant' | 'vendor' = 'admin') {
  const account = {
    ...adminAccount,
    role,
    vendorId: role === 'vendor' ? '22345678-1234-4234-8234-123456789abc' : null,
  };
  await page.route('**/api/v1/**', route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname.endsWith('/auth/session') || pathname.endsWith('/auth/login')) {
      return route.fulfill({ json: { authenticated: true, account, csrfToken: 'a'.repeat(64) } });
    }
    if (pathname.endsWith('/expenses/dashboard')) {
      return route.fulfill({
        json: {
          totalExpenses: 3,
          pendingReview: 1,
          approvedCount: 1,
          matchedRatePct: 66.7,
          fraudAlertCount: 1,
          totalExpectedVnd: 51_700_000,
          statusCounts: { assigned: 1, mismatch: 1, approved: 1 },
          activityDays: [{ date: '2026-12-24', count: 2 }],
          actionableExpenses: [],
        },
      });
    }
    if (pathname.endsWith('/expenses/sidebar-counts')) {
      return route.fulfill({ json: { reviewQueue: 1, fraudAlerts: 1, unreadNotifications: 0 } });
    }
    if (pathname.endsWith('/expenses/fraud-alerts')) {
      return route.fulfill({
        json: {
          items: [],
          counts: { total: 0, critical: 0, high: 0, medium: 0, low: 0 },
        },
      });
    }
    if (pathname.endsWith('/expenses/reports/summary')) {
      return route.fulfill({
        json: {
          period: { from: null, to: null },
          totals: {
            expenseCount: 0,
            approvedCount: 0,
            pendingCount: 0,
            matchedRatePct: 0,
            fraudCount: 0,
            subtotalVnd: 0,
            vatVnd: 0,
            totalVnd: 0,
            deductibleCount: 0,
            deductibleSubtotalVnd: 0,
            deductibleVatVnd: 0,
            deductibleTotalVnd: 0,
            pendingVatVnd: 0,
            ineligibleVatVnd: 0,
          },
          byVendor: [],
          vatRegister: [],
          apAging: [],
          cashflowForecast: [],
        },
      });
    }
    if (pathname.endsWith('/expenses/vendor/portal')) {
      return route.fulfill({
        json: {
          vendor: null,
          kpis: {
            totalAssigned: 0,
            urgentActionCount: 0,
            processingCount: 0,
            approvedCount: 0,
            approvedTotalVnd: 0,
            pendingTotalVnd: 0,
            firstPassRatePct: 0,
          },
          urgentExpenses: [],
          invoiceHistory: [],
        },
      });
    }
    if (pathname.endsWith('/expenses')) return route.fulfill({ json: { expenses: [] } });
    if (pathname.endsWith('/vendors')) return route.fulfill({ json: { vendors: [] } });
    if (pathname.endsWith('/watchlist')) return route.fulfill({ json: { entries: [] } });
    if (pathname.endsWith('/audit-events')) return route.fulfill({ json: { events: [], total: 0, hasMore: false } });
    if (pathname.endsWith('/admin/users')) return route.fulfill({ json: { users: [] } });
    if (pathname.endsWith('/organization')) {
      return route.fulfill({
        json: {
          organization: {
            id: account.organizationId,
            name: account.organizationName,
            taxCode: '0109998888',
            status: 'active',
            createdAt: '2026-12-19T00:00:00Z',
          },
        },
      });
    }
    if (pathname.endsWith('/notifications')) {
      return route.fulfill({ json: { notifications: [], unreadCount: 0 } });
    }
    if (pathname.endsWith('/me/preferences')) {
      return route.fulfill({
        json: {
          preferences: { theme: 'light', palette: 'pine', ocrConfidenceThreshold: 85, locale: 'vi' },
          reviewPolicy: { ocrRequiredThreshold: 85 },
        },
      });
    }
    return route.fulfill({ json: {} });
  });
}

test('admin navigates across all current workspace routes without overflow or WCAG AA violations', async ({ page }) => {
  await mockAuthenticatedPortal(page, 'admin');
  const checks: Array<[string, RegExp]> = [
    ['/#overview', /Tổng quan/i],
    ['/#expenses', /Chi phí & Hóa đơn/i],
    ['/#review-queue', /Hàng đợi rà soát/i],
    ['/#fraud-center', /Fraud Shield/i],
    ['/#reports', /Báo cáo/i],
    ['/#vendors', /Nhà cung cấp/i],
    ['/#audit', /kiểm toán SHA-256/i],
    ['/#users', /Thành viên/i],
    ['/#notifications', /thông báo/i],
    ['/#guide', /Hướng dẫn/i],
    ['/#settings/account', /Cài đặt/i],
  ];

  for (const [hash, headingRe] of checks) {
    await page.goto(hash);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(headingRe);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow, `Horizontal overflow on ${hash}`).toBeLessThanOrEqual(1);
  }

  // Spot-check Axe WCAG 2.1 AA on overview & settings
  for (const hash of ['/#overview', '/#expenses', '/#settings/account']) {
    await page.goto(hash);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const result = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
      .analyze();
    expect(result.violations, `WCAG AA violations on ${hash}`).toEqual([]);
  }
});

test('vendor can access portal routes and is redirected from admin routes', async ({ page }) => {
  await mockAuthenticatedPortal(page, 'vendor');
  await page.goto('/#users');
  await expect(page).toHaveURL(/\/#(overview|expenses)$/);
  await page.goto('/#vendor-submit');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.goto('/#vendor-statements');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
});
