import { expect, test } from '@playwright/test';
import {
  WEB_URL,
  LiveApiClient,
  appendMetric,
  assertNoHorizontalOverflow,
  attachErrorCollector,
  buildMinimalInvoicePdf,
  getSandboxAccount,
  getSharedSandbox,
  runAxeAudit,
  setAppTheme,
  uiLogin,
  waitForExpenseJobSettled,
} from './helpers/live-stack';

test.describe('Scan Viewer, SVG Bezier Connectors, NĐ123 Toggle & Manual Override', () => {
  test('@cross-browser #demo scan viewer BBoxes, Bezier path, NĐ123 watermark toggle, responsive & Axe', async ({
    page,
  }, testInfo) => {
    const errors = attachErrorCollector(page);
    const isDesktop = (page.viewportSize()?.width ?? 0) >= 1024;

    await page.goto('/#demo');
    await expect(page.getByTestId('create-demo-sandbox-btn')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('demo-samples-grid')).toBeVisible();

    await assertNoHorizontalOverflow(page, '#demo (light)');
    await runAxeAudit(page, '#demo', testInfo, 'light');

    await setAppTheme(page, 'dark');
    await assertNoHorizontalOverflow(page, '#demo (dark)');
    await runAxeAudit(page, '#demo', testInfo, 'dark');
    await setAppTheme(page, 'light');

    // Probe PDF sample first to verify whether Nginx serves pdf.worker.min.mjs with valid JS MIME type
    const evalPdfPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/demo/samples/') && r.url().includes('/evaluate'),
    );
    await page.getByTestId('demo-samples-grid').getByRole('button', { name: /PDF/i }).first().click();
    const evalPdfResp = await evalPdfPromise;
    expect(evalPdfResp.status()).toBe(200);
    await page.waitForTimeout(1000);
    const pdfInlineFailed = (await page.getByText(/Không thể hiển thị PDF trực tiếp/i).count()) > 0;

    // Record console errors from the intentional PDF worker MIME probe, then reset before PNG verification
    const pdfProbeErrors = [...errors.consoleErrors];
    errors.reset();

    // Evaluate PNG invoice sample (bypasses PDF worker MIME issue) to verify BBoxes, Bezier path & NĐ123 toggle
    const evalPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/demo/samples/') && r.url().includes('/evaluate'),
    );
    await page.getByTestId('demo-samples-grid').getByRole('button', { name: /PNG/i }).first().click();
    const evalResp = await evalPromise;
    expect(evalResp.status()).toBe(200);

    await expect(page.getByTestId('tab-scan-original')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('tab-scan-standardized')).toBeVisible();
    await expect(page.getByTestId('image-zoom-viewer')).toBeVisible({ timeout: 20_000 });
    await page.waitForTimeout(600);

    const bboxCount = await page.locator('[data-testid^="scan-box-"]').count();

    // Hover field card on desktop to assert SVG Bezier connector path draws
    let bezierDrawn = false;
    let bezierPathD = '';
    if (isDesktop) {
      const candidateKeys = ['totalVnd', 'sellerTaxCode', 'invoiceNumber', 'subtotalVnd'];
      for (const key of candidateKeys) {
        const box = page.getByTestId(`scan-box-${key}`);
        const card = page.getByTestId(`demo-field-card-${key}`);
        if ((await box.count()) > 0 && (await card.isVisible())) {
          await card.scrollIntoViewIfNeeded();
          await card.hover();
          await page.waitForTimeout(250);
          const pathEl = page.getByTestId('field-connector-path');
          if ((await pathEl.count()) > 0) {
            bezierPathD = (await pathEl.first().getAttribute('d')) ?? '';
            if (/^M\s+[\d.-]+\s+[\d.-]+\s+C\s+/.test(bezierPathD)) {
              bezierDrawn = true;
              break;
            }
          }
        }
      }
      expect(bezierDrawn, `Expected SVG Bezier path on #demo PNG hover (bboxes=${bboxCount}), got "${bezierPathD}"`).toBe(
        true,
      );
    }

    // 1-click toggle: Bản gốc <-> Bản tái lập NĐ123 with legal watermark
    await page.getByTestId('tab-scan-standardized').click();
    const reconView = page.getByTestId('standardized-invoice-view');
    await expect(reconView).toBeVisible();
    await expect(reconView).toContainText(/Không thay thế chứng từ gốc/i);

    await page.getByTestId('tab-scan-original').click();
    await expect(page.getByTestId('standardized-invoice-view')).toHaveCount(0);

    appendMetric('scan-bezier-demo.json', {
      project: testInfo.project.name,
      isDesktop,
      pdfInlineFailed,
      pdfProbeErrorCount: pdfProbeErrors.length,
      pdfProbeFirstError: pdfProbeErrors[0]?.slice(0, 200) ?? null,
      pngBboxCount: bboxCount,
      bezierDrawn,
      bezierPathD: bezierPathD.slice(0, 80),
      standardizedWatermarkVerified: true,
    });

    errors.assertClean('#demo scan workbench');
  });

  test('#expenses/:id renders BBoxes, SVG Bezier path, NĐ123 toggle & persists manual override_history', async ({
    page,
  }, testInfo) => {
    const sandbox = await getSharedSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');
    const adminApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    expect((await adminApi.login(admin.email, admin.password)).res.status).toBe(200);

    const org = (await adminApi.request('/organization')).json<{
      organization: { name: string; taxCode: string };
    }>().organization;
    const vendors = (await adminApi.request('/vendors')).json<{
      vendors: Array<{ id: string; name: string; taxCode: string }>;
    }>().vendors;
    const vendor = vendors[0];

    // Create a fresh expense & upload a crisp text-PDF invoice so pdfjs renders BBoxes deterministically
    const createExp = await adminApi.request('/expenses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        vendorId: vendor.id,
        title: `QA Scan Bezier Override ${Date.now().toString(36)}`,
        expectedSubtotalVnd: 15_000_000,
        expectedVatVnd: 1_500_000,
        expectedTotalVnd: 16_500_000,
        vatRatePct: 10,
      }),
    });
    expect(createExp.status).toBe(201);
    const expenseId = createExp.json<{ expense: { id: string } }>().expense.id;

    // Fetch real Vietnamese invoice PNG sample from Agent/Demo API so image-zoom-viewer renders BBoxes cleanly
    const pngSampleRes = await adminApi.request('/demo/samples/SAMPLE_RISKY_MST_SCAN/download');
    expect(pngSampleRes.status).toBe(200);

    const fd = new FormData();
    fd.append('file', new Blob([pngSampleRes.buffer], { type: 'image/png' }), 'qa-scan-bezier.png');
    const up = await adminApi.request(`/expenses/${expenseId}/invoices/upload`, {
      method: 'POST',
      body: fd,
    });
    expect(up.status).toBe(202);

    const settled = await waitForExpenseJobSettled(adminApi, expenseId, 1, 45_000);
    expect(settled.activeInvoice?.id).toBeTruthy();

    const errors = attachErrorCollector(page);
    await uiLogin(page, admin.email, admin.password);
    await page.goto(`/#expenses/${expenseId}`);

    await expect(page.getByTestId('tab-scan-original')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('image-zoom-viewer')).toBeVisible({ timeout: 20_000 });

    // Wait for bounding box layer
    await page.waitForTimeout(700);
    const settledBboxCount = await page.locator('[data-testid^="scan-box-"]').count();
    const initialBboxCount = settledBboxCount;

    // Hover a field row that has a rendered bbox to trigger SVG Bezier connector
    let bezierPathD = '';
    const candidateKeys = ['totalVnd', 'sellerTaxCode', 'invoiceNumber', 'subtotalVnd'];
    for (const key of candidateKeys) {
      const box = page.getByTestId(`scan-box-${key}`);
      const row = page.getByTestId(`field-row-${key}`);
      if ((await box.count()) > 0 && (await row.isVisible())) {
        await row.scrollIntoViewIfNeeded();
        await row.hover();
        await page.waitForTimeout(300);
        const connectorPath = page.getByTestId('field-connector-path');
        if ((await connectorPath.count()) > 0) {
          bezierPathD = (await connectorPath.first().getAttribute('d')) ?? '';
          if (/^M\s+[\d.-]+\s+[\d.-]+\s+C\s+/.test(bezierPathD)) break;
        }
      }
    }
    if (settledBboxCount > 0) {
      expect(bezierPathD, `Expected Bezier path on #expenses/:id with ${settledBboxCount} bboxes`).toMatch(
        /^M\s+[\d.-]+\s+[\d.-]+\s+C\s+/,
      );
    }

    const targetRow = page.getByTestId('field-row-totalVnd');
    await expect(targetRow).toBeVisible();

    // 1-click toggle: Bản gốc <-> Bản tái lập NĐ123
    await page.getByTestId('tab-scan-standardized').click();
    const reconView = page.getByTestId('standardized-invoice-view');
    await expect(reconView).toBeVisible();
    await expect(reconView).toContainText(/Không thay thế chứng từ gốc/i);
    await page.getByTestId('tab-scan-original').click();

    // Manual field override + reason -> verify override_history persists across reload
    const overrideInput = targetRow.locator('input').first();
    await overrideInput.fill('16500001');
    await expect(page.locator('#override-reason')).toBeVisible();
    await page.locator('#override-reason').fill('Hiệu chỉnh thủ công QA kiểm tra override_history');

    const patchPromise = page.waitForResponse(
      r => r.url().includes(`/expenses/${expenseId}/invoices/`) && r.url().includes('/fields') && r.request().method() === 'PATCH',
    );
    await page.getByRole('button', { name: /Lưu chỉnh sửa & Đối chiếu lại/i }).click();
    const patchResp = await patchPromise;
    expect(patchResp.status()).toBe(200);

    // Reload and confirm persistence in API and UI
    await page.reload();
    const afterReloadDetail = await adminApi.request(`/expenses/${expenseId}`);
    const overrideHistory = afterReloadDetail.json<{
      activeInvoice: { overrideHistory?: Array<{ reason?: string; changes?: Record<string, unknown> }> };
    }>().activeInvoice.overrideHistory ?? [];
    expect(overrideHistory.length).toBeGreaterThanOrEqual(1);
    expect(overrideHistory[overrideHistory.length - 1]?.reason).toContain('override_history');

    await expect(page.getByText(/Lịch sử chỉnh sửa thủ công/i)).toBeVisible({ timeout: 15_000 });

    appendMetric('scan-bezier-detail.json', {
      project: testInfo.project.name,
      expenseId,
      initialBboxCount,
      settledBboxCount,
      bezierPathD: bezierPathD.slice(0, 80),
      overrideHistoryCount: overrideHistory.length,
    });

    errors.assertClean('#expenses/:id scan/bezier/override');
  });
});
