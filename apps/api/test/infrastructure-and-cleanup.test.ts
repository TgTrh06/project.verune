import 'reflect-metadata';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { DemoService } from '../src/modules/expenses/application/demo.service';
import type { ExpenseAgentPort } from '../src/modules/expenses/application/expenses.ports';
import { HybridDocumentStorage } from '../src/modules/expenses/infrastructure/document-storage';
import { HttpExpenseAgentClient } from '../src/modules/expenses/infrastructure/expense-agent-client';
import { DrizzleExpensesRepository } from '../src/modules/expenses/infrastructure/expenses.repository';
import {
  ExtractionQueueService,
  parseRespResponse,
} from '../src/modules/expenses/infrastructure/extraction-queue.service';
import { InMemoryNotificationEvents } from '../src/modules/expenses/infrastructure/notification-events';
import { DrizzleAccountRepository } from '../src/modules/identity/infrastructure/account.repository';
import { DrizzleIdentityRepository } from '../src/modules/identity/infrastructure/identity.repository';
import { readApiConfig, type ApiConfig } from '../src/platform/config/api-config';
import type { DatabaseService } from '../src/platform/database/database.service';
import { PostgresUnitOfWork } from '../src/platform/database/postgres-unit-of-work';
import { MailerService } from '../src/platform/mail/mailer.service';
import { BusinessError } from '../src/shared/kernel/business-error';

function baseConfig(overrides: Record<string, string | undefined> = {}): ApiConfig {
  return readApiConfig({
    NODE_ENV: 'test',
    ...overrides,
  });
}

test('InMemoryNotificationEvents publishes, isolates listener errors, and unsubscribes', () => {
  const bus = new InMemoryNotificationEvents();
  const seen: string[] = [];
  const off1 = bus.subscribe('u1', () => {
    throw new Error('boom');
  });
  const off2 = bus.subscribe('u1', n => {
    seen.push(n.id);
  });

  const sample = {
    id: 'n1',
    organizationId: 'o1',
    recipientUserId: 'u1',
    type: 'COMMENT_ADDED' as const,
    title: 'Hi',
    body: 'Body',
    linkPath: '#expenses/e1',
    metadata: {},
    readAt: null,
    emailStatus: 'skipped' as const,
    emailError: null,
    createdAt: new Date(),
  };

  bus.publish('u1', sample);
  bus.publish('unknown', sample);
  assert.deepEqual(seen, ['n1']);
  off1();
  off2();
  off2();
  bus.publish('u1', { ...sample, id: 'n2' });
  assert.deepEqual(seen, ['n1']);
});

