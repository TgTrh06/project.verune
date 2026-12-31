import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  attachErrorCollector,
  getSandboxAccount,
  getSharedSandbox,
  runAxeAudit,
  uiLogin,
} from './helpers/live-stack';

test.describe('DateInput dd/mm/yyyy, Filters, DataPagination & UserMenu Theme Switcher', () => {
  test('@cross-browser verifies UserMenu theme switcher, DateInput calendar, uniform actions, filters, pagination & Axe AA', async ({
    page,
  }, testInfo) => {
    const sandbox = await getSharedSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');
    const isMobile = (page.viewportSize()?.width ?? 0) < 768;
    const errors = attachErrorCollector(page);

    await uiLogin(page, admin.email, admin.password);

    // 1. Topbar no longer renders standalone ThemeToggle across ALL screen sizes
    await expect(page.getByTestId('theme-toggle-btn')).toHaveCount(0);

    // Theme switcher lives inside UserMenuPopover and switches theme cleanly
    await page.getByTestId('user-menu-trigger').click();
    await expect(page.getByTestId('theme-compact-switcher')).toBeVisible();
    await page.getByTestId('theme-option-dark').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('dark');
    await page.getByTestId('theme-option-light').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).toBe('light');
    await page.keyboard.press('Escape');

    // 2. #reports DateInput dd/mm/yyyy + auto-slash + right-aligned calendar popover + DataPagination
    await page.goto('/#reports');
    await expect(page.getByRole('heading', { level: 1, name: /Báo cáo/i })).toBeVisible({ timeout: 15_000 });
    const fromInput = page.getByTestId('report-from-date');
    await expect(fromInput).toHaveAttribute('placeholder', 'dd/mm/yyyy');
    await fromInput.fill('21052026');
    await expect(fromInput).toHaveValue('21/05/2026');

    await page.getByTestId('report-from-date-trigger').click();
    const calendar = page.getByRole('dialog', { name: /Lịch chọn ngày|Date picker calendar/i });
    await expect(calendar).toBeVisible();
    await expect(calendar).toContainText('T2');
    await calendar.getByRole('button', { name: /Xóa|Clear/i }).click();
    await expect(fromInput).toHaveValue('');

    // Verify header mobile secondary menu on #reports
    if (isMobile) {
      await expect(page.getByTestId('reports-mobile-actions')).toBeVisible();
      await expect(page.getByTestId('export-xlsx-btn')).toBeVisible();
      await page.getByTestId('reports-mobile-actions').click();
      await expect(page.getByRole('menuitem', { name: /MISA CSV/i })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    await assertNoHorizontalOverflow(page, '#reports (ui-ux-polish)');
    await runAxeAudit(page, '#reports (ui-ux-polish)', testInfo, 'light');

    // 3. #expenses: hybrid 2-tier filter (Popover on Desktop / Sheet on Mobile) + chips + DataPagination + URL sync
    await page.goto('/#expenses');
    await expect(page.getByRole('heading', { level: 1, name: /Chi phí/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('data-pagination')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('pagination-page-size')).toBeVisible();

    await page.getByTestId('list-filter-trigger').click();
    const filterContainer = isMobile
      ? page.getByRole('dialog', { name: /Lọc chi phí nâng cao|Advanced Expense Filters/i })
      : page.getByTestId('list-filter-popover');
    await expect(filterContainer).toBeVisible();
    await filterContainer.getByRole('button', { name: /5–20tr|5–20M/i }).click();
    await filterContainer.getByRole('button', { name: /Xong|Done/i }).click();

    await expect(page.getByTestId('active-filter-chips')).toBeVisible();
    await expect(page.getByTestId('filter-chip-amount')).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.location.hash)).toContain('minAmt=5000000');

    await page.getByTestId('filter-clear-all').click();
    await expect(page.getByTestId('active-filter-chips')).toHaveCount(0);
    await assertNoHorizontalOverflow(page, '#expenses (ui-ux-polish)');

    // 4. #users: 100% ⋯ menu on Mobile (incl. self) AND uniform 3-column bordered buttons on Desktop + DataPagination
    await page.goto('/#users');
    await expect(page.getByRole('heading', { level: 1, name: /Thành viên/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('data-pagination')).toBeVisible({ timeout: 15_000 });
    if (isMobile) {
      const overflowMenus = page.locator('[data-testid^="user-mobile-menu-"]');
      await expect(overflowMenus.first()).toBeVisible({ timeout: 15_000 });
      const count = await overflowMenus.count();
      expect(count).toBeGreaterThanOrEqual(3); // admin(self) + accountant + vendor
      await overflowMenus.first().click();
      await expect(page.getByRole('menuitem', { name: /Đổi mật khẩu|Reset password/i })).toBeVisible();
      await page.keyboard.press('Escape');
    } else {
      const desktopGroups = page.locator('[data-testid^="user-desktop-actions-"]');
      await expect(desktopGroups.first()).toBeVisible({ timeout: 15_000 });
      const groupCount = await desktopGroups.count();
      expect(groupCount).toBeGreaterThanOrEqual(3);
      for (let i = 0; i < groupCount; i += 1) {
        await expect(desktopGroups.nth(i).locator('button')).toHaveCount(3);
      }
      // At least one row has a rose-alert lock button
      const lockBtn = desktopGroups.locator('button', { hasText: /Khóa|Lock/i }).first();
      await expect(lockBtn).toHaveClass(/text-rose/);
    }
    await assertNoHorizontalOverflow(page, '#users (ui-ux-polish)');
    await runAxeAudit(page, '#users (ui-ux-polish)', testInfo, 'light');

    // 5. #audit: header mobile secondary menu + server-side DataPagination
    await page.goto('/#audit');
    await expect(page.getByRole('heading', { level: 1, name: /kiểm toán SHA-256/i })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('data-pagination')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('pagination-range')).toBeVisible();
    if (isMobile) {
      await expect(page.getByTestId('audit-mobile-actions')).toBeVisible();
      await page.getByTestId('audit-mobile-actions').click();
      await expect(page.getByRole('menuitem', { name: /Xuất CSV/i })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    await assertNoHorizontalOverflow(page, '#audit (ui-ux-polish)');

    errors.assertClean('ui-ux-polish');
  });
});
