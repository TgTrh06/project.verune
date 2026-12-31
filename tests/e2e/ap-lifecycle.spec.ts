import { expect, test } from '@playwright/test';
import {
  WEB_URL,
  LiveApiClient,
  appendMetric,
  attachErrorCollector,
  buildDecree123Xml,
  createFreshSandbox,
  getSandboxAccount,
  uiLogin,
  waitForExpenseJobSettled,
} from './helpers/live-stack';

test.describe('Full AP Lifecycle (3 Roles + Async PG17 Worker + Fraud Shield + SoD)', () => {
  test('create expense -> upload v1 (fraud) -> worker OCR & SSE -> accountant propose -> SoD block -> admin reject -> upload v2 -> admin approve', async ({
    page,
  }, testInfo) => {
    // Use a dedicated fresh sandbox org so SoD policy mutations never affect other specs
    const sandbox = await createFreshSandbox();
    const admin = getSandboxAccount(sandbox, 'admin');
    const accountant = getSandboxAccount(sandbox, 'accountant');

    const adminApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    expect((await adminApi.login(admin.email, admin.password)).res.status).toBe(200);

    const accApi = new LiveApiClient(`${WEB_URL}/api/v1`);
    expect((await accApi.login(accountant.email, accountant.password)).res.status).toBe(200);

    const orgRes = await adminApi.request('/organization');
    expect(orgRes.status).toBe(200);
    const org = orgRes.json<{ organization: { name: string; taxCode: string; approvalPolicy?: Record<string, unknown> } }>()
      .organization;

    const vendorsRes = await adminApi.request('/vendors');
    expect(vendorsRes.status).toBe(200);
    const vendors = vendorsRes.json<{ vendors: Array<{ id: string; name: string; taxCode: string }> }>().vendors;
    const vendor = vendors.find(v => v.taxCode === '0312456782') ?? vendors[0];
    expect(vendor).toBeTruthy();

    const errors = attachErrorCollector(page);

    // 1. Admin creates expense via UI
    await uiLogin(page, admin.email, admin.password);
    await page.goto('/#expenses');
    await expect(page.getByRole('heading', { level: 1, name: /Chi phí & Hóa đơn/i })).toBeVisible();
    await page.getByTestId('create-expense-btn').click();

    const expenseTitle = `QA AP Lifecycle ${Date.now().toString(36)}`;
    const expectedSubtotal = 20_000_000;
    const expectedVat = 2_000_000;
    const expectedTotal = 22_000_000;

    await page.locator('#exp-title').fill(expenseTitle);
    // Select vendor in custom AppSelect if not preselected
    const vendorTrigger = page.locator('#exp-vendor');
    if (await vendorTrigger.isVisible()) {
      await vendorTrigger.click();
      await page.getByRole('option', { name: new RegExp(vendor.name.slice(0, 12), 'i') }).first().click();
    }
    await page.locator('#exp-sub').fill(String(expectedSubtotal));
    await page.locator('#exp-vat').fill(String(expectedVat));

    const createExpPromise = page.waitForResponse(
      r => r.url().includes('/api/v1/expenses') && r.request().method() === 'POST' && !r.url().includes('/parse-draft'),
    );
    await page.getByRole('dialog').getByRole('button', { name: /Tạo khoản chi/i }).click();
    const createExpResp = await createExpPromise;
    expect(createExpResp.status()).toBe(201);
    const createdBody = (await createExpResp.json()) as { expense: { id: string; code: string } };
    const expenseId = createdBody.expense.id;

    // 2. Navigate to detail & upload v1 XML invoice missing digital signature (triggers Fraud Shield)
    await page.goto(`/#expenses/${expenseId}`);
    await expect(page.getByRole('heading', { level: 1 })).toContainText(createdBody.expense.code);

    const v1Xml = buildDecree123Xml({
      number: '0009001',
      sellerName: vendor.name,
      sellerTaxCode: vendor.taxCode,
      buyerName: org.name,
      buyerTaxCode: org.taxCode,
      subtotal: expectedSubtotal,
      vat: expectedVat,
      total: expectedTotal,
      signed: false, // triggers MISSING_DIGITAL_SIGNATURE Fraud Shield alert
    });

    const uploadV1Promise = page.waitForResponse(
      r => r.url().includes(`/expenses/${expenseId}/invoices/upload`) && r.request().method() === 'POST',
    );
    const fileInput = page.locator('input[type="file"]').first();
    await fileInput.setInputFiles({
      name: 'invoice-v1-missing-sig.xml',
      mimeType: 'application/xml',
      buffer: v1Xml,
    });
    const uploadV1Resp = await uploadV1Promise;
    expect(uploadV1Resp.status()).toBe(202);

    // Wait for async PG17 worker OCR & verify Fraud Shield alert
    const settledV1 = await waitForExpenseJobSettled(adminApi, expenseId, 1, 45_000);
    expect(settledV1.activeInvoice?.version).toBe(1);
    const fraudFindingsV1 = settledV1.activeInvoice?.fraudFindings ?? settledV1.expense.fraudFindings ?? [];
    const fraudCodesV1 = fraudFindingsV1.map(f => f.code);
    expect(fraudCodesV1.length, `Expected Fraud Shield finding for unsigned XML v1, got ${JSON.stringify(settledV1)}`).toBeGreaterThan(0);

    // Reload / wait for SSE to reflect Fraud Shield banner in UI
    await expect(page.getByTestId('fraud-shield-banner')).toBeVisible({ timeout: 25_000 });

    // 3. Accountant proposes approval
    const accSession = await page.request.get(`${WEB_URL}/api/v1/auth/session`);
    const accCsrf = ((await accSession.json()) as { csrfToken?: string }).csrfToken ?? '';
    await page.request.post(`${WEB_URL}/api/v1/auth/logout`, {
      headers: { origin: WEB_URL, 'x-xsrf-token': accCsrf },
    });
    await page.reload();

    await uiLogin(page, accountant.email, accountant.password);
    await page.goto(`/#expenses/${expenseId}`);
    await expect(page.locator('#detail-decision-reason')).toBeVisible();
    await page.locator('#detail-decision-reason').fill('Đề xuất Admin xem xét ngoại lệ chữ ký số v1.');
    const proposePromise = page.waitForResponse(
      r => r.url().includes(`/expenses/${expenseId}/propose`) && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /Đề xuất phê duyệt/i }).click();
    expect((await proposePromise).status()).toBe(201);

    // 4. Enable SoD policy on the sandbox org
    const enableSodRes = await adminApi.request('/organization', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: org.name,
        taxCode: org.taxCode,
        approvalPolicy: {
          tolerancePct: 2,
          toleranceVnd: 50_000,
          accountantSelfApproveMaxVnd: 50_000_000,
          enforceSeparationOfDuties: true,
        },
      }),
    });
    expect(enableSodRes.status, `PATCH /organization failed: ${enableSodRes.text}`).toBe(200);

    // Accountant (same user who proposed!) tries to approve v1 -> blocked (403)
    const sodV1BlockedRes = await accApi.request(`/expenses/${expenseId}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', reason: 'Cố gắng tự phê duyệt v1 khi bật SoD' }),
    });
    expect(sodV1BlockedRes.status).toBe(403);

    // 5. Admin logs in, rejects v1 (<3 chars blocked, then >=3 chars succeeds)
    const s2 = await page.request.get(`${WEB_URL}/api/v1/auth/session`);
    const csrf2 = ((await s2.json()) as { csrfToken?: string }).csrfToken ?? '';
    await page.request.post(`${WEB_URL}/api/v1/auth/logout`, {
      headers: { origin: WEB_URL, 'x-xsrf-token': csrf2 },
    });
    await page.reload();
    await uiLogin(page, admin.email, admin.password);
    await page.goto(`/#expenses/${expenseId}`);

    // Attempt short reason (<3 chars) -> client validation prevents API reject
    await page.locator('#detail-decision-reason').fill('no');
    await page.getByRole('button', { name: /Từ chối/i }).first().click();
    await expect(page.locator('#decision-reason-err')).toBeVisible();

    // Valid reject reason >=3 chars
    await page.locator('#detail-decision-reason').fill('Hóa đơn v1 thiếu chữ ký số hợp lệ, yêu cầu nộp lại v2.');
    const rejectPromise = page.waitForResponse(
      r => r.url().includes(`/expenses/${expenseId}/decision`) && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /Từ chối/i }).first().click();
    expect((await rejectPromise).status()).toBe(201);

    const afterReject = await adminApi.request(`/expenses/${expenseId}`);
    expect(afterReject.json<{ expense: { status: string } }>().expense.status).toBe('rejected');

    // 6. Upload clean signed v2 XML matching exact expected values
    const v2Xml = buildDecree123Xml({
      number: '0009002',
      sellerName: vendor.name,
      sellerTaxCode: vendor.taxCode,
      buyerName: org.name,
      buyerTaxCode: org.taxCode,
      subtotal: expectedSubtotal,
      vat: expectedVat,
      total: expectedTotal,
      signed: true,
    });

    const uploadV2Form = new FormData();
    uploadV2Form.append(
      'file',
      new Blob([v2Xml], { type: 'application/xml' }),
      'invoice-v2-signed-clean.xml',
    );
    const uploadV2Res = await adminApi.request(`/expenses/${expenseId}/invoices/upload`, {
      method: 'POST',
      body: uploadV2Form,
    });
    expect(uploadV2Res.status).toBe(202);

    const settledV2 = await waitForExpenseJobSettled(adminApi, expenseId, 2, 45_000);
    expect(settledV2.activeInvoice?.version).toBe(2);
    expect(settledV2.expense.status).toBe('matched');

    // Re-propose clean matched v2 as Accountant: Accountant self-approve is blocked (403)
    const reProposeRes = await accApi.request(`/expenses/${expenseId}/propose`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ note: 'Đề xuất duyệt v2 sạch để kiểm chứng SoD.' }),
    });
    expect(reProposeRes.status).toBe(201);

    const accSelfApproveRes = await accApi.request(`/expenses/${expenseId}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', reason: 'Kiểm chứng Kế toán tự duyệt sau đề xuất' }),
    });
    expect(accSelfApproveRes.status).toBe(403);

    // Also prove exact SoD check fires when the proposer is Admin (self-approval blocked with SoD message)
    const sodExpRes = await adminApi.request('/expenses', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        vendorId: vendor.id,
        title: `QA SoD Admin Check ${Date.now().toString(36)}`,
        expectedSubtotalVnd: 5_000_000,
        expectedVatVnd: 500_000,
        expectedTotalVnd: 5_500_000,
        vatRatePct: 10,
      }),
    });
    expect(sodExpRes.status).toBe(201);
    const sodExpId = sodExpRes.json<{ expense: { id: string } }>().expense.id;
    const sodXml = buildDecree123Xml({
      number: '0009099',
      sellerName: vendor.name,
      sellerTaxCode: vendor.taxCode,
      buyerName: org.name,
      buyerTaxCode: org.taxCode,
      subtotal: 5_000_000,
      vat: 500_000,
      total: 5_500_000,
      signed: true,
    });
    const sodFd = new FormData();
    sodFd.append('file', new Blob([sodXml], { type: 'application/xml' }), 'invoice-sod-check.xml');
    expect((await adminApi.request(`/expenses/${sodExpId}/invoices/upload`, { method: 'POST', body: sodFd })).status).toBe(202);
    await waitForExpenseJobSettled(adminApi, sodExpId, 1, 45_000);
    expect(
      (
        await adminApi.request(`/expenses/${sodExpId}/propose`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ note: 'Admin tự đề xuất để kiểm chứng SoD' }),
        })
      ).status,
    ).toBe(201);
    const sodBlockedRes = await adminApi.request(`/expenses/${sodExpId}/decision`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ decision: 'approved', reason: 'Admin cố gắng tự phê duyệt khi bật SoD' }),
    });
    expect(sodBlockedRes.status).toBe(403);
    expect(sodBlockedRes.text).toMatch(/SoD|phân tách nhiệm vụ/i);

    // 7. Admin approves v2 via UI (proposed by Accountant != Admin, so SoD allows it)
    await page.goto(`/#expenses/${expenseId}`);
    await page.reload();
    await expect(page.getByText(/v2/i).first()).toBeVisible({ timeout: 15_000 });
    await page.locator('#detail-decision-reason').fill('Đã đối chiếu hóa đơn v2 có chữ ký số hợp lệ.');
    const approvePromise = page.waitForResponse(
      r => r.url().includes(`/expenses/${expenseId}/decision`) && r.request().method() === 'POST',
    );
    await page.getByRole('button', { name: /Phê duyệt chi phí/i }).first().click();
    expect((await approvePromise).status()).toBe(201);

    const finalDetail = await adminApi.request(`/expenses/${expenseId}`);
    const finalStatus = finalDetail.json<{ expense: { status: string } }>().expense.status;
    expect(finalStatus).toBe('approved');

    appendMetric('ap-lifecycle-evidence.json', {
      project: testInfo.project.name,
      expenseId,
      expenseCode: createdBody.expense.code,
      v1Status: settledV1.expense.status,
      v1FraudCodes: fraudCodesV1,
      sodV1BlockedStatus: sodV1BlockedRes.status,
      accountantPostProposeBlockedStatus: accSelfApproveRes.status,
      sodAdminSelfApproveBlockedStatus: sodBlockedRes.status,
      sodAdminSelfApproveMessage: sodBlockedRes.text.slice(0, 200),
      v2Status: settledV2.expense.status,
      finalStatus,
    });

    errors.assertClean('AP lifecycle full flow');
  });
});
