import { expect, test } from '@playwright/test';
import {
  WEB_URL,
  LiveApiClient,
  appendMetric,
  assertNoHorizontalOverflow,
  attachErrorCollector,
  buildDecree123Xml,
  getSandboxAccount,
  getSharedSandbox,
  runAxeAudit,
  uiLogin,
} from './helpers/live-stack';

test.describe('Vendor Portal Isolation, NĐ123 Precheck, Upload & CSV Statement Export', () => {
  test('@cross-browser vendor portal routes, isolation, precheck, official upload & CSV export', async ({
    page,
  }, testInfo) => {
    const sandbox = await getSharedSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');
    const vendor = getSandboxAccount(sandbox, 'vendor');
    const isChromiumDesktop = testInfo.project.name === 'chromium-desktop';

    const adminApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    expect((await adminApi.login(admin.email, admin.password)).res.status).toBe(200);
    const vendorApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    const vLogin = await vendorApi.login(vendor.email, vendor.password);
    expect(vLogin.res.status).toBe(200);
    const vendorId = String(vLogin.body?.account.vendorId ?? '');
    expect(vendorId).toBeTruthy();

    // Verify Vendor expense list is strictly isolated to own vendorId
    const vendorExpRes = await vendorApi.request('/expenses');
    expect(vendorExpRes.status).toBe(200);
    const vendorExpenses = vendorExpRes.json<{ expenses: Array<{ id: string; vendorId: string; status: string }> }>().expenses;
    for (const exp of vendorExpenses) {
      expect(exp.vendorId, `Vendor leaked expense ${exp.id} belonging to ${exp.vendorId}`).toBe(vendorId);
    }

    const errors = attachErrorCollector(page);
    await uiLogin(page, vendor.email, vendor.password);

    // Vendor must be redirected from admin routes
    await page.goto('/#users');
    await expect(page).toHaveURL(/\/#(overview|expenses)$/);

    // #vendor-submit check + overflow + Axe
    await page.goto('/#vendor-submit');
    await expect(page.getByRole('heading', { level: 1, name: /Nộp nhanh/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '#vendor-submit');
    await runAxeAudit(page, '#vendor-submit', testInfo, 'light');

    // Run full precheck + official upload only on chromium-desktop to avoid duplicate uploads across browsers
    let precheckOk = false;
    let uploadVersion: number | null = null;
    if (isChromiumDesktop) {
      const org = (await adminApi.request('/organization')).json<{
        organization: { name: string; taxCode: string };
      }>().organization;
      const vendorsList = (await adminApi.request('/vendors')).json<{
        vendors: Array<{ id: string; name: string; taxCode: string }>;
      }>().vendors;
      const myVendor = vendorsList.find(v => v.id === vendorId)!;

      // Create a fresh expense specifically for this vendor so we don't mutate seeded ones
      const expRes = await adminApi.request('/expenses', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          vendorId,
          title: `QA Vendor Quick Submit ${Date.now().toString(36)}`,
          expectedSubtotalVnd: 10_000_000,
          expectedVatVnd: 1_000_000,
          expectedTotalVnd: 11_000_000,
          vatRatePct: 10,
        }),
      });
      expect(expRes.status).toBe(201);
      const targetExp = expRes.json<{ expense: { id: string; code: string } }>().expense;

      await page.reload();
      await expect(page.getByTestId('vendor-quick-dropzone')).toBeVisible();

      // Select the newly created expense
      const selectTrigger = page.locator('button[role="combobox"]').first();
      await selectTrigger.click();
      await page.getByRole('option', { name: new RegExp(targetExp.code, 'i') }).first().click();

      const xmlBuf = buildDecree123Xml({
        number: `88${String(Date.now()).slice(-5)}`,
        sellerName: myVendor.name,
        sellerTaxCode: myVendor.taxCode,
        buyerName: org.name,
        buyerTaxCode: org.taxCode,
        subtotal: 10_000_000,
        vat: 1_000_000,
        total: 11_000_000,
        signed: true,
      });

      const dropInput = page.locator('input[type="file"]').first();
      await dropInput.setInputFiles({
        name: 'vendor-precheck.xml',
        mimeType: 'application/xml',
        buffer: xmlBuf,
      });

      const precheckPromise = page.waitForResponse(
        r => r.url().includes(`/expenses/${targetExp.id}/invoices/precheck`) && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: /Kiểm tra trước NĐ123/i }).click();
      const precheckResp = await precheckPromise;
      expect(precheckResp.status()).toBe(200);
      await expect(page.getByText(/Kết quả kiểm tra nháp/i)).toBeVisible();
      precheckOk = true;

      // Official submit
      const uploadPromise = page.waitForResponse(
        r => r.url().includes(`/expenses/${targetExp.id}/invoices/upload`) && r.request().method() === 'POST',
      );
      await page.getByRole('button', { name: /Nộp chính thức ngay/i }).click();
      const uploadResp = await uploadPromise;
      expect(uploadResp.status()).toBe(202);
      const upJson = (await uploadResp.json()) as { invoice?: { version?: number } };
      uploadVersion = upJson.invoice?.version ?? null;
      await expect(page).toHaveURL(new RegExp(`/#expenses/${targetExp.id}`), { timeout: 15_000 });
    }

    // #vendor-statements check + CSV export
    await page.goto('/#vendor-statements');
    await expect(page.getByRole('heading', { level: 1, name: /Đối soát công nợ/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, '#vendor-statements');
    await runAxeAudit(page, '#vendor-statements', testInfo, 'light');

    const csvRes = await vendorApi.request('/expenses/vendor/statements/export');
    expect(csvRes.status).toBe(200);
    expect(csvRes.buffer.length).toBeGreaterThan(20);
    const hasBom = csvRes.buffer[0] === 0xef && csvRes.buffer[1] === 0xbb && csvRes.buffer[2] === 0xbf;

    appendMetric('vendor-portal-evidence.json', {
      project: testInfo.project.name,
      vendorId,
      isolatedExpenseCount: vendorExpenses.length,
      precheckOk,
      uploadVersion,
      statementCsvBytes: csvRes.buffer.length,
      statementCsvHasUtf8Bom: hasBom,
    });

    errors.assertClean('vendor portal flow');
  });
});
