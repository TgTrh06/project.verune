import { expect, test } from '@playwright/test';
import {
  WEB_URL,
  LiveApiClient,
  appendMetric,
  assertNoHorizontalOverflow,
  attachErrorCollector,
  getSandboxAccount,
  getSharedSandbox,
  runAxeAudit,
  setAppTheme,
  uiLogin,
} from './helpers/live-stack';

test.describe('Admin Reports, SHA-256 Audit Chain, AI Monitor & Cross-Browser Sweep', () => {
  test('reports TT80 summary + XLSX & MISA CSV download, audit SHA-256 verify, AI monitor + benchmark', async ({
    page,
  }, testInfo) => {
    const sandbox = await getSharedSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');
    const adminApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    expect((await adminApi.login(admin.email, admin.password)).res.status).toBe(200);

    const errors = attachErrorCollector(page);
    await uiLogin(page, admin.email, admin.password);

    // 1. #reports TT80 summary + XLSX & MISA CSV downloads
    await page.goto('/#reports');
    await expect(page.getByRole('heading', { level: 1, name: /Báo cáo/i })).toBeVisible();
    await expect(page.getByText(/Thuế GTGT đủ ĐK khấu trừ/i)).toBeVisible();
    await expect(page.getByTestId('export-xlsx-btn')).toBeVisible();

    const xlsxRes = await adminApi.request('/expenses/reports/export?format=xlsx');
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.buffer.length).toBeGreaterThan(1000);
    // OOXML XLSX files are ZIP containers starting with PK\x03\x04
    const isOoxmlZip =
      xlsxRes.buffer[0] === 0x50 &&
      xlsxRes.buffer[1] === 0x4b &&
      xlsxRes.buffer[2] === 0x03 &&
      xlsxRes.buffer[3] === 0x04;
    expect(isOoxmlZip, 'XLSX export must start with PK\\x03\\x04 OOXML header').toBe(true);

    const misaRes = await adminApi.request('/expenses/reports/export?format=misa_csv');
    expect(misaRes.status).toBe(200);
    expect(misaRes.buffer.length).toBeGreaterThan(20);
    const misaHasBom =
      misaRes.buffer[0] === 0xef && misaRes.buffer[1] === 0xbb && misaRes.buffer[2] === 0xbf;
    expect(misaHasBom, 'MISA CSV must start with UTF-8 BOM').toBe(true);

    // 2. #audit SHA-256 chain verify
    await page.goto('/#audit');
    await expect(page.getByRole('heading', { level: 1, name: /kiểm toán SHA-256/i })).toBeVisible();

    const verifyPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/audit-events/verify') && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /Xác minh chuỗi băm/i }).click();
    const verifyResp = await verifyPromise;
    expect(verifyResp.status()).toBe(200);
    const verifyJson = (await verifyResp.json()) as { valid: boolean; checkedCount: number; brokenAtSeq?: number | null };
    expect(verifyJson.valid, `SHA-256 chain broken: ${JSON.stringify(verifyJson)}`).toBe(true);
    expect(verifyJson.checkedCount).toBeGreaterThan(0);
    await expect(page.getByText(/Chuỗi băm SHA-256 hợp lệ/i)).toBeVisible();

    // 3. #settings/monitor read-only AI monitor + Benchmark trigger
    await page.goto('/#settings/monitor');
    await expect(page.getByTestId('agent-monitor-panel')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('run-benchmark-btn')).toBeVisible();

    const benchmarkPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/admin/agent/benchmark') && r.request().method() === 'POST',
    );
    await page.getByTestId('run-benchmark-btn').click();
    const benchmarkResp = await benchmarkPromise;
    expect(benchmarkResp.status()).toBe(200);
    const benchmarkJson = (await benchmarkResp.json()) as {
      passedCases: number;
      totalCases: number;
      fieldAccuracyPct: number;
      gates?: { allPassed?: boolean };
    };
    await expect(page.getByTestId('benchmark-results')).toBeVisible({ timeout: 30_000 });

    appendMetric('admin-audit-reports-evidence.json', {
      project: testInfo.project.name,
      xlsxBytes: xlsxRes.buffer.length,
      xlsxIsOoxmlZip: isOoxmlZip,
      misaCsvBytes: misaRes.buffer.length,
      misaCsvHasUtf8Bom: misaHasBom,
      auditChainValid: verifyJson.valid,
      auditCheckedCount: verifyJson.checkedCount,
      benchmarkPassedCases: benchmarkJson.passedCases,
      benchmarkTotalCases: benchmarkJson.totalCases,
      benchmarkFieldAccuracyPct: benchmarkJson.fieldAccuracyPct,
      benchmarkAllGatesPassed: benchmarkJson.gates?.allPassed ?? null,
    });

    errors.assertClean('admin reports/audit/monitor');
  });

  test('@cross-browser authenticated admin workspace responsive & light/dark Axe WCAG 2.1 AA sweep', async ({
    page,
  }, testInfo) => {
    const sandbox = await getSharedSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');
    const errors = attachErrorCollector(page);

    await uiLogin(page, admin.email, admin.password);

    const routes: Array<{ hash: string; axe: boolean }> = [
      { hash: '/#overview', axe: true },
      { hash: '/#expenses', axe: true },
      { hash: '/#review-queue', axe: false },
      { hash: '/#fraud-center', axe: true },
      { hash: '/#reports', axe: true },
      { hash: '/#vendors', axe: false },
      { hash: '/#audit', axe: false },
      { hash: '/#users', axe: false },
      { hash: '/#settings/account', axe: true },
    ];

    for (const r of routes) {
      await page.goto(r.hash);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page, `${r.hash} (light)`);
      if (r.axe) {
        await runAxeAudit(page, r.hash, testInfo, 'light');
      }
    }

    // Dark theme sweep on primary views
    await setAppTheme(page, 'dark');
    for (const hash of ['/#overview', '/#expenses', '/#reports', '/#settings/account']) {
      await page.goto(hash);
      await expect(page.getByRole('heading', { level: 1 })).toBeVisible({ timeout: 15_000 });
      await assertNoHorizontalOverflow(page, `${hash} (dark)`);
      await runAxeAudit(page, hash, testInfo, 'dark');
    }

    errors.assertClean('admin responsive & Axe sweep');
  });
});