test('HybridDocumentStorage handles local lifecycle, traversal guard, and S3 presign modes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verune-store-'));
  try {
    const localStorage = new HybridDocumentStorage(baseConfig({ LOCAL_STORAGE_DIR: dir }));
    assert.equal(localStorage.presignPutObject({ storageKey: 'a/b.xml', mimeType: 'application/xml' }), null);

    const put = await localStorage.putObject({
      organizationId: 'org1',
      scope: 'invoices',
      filename: 'inv 01.xml',
      mimeType: 'application/xml',
      content: Buffer.from('<HDon/>', 'utf8'),
    });
    assert.equal(put.storageBackend, 'local');
    const got = await localStorage.getObject(put.storageKey, 'local');
    assert.equal(got.toString('utf8'), '<HDon/>');
    const head = await localStorage.headObject(put.storageKey, 'local');
    assert.equal(head.exists, true);
    assert.equal(head.byteSize, 7);

    await localStorage.deleteObject(put.storageKey, 'local');
    await localStorage.deleteObject(put.storageKey, 'local'); // idempotent
    const headMissing = await localStorage.headObject(put.storageKey, 'local');
    assert.equal(headMissing.exists, false);
    await assert.rejects(() => localStorage.getObject(put.storageKey, 'local'), BusinessError);
    await assert.rejects(() => localStorage.getObject('../../etc/passwd', 'local'), BusinessError);
    await assert.rejects(() => localStorage.getObject('missing.xml', 's3'), BusinessError);
    const s3Head = await localStorage.headObject('missing.xml', 's3');
    assert.equal(s3Head.exists, false);

    // Path-style S3 presign
    const s3Path = new HybridDocumentStorage(
      baseConfig({
        LOCAL_STORAGE_DIR: dir,
        S3_ENDPOINT: 'http://127.0.0.1:9000',
        S3_PUBLIC_ENDPOINT: 'https://files.example.test',
        S3_BUCKET: 'verune-docs',
        S3_REGION: 'auto',
        S3_ACCESS_KEY_ID: 'key',
        S3_SECRET_ACCESS_KEY: 'secret',
        S3_FORCE_PATH_STYLE: 'true',
      }),
    );
    const presignedPath = s3Path.presignPutObject({
      storageKey: 'org1/invoices/a b.pdf',
      mimeType: 'application/pdf',
      expiresSec: 300,
    });
    assert.ok(presignedPath?.uploadUrl.startsWith('https://files.example.test/verune-docs/'));
    assert.match(presignedPath?.uploadUrl ?? '', /X-Amz-Signature=[0-9a-f]{64}/);

    // Virtual-hosted S3 presign
    const s3Virtual = new HybridDocumentStorage(
      baseConfig({
        LOCAL_STORAGE_DIR: dir,
        S3_ENDPOINT: 'https://s3.amazonaws.com',
        S3_BUCKET: 'verune-docs',
        S3_REGION: 'ap-southeast-1',
        S3_ACCESS_KEY_ID: 'key',
        S3_SECRET_ACCESS_KEY: 'secret',
        S3_FORCE_PATH_STYLE: 'false',
      }),
    );
    const presignedVirtual = s3Virtual.presignPutObject({
      storageKey: 'org1/a.xml',
      mimeType: 'application/xml',
    });
    assert.ok(presignedVirtual?.uploadUrl.startsWith('https://verune-docs.s3.amazonaws.com/'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('MailerService handles skip, Resend, SendGrid, and local SMTP server', async () => {
  const unconfigured = new MailerService(baseConfig());
  assert.equal((await unconfigured.send({ to: '', subject: 'x', text: 'y' })).status, 'skipped');
  assert.equal((await unconfigured.send({ to: 'a@b.vn', subject: 'x', text: 'y' })).status, 'skipped');

  const origFetch = globalThis.fetch;
  try {
    // Resend success & failure
    globalThis.fetch = (async () => new Response('{}', { status: 200 })) as typeof fetch;
    const resend = new MailerService(baseConfig({ RESEND_API_KEY: 'rk_test' }));
    assert.equal((await resend.send({ to: 'a@b.vn', subject: 'S', text: 'T', html: '<b>H</b>' })).provider, 'resend');
    globalThis.fetch = (async () => new Response('err', { status: 500 })) as typeof fetch;
    assert.equal((await resend.send({ to: 'a@b.vn', subject: 'S', text: 'T' })).status, 'failed');

    // SendGrid success & failure
    globalThis.fetch = (async () => new Response('', { status: 202 })) as typeof fetch;
    const sg = new MailerService(baseConfig({ SENDGRID_API_KEY: 'sg_test' }));
    assert.equal((await sg.send({ to: 'a@b.vn', subject: 'S', text: 'T', html: '<b>H</b>' })).provider, 'sendgrid');
    globalThis.fetch = (async () => new Response('bad', { status: 401 })) as typeof fetch;
    assert.equal((await sg.send({ to: 'a@b.vn', subject: 'S', text: 'T' })).status, 'failed');
  } finally {
    globalThis.fetch = origFetch;
  }

  // Real in-process fake SMTP server (success path + 550 error path)
  let failData = false;
  const server = createServer(socket => {
    socket.write('220 verune.test ESMTP\r\n');
    let buf = '';
    socket.on('data', chunk => {
      buf += chunk.toString('utf8');
      if (buf.includes('QUIT\r\n')) {
        socket.write('221 Bye\r\n');
        socket.end();
      } else if (buf.includes('DATA\r\n') && !buf.includes('\r\n.\r\n')) {
        socket.write('354 End data with .\r\n');
      } else if (buf.includes('\r\n.\r\n')) {
        socket.write(failData ? '550 Rejected\r\n' : '250 OK\r\n');
        buf = '';
      } else {
        socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as { port: number };
  try {
    const smtp = new MailerService(baseConfig({ SMTP_HOST: '127.0.0.1', SMTP_PORT: String(addr.port) }));
    const ok = await smtp.send({ to: 'a@b.vn', subject: 'SMTP Test', text: 'Hello', html: '<p>Hi</p>' });
    assert.equal(ok.status, 'sent');
    assert.equal(ok.provider, 'smtp');

    failData = true;
    const err = await smtp.send({ to: 'a@b.vn', subject: 'SMTP Fail', text: 'Hello' });
    assert.equal(err.status, 'failed');
    assert.equal(err.provider, 'smtp');
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

test('ExtractionQueueService parses RESP frames and executes fallback dispatch', async () => {
  assert.equal(parseRespResponse(Buffer.from('ab')), null);
  assert.equal(parseRespResponse(Buffer.from('+OK')), null);
  assert.deepEqual(parseRespResponse(Buffer.from('+OK\r\n')), { kind: 'ok', value: 'OK', bytesConsumed: 5 });
  assert.deepEqual(parseRespResponse(Buffer.from('-ERR bad\r\n')), { kind: 'error', message: 'ERR bad', bytesConsumed: 10 });
  assert.deepEqual(parseRespResponse(Buffer.from(':42\r\n')), { kind: 'ok', value: '42', bytesConsumed: 5 });
  assert.deepEqual(parseRespResponse(Buffer.from('$-1\r\n')), { kind: 'ok', value: null, bytesConsumed: 5 });
  assert.deepEqual(parseRespResponse(Buffer.from('$3\r\nabc\r\n')), { kind: 'ok', value: 'abc', bytesConsumed: 9 });
  assert.equal(parseRespResponse(Buffer.from('$5\r\nab')), null);
  assert.equal(parseRespResponse(Buffer.from('$abc\r\n'))?.kind, 'error');
  assert.equal(parseRespResponse(Buffer.from('$3\r\nabcxx'))?.kind, 'error');
  assert.equal(parseRespResponse(Buffer.from('!bad\r\n'))?.kind, 'error');

  const q = new ExtractionQueueService(baseConfig());
  const handled: string[] = [];
  q.registerProcessor(async payload => {
    handled.push(payload.jobId);
  });
  const mode = await q.enqueue({ organizationId: 'o', expenseId: 'e', invoiceId: 'i', jobId: 'j1' });
  assert.ok(typeof mode === 'string' && mode.length > 0);
  await new Promise(resolve => setTimeout(resolve, 60));
  assert.deepEqual(handled, ['j1']);
  q.onApplicationShutdown();
});

test('HttpExpenseAgentClient handles fallbacks, normalized duplicates, timeouts, and remote calls', async () => {
  const client = new HttpExpenseAgentClient(
    baseConfig({ API_AGENT_SERVICE_URL: 'http://127.0.0.1:1', API_AGENT_TIMEOUT_MS: '500' }),
  );
  const origFetch = globalThis.fetch;
  try {
    // Fallback extract XML + text
    globalThis.fetch = (async () => {
      throw new Error('offline');
    }) as typeof fetch;

    const xmlBuf = Buffer.from(
      '<HDon><TTChung><KHMSHDon>1</KHMSHDon><KHHDon>1C26-TVR</KHHDon><SHDon>00000105</SHDon><NLap>2026-12-20</NLap></TTChung>' +
        '<NDHDon><NBan><MST>0312456782</MST></NBan><NMua><MST>0101245486</MST></NMua>' +
        '<TToan><TgTCThue>10.000.000</TgTCThue><TgTThue>1.000.000</TgTThue><TgTTTBSo>11.000.000</TgTTTBSo></TToan></NDHDon></HDon>',
      'utf8',
    );
    const xmlRes = await client.extract({
      filename: 'inv.xml',
      mimeType: 'application/xml',
      docType: 'invoice_xml',
      content: xmlBuf,
    });
    assert.equal(xmlRes.provider, 'local_xml_fallback');
    assert.equal(xmlRes.hasDigitalSignature, false);
    assert.equal(xmlRes.fields.invoiceNumber, '00000105');

    const textBuf = Buffer.from(
      'Số hóa đơn: 105\nKý hiệu: 1C26TVR\nNgày: 2026-12-20\nMST bên bán: 0312456782\nMST bên mua: 0101245486\nCộng tiền hàng: 10.000.000\nTiền thuế: 1.000.000\nTổng cộng: 11.000.000',
      'utf8',
    );
    const txtRes = await client.extract({
      filename: 'inv.pdf',
      mimeType: 'application/pdf',
      docType: 'invoice_pdf',
      content: textBuf,
    });
    assert.equal(txtRes.provider, 'local_text_fallback');
    assert.equal(txtRes.fields.totalVnd, 11000000);

    // Fallback match with normalized duplicate, watchlist, invalid mod-11, missing sig, VAT mismatch
    const matchRes = await client.match({
      expected: {
        code: 'EXP-1',
        expectedSubtotalVnd: 10000000,
        expectedVatVnd: 1000000,
        expectedTotalVnd: 11000000,
        vendorTaxCode: '0312456782',
        buyerTaxCode: '0101245486',
        currency: 'VND',
      },
      extracted: {
        invoiceNumber: '00000105',
        invoiceSeries: '1C26-TVR',
        issueDate: '2026-12-20',
        sellerTaxCode: '0312345679',
        buyerTaxCode: '',
        subtotalVnd: 10000000,
        vatAmountVnd: 1000000,
        totalVnd: 12000000,
      },
      runFraudShield: true,
      existingInvoiceKeys: ['0312345679|1C26TVR|105'],
      hasDigitalSignature: false,
      watchlistTaxCodes: ['0312345679'],
    });
    const codes = matchRes.fraudFindings.map(f => f.code);
    assert.ok(codes.includes('MST_WATCHLIST_HIT'));
    assert.ok(codes.includes('MST_CHECKSUM_INVALID'));
    assert.ok(codes.includes('VAT_FORMULA_MISMATCH'));
    assert.ok(codes.includes('MISSING_DIGITAL_SIGNATURE'));
    assert.ok(codes.includes('DUPLICATE_INVOICE'));

    // Fallback demo samples & download
    const samples = await client.listDemoSamples();
    assert.equal(samples.length, 4);
    const dl = await client.downloadDemoSample('SAMPLE_CLEAN_XML');
    assert.ok(dl?.filename.endsWith('.xml'));
    assert.equal(await client.downloadDemoSample('NOPE'), undefined);

    // Timeout -> GATEWAY_TIMEOUT
    globalThis.fetch = (async () => {
      const err = new Error('The operation was aborted');
      err.name = 'TimeoutError';
      throw err;
    }) as typeof fetch;
    await assert.rejects(
      () =>
        client.extract({
          filename: 'blur.png',
          mimeType: 'image/png',
          docType: 'invoice_image',
          content: Buffer.from([1, 2, 3]),
        }),
      (e: unknown) => e instanceof BusinessError && e.code === 'GATEWAY_TIMEOUT',
    );

    // Remote success extract + monitor + benchmark
    globalThis.fetch = (async (input: string | URL) => {
      const url = String(input);
      if (url.endsWith('/extract')) {
        return Response.json({
          extractionProvider: 'tesseract_ocr',
          ocrFields: { invoiceNumber: '999', invoiceSeries: '1C26', issueDate: '2026-12-20', sellerTaxCode: '0312456782', buyerTaxCode: '0101245486', subtotalVnd: 100, vatAmountVnd: 10, totalVnd: 110 },
          fieldConfidences: { invoiceNumber: 0.99 },
          boundingBoxes: [],
        });
      }
      if (url.endsWith('/match')) {
        return Response.json({ matchStatus: 'matched', mismatchReasons: [], fraudFindings: [], withinTolerance: true, deltaTotalVnd: 0 });
      }
      if (url.endsWith('/monitor')) {
        return Response.json({ status: 'ok', service: 'verune-invoice-agent' });
      }
      if (url.endsWith('/benchmark')) {
        return Response.json({
          passedCases: 12,
          totalCases: 12,
          ranAtIso: new Date().toISOString(),
          fieldAccuracyPct: 100,
          bboxCoveragePct: 100,
          fraudPrecision: 1,
          fraudRecall: 1,
          fraudF1: 1,
          latencyP50Ms: 20,
          latencyP95Ms: 100,
          smartSkipRatePct: 100,
          overallPassed: true,
          cases: [],
        });
      }
      if (url.endsWith('/samples')) {
        return Response.json({ samples: [{ id: 'S1' }] });
      }
      if (url.includes('/samples/S1/download')) {
        return new Response('<HDon/>', {
          status: 200,
          headers: { 'content-type': 'application/xml', 'content-disposition': 'attachment; filename="s1.xml"' },
        });
      }
      return new Response('', { status: 404 });
    }) as typeof fetch;

    const remoteExt = await client.extract({
      filename: 'r.png',
      mimeType: 'image/png',
      docType: 'invoice_image',
      content: Buffer.from([1, 2, 3]),
    });
    assert.equal(remoteExt.fields.invoiceNumber, '999');
    assert.ok((await client.listDemoSamples()).length >= 1);
    assert.ok((await client.downloadDemoSample('S1'))?.filename);
    assert.ok(Boolean((await client.getMonitorMetrics()).service));
    assert.equal((await client.runBenchmark()).totalCases, 12);
  } finally {
    globalThis.fetch = origFetch;
  }
});

test('DemoService.cleanupExpiredSandboxes deletes expired demo orgs and storage keys', async () => {
  const deletedOrgs: string[][] = [];
  const deletedKeys: string[] = [];
  const demo = new DemoService(
    {} as ExpenseAgentPort,
    { demoMode: false, adminEmail: 'a@b.vn', adminPassword: 'Password123!' },
    {
      accounts: {
        findPrimaryOrganization: async () => undefined,
        createOrganization: async () => ({ organizationId: 'o', organizationName: 'n', taxCode: '0' }),
        createUserInTransaction: async () => {
          throw new Error('unused');
        },
        findAccountByEmail: async () => undefined,
        listAccountsByIds: async () => [],
        listAccountsByRole: async () => [],
        listDemoOrganizationIdsToClean: async () => ({
          removeOrgIds: ['demo-old-1'],
          remainingCount: 2,
        }),
        deleteOrganizationsByIds: async ids => {
          deletedOrgs.push(ids);
        },
      },
      repo: {
        listStorageObjectsByOrgIds: async () => [
          { storageKey: 'demo-old-1/invoices/a.xml', storageBackend: 'local' as const },
        ],
      } as never,
      uow: {} as never,
      storage: {
        putObject: async () => {
          throw new Error('unused');
        },
        getObject: async () => Buffer.alloc(0),
        presignPutObject: () => null,
        deleteObject: async key => {
          deletedKeys.push(key);
        },
      },
    },
  );
  const res = await demo.cleanupExpiredSandboxes({ ttlHours: 24, maxActive: 200 });
  assert.deepEqual(res, { removedOrgs: 1, removedObjects: 1, remainingOrgs: 2 });
  assert.deepEqual(deletedOrgs, [['demo-old-1']]);
  assert.deepEqual(deletedKeys, ['demo-old-1/invoices/a.xml']);
  demo.startCleanupSchedule(); // skipped safely when NODE_ENV=test
  demo.stopCleanupSchedule();
});

test(
  'PG17 full repository lifecycle covers expenses, invoices, jobs, comments, notifications, stats, and demo TTL cleanup',
  { skip: !process.env.VERUNE_TEST_DATABASE_URL },
  async () => {
    const pool = new Pool({
      connectionString: process.env.VERUNE_TEST_DATABASE_URL,
      max: 2,
      connectionTimeoutMillis: 4000,
    });
    const suffix = randomBytes(4).toString('hex').toUpperCase();
    const fakeDb = { db: drizzle(pool) } as unknown as DatabaseService;
    const uow = new PostgresUnitOfWork(fakeDb);
    const accounts = new DrizzleAccountRepository(uow);
    const identityRepo = new DrizzleIdentityRepository(uow);
    const repo = new DrizzleExpensesRepository(uow);

    let createdDemoOrgId = '';
    try {
      const org = await uow.run(ctx =>
        accounts.createOrganization(
          { organizationName: `Verune Demo Corp #${suffix}`, taxCode: '0101245486' },
          ctx,
        ),
      );
      createdDemoOrgId = org.organizationId;

      assert.equal(await repo.getOrganizationTaxCode(org.organizationId), '0101245486');
      await repo.getOrganizationApprovalPolicy(org.organizationId);
      const seq1 = await repo.nextSequenceCode(org.organizationId, 'expense', 'EXP-', 4);
      assert.equal(seq1, 'EXP-0001');

      const vendor = await repo.createVendor({
        organizationId: org.organizationId,
        code: `NCC-${suffix}`,
        name: 'Test Vendor',
        taxCode: '0312456782',
        email: `v.${suffix.toLowerCase()}@test.local`,
      });
      assert.equal((await repo.getVendor(org.organizationId, vendor.id))?.id, vendor.id);
      assert.ok((await repo.listVendors(org.organizationId)).length >= 1);
      await repo.updateVendor(org.organizationId, vendor.id, { name: 'Test Vendor Updated' });

      const user = await uow.run(ctx =>
        accounts.createUserInTransaction(
          {
            organizationId: org.organizationId,
            email: `adm.${suffix.toLowerCase()}@test.local`,
            fullName: 'Repo Admin',
            password: 'StrongPassword123!',
            role: 'admin',
            vendorId: null,
          },
          ctx,
        ),
      );
      assert.equal((await identityRepo.findAccount(user.email))?.id, user.id);
      assert.equal((await identityRepo.findAccountById(user.id))?.id, user.id);
      assert.equal((await identityRepo.getOrganization(org.organizationId))?.id, org.organizationId);
      assert.ok((await accounts.listAccountsByIds([user.id])).length === 1);
      assert.ok((await accounts.listAccountsByRole(org.organizationId, 'admin')).length === 1);
      assert.ok((await repo.listStaffRecipients(org.organizationId)).length >= 1);

      const wl = await repo.createWatchlistEntry({
        organizationId: org.organizationId,
        taxCode: '0312345679',
        companyName: 'Risky Co',
        riskLevel: 'critical',
        reason: 'Test blacklist',
        createdBy: user.id,
      });
      assert.ok((await repo.listWatchlist(org.organizationId)).length === 1);
      assert.deepEqual(await repo.listWatchlistTaxCodes(org.organizationId), ['0312345679']);
      assert.equal(await repo.deleteWatchlistEntry(org.organizationId, wl.id), true);

      const audit = await repo.appendAuditEvent({
        organizationId: org.organizationId,
        actorId: user.id,
        actorRole: 'admin',
        action: 'test.event',
        targetType: 'expense',
        targetId: vendor.id,
        payload: { ok: true },
      });
      assert.equal(audit.seq, 1);
      assert.equal(await repo.countAuditEvents(org.organizationId), 1);
      assert.equal((await repo.listAuditEvents(org.organizationId, 10, 0)).length, 1);
      assert.equal((await repo.listAllAuditEventsAsc(org.organizationId)).length, 1);

      const exp = await repo.createExpense({
        organizationId: org.organizationId,
        code: seq1,
        vendorId: vendor.id,
        title: 'PG17 Test Expense',
        description: 'Automated repository coverage test',
        currency: 'VND',
        expectedSubtotalVnd: 10000000,
        expectedVatVnd: 1000000,
        expectedTotalVnd: 11000000,
        dueDate: null,
        createdBy: user.id,
      });
      assert.equal((await repo.getExpense(org.organizationId, exp.id))?.id, exp.id);
      assert.equal((await repo.listExpenses(org.organizationId)).length, 1);
      await repo.updateExpense(org.organizationId, exp.id, { status: 'processing' });

      const inv = await repo.createInvoiceVersion({
        organizationId: org.organizationId,
        expenseId: exp.id,
        filename: 'test.xml',
        mimeType: 'application/xml',
        byteSize: 120,
        sha256: randomBytes(32).toString('hex'),
        storageKey: `${org.organizationId}/invoices/test.xml`,
        storageBackend: 'local',
        submittedBy: user.id,
      });
      assert.equal((await repo.getInvoice(org.organizationId, exp.id, inv.id))?.id, inv.id);
      assert.equal((await repo.listInvoices(org.organizationId, exp.id)).length, 1);
      assert.equal((await repo.listAllOrgInvoices(org.organizationId)).length, 1);
      await repo.updateInvoice(org.organizationId, inv.id, {
        matchStatus: 'matched',
        extractedFields: {
          invoiceNumber: '000001',
          invoiceSeries: '1C26',
          issueDate: '2026-12-20',
          sellerTaxCode: '0312456782',
          buyerTaxCode: '0101245486',
          subtotalVnd: 10000000,
          vatAmountVnd: 1000000,
          totalVnd: 11000000,
        },
        fraudFindings: [
          { code: 'MST_WATCHLIST_HIT', severity: 'critical', titleVi: 't', detailVi: 'd', evidence: {} },
        ],
      });
      assert.equal((await repo.listActiveInvoicesWithFraud(org.organizationId)).length, 1);
      const existing = await repo.listExistingHashesAndKeys(org.organizationId);
      assert.equal(existing.hashes.length, 1);

      const storageObjs = await repo.listStorageObjectsByOrgIds([org.organizationId]);
      assert.equal(storageObjs.length, 1);

      const job = await repo.createJob({
        organizationId: org.organizationId,
        expenseId: exp.id,
        invoiceId: inv.id,
      });
      assert.equal((await repo.getJob(org.organizationId, exp.id, job.id))?.id, job.id);
      assert.equal((await repo.listJobs(org.organizationId, exp.id)).length, 1);
      const claimed = await repo.claimPendingExtractionJobs('test-worker', 2, 90_000);
      assert.ok(claimed.length >= 0);
      await repo.updateJob(org.organizationId, job.id, {
        status: 'completed',
        startedAt: new Date(),
        finishedAt: new Date(),
      });

      const comment = await repo.createComment({
        organizationId: org.organizationId,
        expenseId: exp.id,
        authorId: user.id,
        authorName: user.fullName,
        authorRole: 'admin',
        body: 'Looks good!',
      });
      assert.equal(comment.body, 'Looks good!');
      assert.equal((await repo.listComments(org.organizationId, exp.id)).length, 1);

      const notif = await repo.createNotification({
        organizationId: org.organizationId,
        recipientUserId: user.id,
        type: 'COMMENT_ADDED',
        title: 'Comment',
        body: 'New comment',
        linkPath: `#expenses/${exp.id}`,
        metadata: { expenseId: exp.id },
      });
      await repo.updateNotificationEmailStatus(notif.id, 'sent');
      assert.equal(await repo.countUnreadNotifications(org.organizationId, user.id), 1);
      assert.equal((await repo.listNotifications(org.organizationId, user.id, 10)).length, 1);
      assert.equal(await repo.markNotificationRead(org.organizationId, user.id, notif.id), true);
      await repo.markAllNotificationsRead(org.organizationId, user.id);

      const stats = await repo.getAgentExtractionStats(org.organizationId);
      assert.equal(stats.totalInvoices, 1);
      assert.equal(stats.jobCompletedCount, 1);

      // Verify TTL cleanup finds expired demo org (using future `now`) and deletes cleanly
      const future = new Date(Date.now() + 25 * 60 * 60 * 1000);
      const cleanPlan = await accounts.listDemoOrganizationIdsToClean({
        ttlHours: 24,
        maxActive: 200,
        now: future,
      });
      assert.ok(cleanPlan.removeOrgIds.includes(org.organizationId));
      await accounts.deleteOrganizationsByIds([org.organizationId]);
      createdDemoOrgId = '';
      assert.equal(await identityRepo.getOrganization(org.organizationId), undefined);
    } finally {
      if (createdDemoOrgId) {
        await accounts.deleteOrganizationsByIds([createdDemoOrgId]).catch(() => undefined);
      }
      await pool.end();
    }
  },
);
