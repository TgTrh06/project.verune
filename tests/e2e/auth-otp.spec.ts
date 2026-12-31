import { expect, test } from '@playwright/test';
import {
  WEB_URL,
  LiveApiClient,
  appendMetric,
  assertNoHorizontalOverflow,
  attachErrorCollector,
  fetchLatestOtpFromMailpit,
  getSandboxAccount,
  getSharedSandbox,
  runAxeAudit,
  setAppTheme,
} from './helpers/live-stack';

test.describe('Auth & Real Mailpit OTP Password Reset', () => {
  test('@cross-browser login page smoke, invalid password 401, responsive & Axe', async ({ page }, testInfo) => {
    // Note: app logs structured console.error "{event: login_failed, area: auth}" on expected 401 (documented as P3)
    const errors = attachErrorCollector(page, { ignoreStatuses: [401], ignorePatterns: [/login_failed/] });

    await page.goto('/#login');
    await expect(page.getByRole('heading', { level: 1, name: /Đăng nhập Verune/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '#login (light)');
    await runAxeAudit(page, '#login', testInfo, 'light');

    await setAppTheme(page, 'dark');
    await assertNoHorizontalOverflow(page, '#login (dark)');
    await runAxeAudit(page, '#login', testInfo, 'dark');
    await setAppTheme(page, 'light');

    // Invalid password -> real API 401
    const loginRespPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/auth/login') && r.request().method() === 'POST',
    );
    await page.locator('input[name="email"]').fill('nonexistent.qa@demo.verune.vn');
    await page.locator('input[name="password"]').fill('WrongPassword!2026');
    await page.getByTestId('auth-submit-btn').click();
    const loginResp = await loginRespPromise;
    expect(loginResp.status()).toBe(401);
    await expect(page.locator('[role="alert"]')).toBeVisible();

    errors.assertClean('#login invalid password');
  });

  test('login -> workspace -> logout -> session revoked', async ({ page }) => {
    const sandbox = await getSharedSandbox();
    const accountant = getSandboxAccount(sandbox, 'accountant');
    const errors = attachErrorCollector(page);

    await page.goto('/#login');
    await page.locator('input[name="email"]').fill(accountant.email);
    await page.locator('input[name="password"]').fill(accountant.password);
    await page.getByTestId('auth-submit-btn').click();
    await expect(page).toHaveURL(/\/#(overview|expenses)/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();

    // Logout via API with session cookie & verify redirected to login
    const logoutRes = await page.request.post(`${WEB_URL}/api/v1/auth/logout`, {
      headers: { origin: WEB_URL },
    });
    expect([204, 403, 401]).toContain(logoutRes.status());

    // Actually trigger clean logout using browser cookies + X-XSRF-TOKEN
    const sessionCheck = await page.request.get(`${WEB_URL}/api/v1/auth/session`);
    const sessionBody = (await sessionCheck.json()) as { authenticated: boolean; csrfToken?: string };
    if (sessionBody.authenticated && sessionBody.csrfToken) {
      const logoutWithCsrf = await page.request.post(`${WEB_URL}/api/v1/auth/logout`, {
        headers: { origin: WEB_URL, 'x-xsrf-token': sessionBody.csrfToken },
      });
      expect(logoutWithCsrf.status()).toBe(204);
    }

    const afterLogout = await page.request.get(`${WEB_URL}/api/v1/auth/session`);
    const afterBody = (await afterLogout.json()) as { authenticated: boolean };
    expect(afterBody.authenticated).toBe(false);

    await page.goto('/#overview');
    await page.reload();
    await expect(page.locator('input[name="email"]')).toBeVisible({ timeout: 15_000 });

    errors.assertClean('login/logout flow');
  });

  test('forgot password -> Mailpit 6-digit OTP -> verify -> reset -> old session revoked (401) & new password logs in', async ({
    page,
  }, testInfo) => {
    const sandbox = await getSharedSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');

    // Create a fresh isolated user via Admin API (never touch bootstrap admin@verune.vn!)
    const adminApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    const adminLogin = await adminApi.login(admin.email, admin.password);
    expect(adminLogin.res.status).toBe(200);

    const uniqueSuffix = Date.now().toString(36);
    const targetEmail = `otp.qa.${uniqueSuffix}@demo.verune.vn`;
    const initialPassword = 'InitialQaPassword!2026';
    const newPassword = 'ResetQaPassword!2026';

    const createUserRes = await adminApi.request('/admin/users', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email: targetEmail,
        fullName: 'QA OTP Tester',
        role: 'accountant',
        password: initialPassword,
      }),
    });
    expect(createUserRes.status, `create user failed: ${createUserRes.text}`).toBe(201);

    // Log in with initial password in a separate API client to hold an active "old session" cookie
    const oldSessionApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    const oldLogin = await oldSessionApi.login(targetEmail, initialPassword);
    expect(oldLogin.res.status).toBe(200);
    const beforeResetCheck = await oldSessionApi.request('/expenses');
    expect(beforeResetCheck.status).toBe(200);

    const startedAt = Date.now();
    const errors = attachErrorCollector(page, { ignoreStatuses: [401] });

    // Drive Forgot Password UI
    await page.goto('/#login');
    await page.getByTestId('forgot-password-btn').click();
    const forgotEmailInput = page.locator('input[type="email"]');
    await expect(forgotEmailInput).toBeVisible();
    await page.waitForTimeout(200);
    await forgotEmailInput.fill(targetEmail);
    await expect(forgotEmailInput).toHaveValue(targetEmail);

    const forgotRespPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/auth/forgot-password') && r.request().method() === 'POST',
    );
    await page.getByTestId('forgot-send-code-btn').click();
    const forgotResp = await forgotRespPromise;
    expect(forgotResp.status()).toBe(200);

    // Capture real 6-digit OTP from Mailpit
    const mail = await fetchLatestOtpFromMailpit(targetEmail, startedAt);
    expect(mail.otp).toMatch(/^\d{6}$/);

    // Fill 6-digit OtpMorphPill inputs
    const verifyRespPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/auth/verify-reset-code') && r.request().method() === 'POST',
    );
    for (let i = 0; i < 6; i++) {
      await page.getByLabel(`Chữ số thứ ${i + 1} trên 6`).fill(mail.otp[i]);
    }
    const verifyResp = await verifyRespPromise;
    expect(verifyResp.status()).toBe(200);

    // New password form revealed
    await expect(page.getByRole('heading', { level: 1, name: /Đặt mật khẩu mới/i })).toBeVisible();
    await page.locator('#reset-new-password').fill(newPassword);
    await page.locator('#reset-confirm-password').fill(newPassword);

    const resetRespPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/auth/reset-password') && r.request().method() === 'POST',
    );
    await page.getByTestId('reset-password-submit-btn').click();
    const resetResp = await resetRespPromise;
    expect(resetResp.status()).toBe(200);
    await expect(page.getByTestId('auth-success-notice')).toBeVisible();

    // Assert OLD session cookie is revoked (401)
    const afterResetOldSession = await oldSessionApi.request('/expenses');
    expect(afterResetOldSession.status).toBe(401);

    // Assert old password fails with 401
    const oldPwdRetry = await new LiveApiClient(`${WEB_URL}/api/v1`).login(targetEmail, initialPassword);
    expect(oldPwdRetry.res.status).toBe(401);

    // Assert new password logs in via UI
    await page.locator('input[name="email"]').fill(targetEmail);
    await page.locator('input[name="password"]').fill(newPassword);
    await page.getByTestId('auth-submit-btn').click();
    await expect(page).toHaveURL(/\/#(overview|expenses)/, { timeout: 20_000 });

    appendMetric('auth-otp-evidence.json', {
      project: testInfo.project.name,
      email: targetEmail,
      mailpitMessageId: mail.messageId,
      mailpitSubject: mail.subject,
      otpLength: mail.otp.length,
      oldSessionStatusAfterReset: afterResetOldSession.status,
      oldPasswordRetryStatus: oldPwdRetry.res.status,
      newPasswordLoginOk: true,
    });

    errors.assertClean('forgot-password OTP reset flow');
  });
});
