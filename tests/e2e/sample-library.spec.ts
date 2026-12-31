import { expect, test } from '@playwright/test';
import {
  WEB_URL,
  assertNoHorizontalOverflow,
  attachErrorCollector,
  runAxeAudit,
} from './helpers/live-stack';

test.describe('Sample Invoice Library Popup & Multi-File ZIP Download', () => {
  test('@cross-browser opens 16-sample modal, filters, Quick Peek, Esc layers, multi-select ZIP, scan & Axe AA', async ({
    page,
    request,
  }, testInfo) => {
    const errors = attachErrorCollector(page);
    const isDesktop = (page.viewportSize()?.width ?? 0) >= 1024;

    await page.goto(`${WEB_URL}/#demo`, { waitUntil: 'domcontentloaded' });
    const openBtn = page.getByTestId('open-sample-library-btn');
    await expect(openBtn).toBeVisible({ timeout: 20_000 });
    await expect(openBtn).toContainText('16');

    // Open Sample Library Modal
    await openBtn.click();
    const modal = page.getByTestId('sample-library-modal');
    await expect(modal).toBeVisible();
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('16/16');

    // Wait briefly for modal spring entrance & lazy PNG thumbnails
    await page.waitForTimeout(350);

    // Verify 0 horizontal overflow while modal is open
    await assertNoHorizontalOverflow(page, 'sample-library-modal-open');

    // Verify Axe WCAG 2.1 AA on open modal
    await runAxeAudit(page, 'sample-library-modal', testInfo, 'dark');

    // Format filter pills
    await page.getByTestId('sample-filter-fmt-xml').click();
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('7/16');
    await page.getByTestId('sample-filter-fmt-pdf').click();
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('5/16');
    await page.getByTestId('sample-filter-fmt-png').click();
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('4/16');
    await page.getByTestId('sample-filter-fmt-all').click();
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('16/16');

    // Hard scan scenario filter
    await page.getByTestId('sample-filter-cat-scan_hard').click();
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('6/16');
    await page.getByTestId('sample-filter-cat-all').click();

    // Search filter
    await page.getByTestId('sample-library-search').fill('CCCD');
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('1/16');
    await expect(page.getByTestId('sample-card-SAMPLE_EDU_B2C_CCCD_XML')).toBeVisible();
    await page.getByTestId('sample-library-search').fill('');
    await expect(page.getByTestId('sample-library-filtered-count')).toContainText('16/16');

    // Quick Peek & Esc layered close (first Esc closes Quick Peek, modal stays open)
    if (isDesktop) {
      await page.getByTestId('sample-card-SAMPLE_EDU_KCT_B2B_XML').hover();
      await page.getByTestId('sample-peek-SAMPLE_EDU_KCT_B2B_XML').click();
    } else {
      await page
        .getByTestId('sample-card-SAMPLE_EDU_KCT_B2B_XML')
        .getByRole('button', { name: /Xem|Peek/i })
        .click();
    }
    await expect(page.getByTestId('sample-library-quick-peek')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('sample-library-quick-peek')).toBeHidden();
    await expect(modal).toBeVisible();

    // Multi-select 3 samples (1 -> single file CTA, 3 -> ZIP CTA)
    await page.getByTestId('sample-check-SAMPLE_CLEAN_XML').click();
    const dock = page.getByTestId('sample-library-selection-dock');
    await expect(dock).toBeVisible();
    await expect(page.getByTestId('sample-library-dock-download-btn')).toContainText(/1 tệp|1 file/i);

    await page.getByTestId('sample-check-SAMPLE_EDU_KCT_B2B_XML').click();
    await page.getByTestId('sample-check-SAMPLE_EDU_DISPLAY_CLEAN_PDF').click();
    await expect(page.getByTestId('sample-library-dock-download-btn')).toContainText(/3 tệp \(\.zip\)|3 \(\.zip\)/i);

    // Direct API ZIP verification (valid PK\x03\x04 ZIP header & 200 OK)
    const zipResp = await request.post(`${WEB_URL}/api/v1/demo/samples/download-zip`, {
      data: {
        sampleIds: [
          'SAMPLE_CLEAN_XML',
          'SAMPLE_EDU_KCT_B2B_XML',
          'SAMPLE_EDU_DISPLAY_CLEAN_PDF',
        ],
      },
    });
    expect(zipResp.status()).toBe(200);
    expect(zipResp.headers()['content-type']).toContain('application/zip');
    expect(zipResp.headers()['x-content-type-options']).toBe('nosniff');
    const zipBuf = await zipResp.body();
    expect(zipBuf.subarray(0, 4).toString('binary')).toBe('PK\x03\x04');

    // Trigger real browser download from dock button
    const downloadPromise = page.waitForEvent('download');
    await page.getByTestId('sample-library-dock-download-btn').click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toContain('3-files.zip');

    // Click "Quét thử" on a non-featured remixed sample -> closes modal & evaluates in Lab
    if (isDesktop) {
      await page.getByTestId('sample-card-SAMPLE_EDU_DISPLAY_CLEAN_PDF').hover();
      await page.getByTestId('sample-scan-SAMPLE_EDU_DISPLAY_CLEAN_PDF').click();
    } else {
      await page
        .getByTestId('sample-card-SAMPLE_EDU_DISPLAY_CLEAN_PDF')
        .getByRole('button', { name: /Quét|Scan/i })
        .click();
    }
    await expect(modal).toBeHidden();
    await expect(page.getByTestId('demo-active-library-banner')).toBeVisible();
    await expect(page.getByTestId('demo-active-library-banner')).toContainText('KCT');

    // Wait for extracted fields to render in Lab
    await expect(page.getByText('0109123458').first()).toBeVisible({ timeout: 20_000 });
    await assertNoHorizontalOverflow(page, 'demo-after-library-scan');

    errors.assertClean('sample-library');
  });
});
