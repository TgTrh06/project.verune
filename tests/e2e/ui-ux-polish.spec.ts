import { expect, test } from '@playwright/test';
import {
  assertNoHorizontalOverflow,
  attachErrorCollector,
  getSandboxAccount,
  getSharedSandbox,
  runAxeAudit,
  uiLogin,
} from './helpers/live-stack';

test.describe('DateInput dd/mm/yyyy, Mobile RowActionMenu & UserMenu Theme Switcher', () => {
  test('@cross-browser verifies UserMenu theme switcher, DateInput calendar, mobile menus & Axe AA', async ({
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

    // 2. #reports DateInput dd/mm/yyyy + auto-slash + right-aligned calendar popover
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

    // 3. #users mobile: own admin keeps single right-aligned button; others use ⋯ combo menu
    await page.goto('/#users');
    await expect(page.getByRole('heading', { level: 1, name: /Thành viên/i })).toBeVisible({ timeout: 15_000 });
    if (isMobile) {
      const overflowMenus = page.locator('[data-testid^="user-mobile-menu-"]');
      await expect(overflowMenus.first()).toBeVisible({ timeout: 15_000 });
      const count = await overflowMenus.count();
      expect(count).toBeGreaterThanOrEqual(2); // accountant + vendor
      await overflowMenus.first().click();
      await expect(page.getByRole('menuitem', { name: /Đổi mật khẩu|Reset password/i })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    await assertNoHorizontalOverflow(page, '#users (ui-ux-polish)');
    await runAxeAudit(page, '#users (ui-ux-polish)', testInfo, 'light');

    // 4. #audit header mobile secondary menu
    await page.goto('/#audit');
    await expect(page.getByRole('heading', { level: 1, name: /kiểm toán SHA-256/i })).toBeVisible({ timeout: 15_000 });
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
