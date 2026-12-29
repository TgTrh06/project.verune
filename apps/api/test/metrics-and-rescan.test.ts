import assert from 'node:assert/strict';
import test from 'node:test';
import { ApiMetricsService } from '../src/platform/metrics/metrics.service';
import { DemoService } from '../src/modules/expenses/application/demo.service';
import type { ExpenseAgentPort } from '../src/modules/expenses/application/expenses.ports';

test('ApiMetricsService renders Prometheus exposition with route normalization', () => {
  const svc = new ApiMetricsService();
  svc.recordRequest('GET', '/api/v1/expenses/123e4567-e89b-12d3-a456-426614174000?foo=bar', 200, 42.5);
  svc.recordRequest('POST', '/api/v1/demo/evaluate-upload', 500, 1200);
  svc.setDbReachable(true);

  const output = svc.renderPrometheus();
  assert.match(output, /verune_api_http_requests_total\{method="GET",route="\/api\/v1\/expenses\/:id",status_class="2xx"\} 1/);
  assert.match(output, /verune_api_http_requests_total\{method="POST",route="\/api\/v1\/demo\/evaluate-upload",status_class="5xx"\} 1/);
  assert.match(output, /verune_api_http_request_duration_ms_count 2/);
  assert.match(output, /verune_api_db_reachable 1/);
  assert.doesNotMatch(output, /123e4567-e89b-12d3-a456-426614174000/);
});

test('DemoService forwards forceVlm and returns sellerName/buyerName/warnings metadata', async () => {
  let receivedForceVlm: boolean | undefined;
  const mockAgent: ExpenseAgentPort = {
    async extract(input) {
      receivedForceVlm = input.forceVlm;
      return {
        provider: 'pymupdf_tesseract_ocr+beeknoee',
        sellerName: 'Công ty TNHH Minh An',
        buyerName: 'Verune Enterprise',
        warnings: ['AUTO_DESKEWED_-2.5: Đã căn thẳng góc nghiêng.'],
        hasDigitalSignature: null,
        fields: {
          invoiceNumber: '00001234',
          invoiceSeries: '1C26TMA',
          issueDate: '2026-12-23',
          sellerTaxCode: '0312456782',
          buyerTaxCode: '0101245486',
          subtotalVnd: 10000000,
          vatAmountVnd: 1000000,
          totalVnd: 11000000,
        },
        fieldConfidences: { invoiceNumber: 0.9, totalVnd: 0.9 },
        boundingBoxes: [],
      };
    },
    async match() {
      return {
        matchStatus: 'matched',
        mismatchReasons: [],
        fraudFindings: [],
        withinTolerance: true,
        deltaTotalVnd: 0,
      };
    },
    async listDemoSamples() {
      return [
        {
          id: 'S1',
          titleVi: 'Sample',
          subtitleVi: 'Sub',
          category: 'clean',
          filename: 'sample.pdf',
          mimeType: 'application/pdf',
          expectedSubtotalVnd: 10000000,
          expectedVatVnd: 1000000,
          expectedTotalVnd: 11000000,
          vendorTaxCode: '0312456782',
          buyerTaxCode: '0101245486',
        },
      ];
    },
    async downloadDemoSample() {
      return { filename: 'sample.pdf', mimeType: 'application/pdf', content: Buffer.from('%PDF-1.4\n') };
    },
  };

  const demo = new DemoService(mockAgent, {
    demoMode: true,
    adminEmail: 'admin@verune.vn',
    adminPassword: 'secret',
  });
  const res = await demo.evaluateSample('S1', '127.0.0.1', { forceVlm: true });
  assert.equal(receivedForceVlm, true);
  assert.equal(res.sellerName, 'Công ty TNHH Minh An');
  assert.equal(res.buyerName, 'Verune Enterprise');
  assert.equal(res.warnings?.length, 1);
});
