import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(__dirname, '../..');
const apiRequire = createRequire(resolve(repoRoot, 'apps/api/package.json'));
const { Pool } = apiRequire('pg');

const API_BASE_URL = (process.env.API_BASE_URL || 'http://127.0.0.1:8081/api/v1').replace(/\/$/, '');
const WEB_ORIGIN = (process.env.WEB_ORIGIN || 'http://127.0.0.1:8080').replace(/\/$/, '');
const DATABASE_URL = process.env.DATABASE_URL || 'postgresql://verune:verune_stack_password@127.0.0.1:5434/verune';
const OUT_PATH = resolve(repoRoot, process.env.OUT_PATH || 'docs/qa/evidence/full-suite/load/concurrency-summary.json');
const BURST_COUNT = Number(process.env.BURST_COUNT || 20);
const POLL_TIMEOUT_MS = Number(process.env.POLL_TIMEOUT_MS || 60_000);
const LEASE_TIMEOUT_MS = Number(process.env.LEASE_TIMEOUT_MS || 25_000);

function buildDecree123Xml({ series, number, issueDate, sellerName, sellerTaxCode, buyerName, buyerTaxCode, subtotal, vat, total, nonce }) {
  const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<HDon><DLHDon>` +
    `<TTChung><KHMSHDon>1</KHMSHDon><KHHDon>${esc(series)}</KHHDon><SHDon>${esc(number)}</SHDon><NLap>${esc(issueDate)}</NLap><DVTTe>VND</DVTTe></TTChung>` +
    `<NDHDon>` +
    `<NBan><Ten>${esc(sellerName)}</Ten><MST>${esc(sellerTaxCode)}</MST></NBan>` +
    `<NMua><Ten>${esc(buyerName)}</Ten><MST>${esc(buyerTaxCode)}</MST></NMua>` +
    `<DSHHDVu><HHDVu><STT>1</STT><MHHDVu>QA-${esc(nonce)}</MHHDVu><THHDVu>Dich vu kiem thu dong thoi ${esc(nonce)}</THHDVu><DVTinh>Goi</DVTinh><SLuong>1</SLuong><DGia>${subtotal}</DGia><ThTien>${subtotal}</ThTien><TSuat>10%</TSuat></HHDVu></DSHHDVu>` +
    `<TToan><TgTCThue>${subtotal}</TgTCThue><TgTThue>${vat}</TgTThue><TgTTTBSo>${total}</TgTTTBSo></TToan>` +
    `</NDHDon></DLHDon>` +
    `<MCCQT>M1-26-QA-${esc(nonce)}</MCCQT>` +
    `<DSCKS><NBan><Signature><SignatureValue>QA_SIG_${esc(nonce)}</SignatureValue></Signature></NBan></DSCKS>` +
    `</HDon>`;
  return Buffer.from(xml, 'utf8');
}

function buildMinimalInvoicePdf(lines) {
  const esc = (s) => String(s).replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = lines
    .map((line, idx) => `BT /F1 ${idx === 0 ? 14 : 11} Tf 50 ${760 - idx * 24} Td (${esc(line)}) Tj ET`)
    .join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(textOps, 'utf8')} >>\nstream\n${textOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }
  const xrefPos = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) {
    pdf += `${String(off).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`;
  return Buffer.from(pdf, 'utf8');
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * p) - 1)];
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

class ApiClient {
  constructor(baseUrl, origin) {
    this.baseUrl = baseUrl;
    this.origin = origin;
    this.cookies = new Map();
    this.csrf = '';
  }

  cookieHeader() {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }

  captureCookies(res) {
    const list = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
    for (const raw of list) {
      const pair = raw.split(';', 1)[0].trim();
      const idx = pair.indexOf('=');
      if (idx > 0) this.cookies.set(pair.slice(0, idx), pair.slice(idx + 1));
    }
  }

  async req(path, { method = 'GET', body, timeoutMs = 30_000 } = {}) {
    const isFormData = typeof FormData !== 'undefined' && body instanceof FormData;
    const headers = {
      Origin: this.origin,
      ...(this.cookieHeader() ? { Cookie: this.cookieHeader() } : {}),
      ...(body !== undefined && !isFormData ? { 'Content-Type': 'application/json' } : {}),
      ...(method !== 'GET' && this.csrf ? { 'X-XSRF-TOKEN': this.csrf } : {}),
    };
    const res = await fetch(`${this.baseUrl}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : isFormData ? body : JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    this.captureCookies(res);
    const data = res.status === 204 ? {} : await res.json().catch(() => ({}));
    if (data && data.csrfToken) this.csrf = data.csrfToken;
    return { status: res.status, ok: res.ok, data };
  }
}

async function getDeadlocks(pool) {
  const res = await pool.query(
    `SELECT COALESCE(deadlocks, 0)::bigint AS deadlocks FROM pg_stat_database WHERE datname = current_database()`,
  );
  return Number(res.rows[0]?.deadlocks ?? 0);
}

async function main() {
  const runTag = randomUUID().slice(0, 8);
  const pool = new Pool({ connectionString: DATABASE_URL, connectionTimeoutMillis: 5000, max: 4 });
  const api = new ApiClient(API_BASE_URL, WEB_ORIGIN);

  const report = {
    executedAt: new Date().toISOString(),
    runTag,
    apiBaseUrl: API_BASE_URL,
    burstCount: BURST_COUNT,
    sandboxOrgId: null,
    deadlocks: { before: 0, after: 0, delta: 0 },
    burstUpload: null,
    leaseRecovery: null,
    exhaustedAttemptsCheck: null,
    verdict: 'FAIL',
  };

  try {
    // 1. Provision isolated sandbox org & login
    const sb = await api.req('/demo/sandbox', { method: 'POST', body: {} });
    if (sb.status !== 201) throw new Error(`POST /demo/sandbox failed: ${sb.status}`);
    const admin = sb.data.accounts.find((a) => a.role === 'admin');
    if (!admin) throw new Error('Sandbox missing admin account');
    report.sandboxOrgId = sb.data.organizationId;
    const orgTaxCode = sb.data.taxCode || '0109998883';
    const orgName = sb.data.organizationName || 'Verune Demo Corp';

    const sess = await api.req('/auth/session');
    if (sess.status !== 200) throw new Error(`GET /auth/session failed: ${sess.status}`);

    const login = await api.req('/auth/login', {
      method: 'POST',
      body: { email: admin.email, password: admin.password },
    });
    if (login.status !== 200) throw new Error(`POST /auth/login failed: ${login.status}`);

    const vendorsRes = await api.req('/expenses/vendors');
    if (vendorsRes.status !== 200) throw new Error(`GET /expenses/vendors failed: ${vendorsRes.status}`);
    const vendor = (vendorsRes.data.vendors || []).find((v) => v.status === 'active') || vendorsRes.data.vendors[0];
    if (!vendor) throw new Error('No active vendor in sandbox org');

    const deadlocksBefore = await getDeadlocks(pool);
    report.deadlocks.before = deadlocksBefore;

    // 2. Create BURST_COUNT expenses
    const todayIso = new Date().toISOString().slice(0, 10);
    const expenses = [];
    for (let i = 0; i < BURST_COUNT; i += 1) {
      const subtotal = 1000000 + i * 50000;
      const vat = Math.round(subtotal * 0.1);
      const total = subtotal + vat;
      const created = await api.req('/expenses', {
        method: 'POST',
        body: {
          vendorId: vendor.id,
          title: `Concurrency Burst ${runTag} #${i + 1}`,
          description: 'SKIP LOCKED concurrency test expense',
          currency: 'VND',
          expectedSubtotalVnd: subtotal,
          expectedVatVnd: vat,
          expectedTotalVnd: total,
          vatRatePct: 10,
        },
      });
      if (!created.ok) throw new Error(`Create expense #${i + 1} failed: ${created.status}`);
      expenses.push({ index: i, expense: created.data.expense, subtotal, vat, total });
    }

    // 3. Burst-upload 20 concurrent invoices (15 XML + 5 PDF)
    const uploadStarted = performance.now();
    const uploadResults = await Promise.all(
      expenses.map(async ({ index, expense, subtotal, vat, total }) => {
        const isPdf = index >= 15;
        const nonce = `${runTag}-${String(index + 1).padStart(2, '0')}`;
        const invNum = String(70000000 + Math.floor(Math.random() * 900000) + index).padStart(8, '0');
        let buffer;
        let filename;
        let mimeType;

        if (isPdf) {
          filename = `burst-${nonce}.pdf`;
          mimeType = 'application/pdf';
          buffer = buildMinimalInvoicePdf([
            'HOA DON GIA TRI GIA TANG',
            `Ky hieu: 1C26TQA  |  So hoa don: ${invNum}  |  Ngay lap: ${todayIso}`,
            `Ben ban: ${vendor.name}  |  MST: ${vendor.taxCode}`,
            `Ben mua: ${orgName}  |  MST: ${orgTaxCode}`,
            `Tien hang: ${subtotal.toLocaleString('en-US')} VND`,
            `Thue GTGT 10%: ${vat.toLocaleString('en-US')} VND`,
            `Tong thanh toan: ${total.toLocaleString('en-US')} VND`,
            `Ref: ${nonce}`,
          ]);
        } else {
          filename = `burst-${nonce}.xml`;
          mimeType = 'application/xml';
          buffer = buildDecree123Xml({
            series: '1C26TQA',
            number: invNum,
            issueDate: todayIso,
            sellerName: vendor.name,
            sellerTaxCode: vendor.taxCode,
            buyerName: orgName,
            buyerTaxCode: orgTaxCode,
            subtotal,
            vat,
            total,
            nonce,
          });
        }

        const form = new FormData();
        form.append('file', new Blob([buffer], { type: mimeType }), filename);

        const t0 = performance.now();
        const res = await api.req(`/expenses/${expense.id}/invoices/upload`, {
          method: 'POST',
          body: form,
          timeoutMs: 30_000,
        });
        return {
          index,
          type: isPdf ? 'pdf' : 'xml',
          expenseId: expense.id,
          status: res.status,
          ok: res.ok,
          uploadMs: Math.round(performance.now() - t0),
          invoiceId: res.data?.invoice?.id ?? null,
          jobId: res.data?.job?.id ?? null,
          error: res.ok ? null : JSON.stringify(res.data),
        };
      }),
    );
    const uploadWallMs = Math.round(performance.now() - uploadStarted);

    const jobIds = uploadResults.map((r) => r.jobId).filter(Boolean);
    const invoiceIds = uploadResults.map((r) => r.invoiceId).filter(Boolean);
    const http202Count = uploadResults.filter((r) => r.status === 202).length;
    const httpErrors = uploadResults.filter((r) => !r.ok);

    // 4. Poll PG17 until all jobs reach terminal state
    const observedWorkers = new Set();
    const observedStatusCounts = [];
    const pollStarted = performance.now();
    let finalJobs = [];

    while (performance.now() - pollStarted < POLL_TIMEOUT_MS) {
      const res = await pool.query(
        `SELECT id, expense_id, invoice_id, status, attempts, max_attempts, last_error, locked_by, locked_until, started_at, finished_at, created_at
         FROM extraction_jobs
         WHERE id = ANY($1::uuid[])
         ORDER BY created_at ASC`,
        [jobIds],
      );
      finalJobs = res.rows;
      const counts = {};
      for (const row of finalJobs) {
        counts[row.status] = (counts[row.status] || 0) + 1;
        if (row.locked_by) observedWorkers.add(row.locked_by);
      }
      observedStatusCounts.push({ elapsedMs: Math.round(performance.now() - pollStarted), counts });
      const active = finalJobs.filter((j) => !['completed', 'failed'].includes(j.status)).length;
      if (finalJobs.length === jobIds.length && active === 0) break;
      await sleep(300);
    }
    const processingWallMs = Math.round(performance.now() - pollStarted);

    // Duplicate check across invoice_id
    const dupRes = await pool.query(
      `SELECT invoice_id, count(*)::int AS cnt
       FROM extraction_jobs
       WHERE invoice_id = ANY($1::uuid[])
       GROUP BY invoice_id
       HAVING count(*) > 1`,
      [invoiceIds],
    );

    // Invoice extraction status check
    const invRes = await pool.query(
      `SELECT id, mime_type, extraction_provider, match_status, (extracted_fields IS NOT NULL) AS has_fields
       FROM expense_invoices
       WHERE id = ANY($1::uuid[])`,
      [invoiceIds],
    );

    const jobDurationsMs = finalJobs
      .filter((j) => j.started_at && j.finished_at)
      .map((j) => new Date(j.finished_at).getTime() - new Date(j.started_at).getTime());
    const completedJobs = finalJobs.filter((j) => j.status === 'completed');
    const failedJobs = finalJobs.filter((j) => j.status === 'failed');
    const stuckJobs = finalJobs.filter((j) => !['completed', 'failed'].includes(j.status));
    const attemptsHistogram = {};
    for (const j of finalJobs) {
      attemptsHistogram[j.attempts] = (attemptsHistogram[j.attempts] || 0) + 1;
    }

    report.burstUpload = {
      uploadWallMs,
      processingWallMs,
      totalWallMs: uploadWallMs + processingWallMs,
      xmlCount: uploadResults.filter((r) => r.type === 'xml').length,
      pdfCount: uploadResults.filter((r) => r.type === 'pdf').length,
      http202Count,
      httpErrorCount: httpErrors.length,
      httpErrors,
      totalJobs: finalJobs.length,
      completedJobs: completedJobs.length,
      failedJobs: failedJobs.length,
      failedDetails: failedJobs.map((j) => ({ id: j.id, lastError: j.last_error, attempts: j.attempts })),
      stuckInProcessing: stuckJobs.length,
      duplicateJobsForInvoice: dupRes.rows.length,
      attemptsHistogram,
      observedWorkers: [...observedWorkers],
      jobDurationStatsMs: {
        min: jobDurationsMs.length ? Math.min(...jobDurationsMs) : 0,
        p50: percentile(jobDurationsMs, 0.5),
        p95: percentile(jobDurationsMs, 0.95),
        max: jobDurationsMs.length ? Math.max(...jobDurationsMs) : 0,
      },
      invoicesWithExtractedFields: invRes.rows.filter((r) => r.has_fields).length,
      invoiceProviders: invRes.rows.reduce((acc, r) => {
        const key = r.extraction_provider || 'null';
        acc[key] = (acc[key] || 0) + 1;
        return acc;
      }, {}),
      invoiceMatchStatuses: invRes.rows.reduce((acc, r) => {
        acc[r.match_status] = (acc[r.match_status] || 0) + 1;
        return acc;
      }, {}),
      timelineSamples: observedStatusCounts.slice(0, 15),
    };

    // 5. Test B1: Crashed worker lease-90s recovery (attempts = 1 < max_attempts = 3)
    const sampleRef = uploadResults.find((r) => r.type === 'xml' && r.ok);
    if (!sampleRef) throw new Error('No valid XML invoice available for lease recovery test');

    const crashJobId = randomUUID();
    await pool.query(
      `INSERT INTO extraction_jobs (
         id, organization_id, expense_id, invoice_id, queue_job_id,
         status, attempts, max_attempts, last_error,
         locked_until, locked_by, started_at, finished_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         'processing', 1, 3, 'Simulated worker crash before completion',
         NOW() - INTERVAL '120 seconds', 'worker_crashed_sim_99999',
         NOW() - INTERVAL '150 seconds', NULL
       )`,
      [crashJobId, report.sandboxOrgId, sampleRef.expenseId, sampleRef.invoiceId, `pg:sim_${runTag}`],
    );

    const leaseStart = performance.now();
    const transitions = [];
    let lastSig = '';
    let recoveredRow = null;

    while (performance.now() - leaseStart < LEASE_TIMEOUT_MS) {
      const r = await pool.query(
        `SELECT status, attempts, max_attempts, locked_by, locked_until, last_error, started_at, finished_at
         FROM extraction_jobs WHERE id = $1`,
        [crashJobId],
      );
      const row = r.rows[0];
      const sig = `${row.status}|${row.attempts}|${row.locked_by}`;
      if (sig !== lastSig) {
        transitions.push({
          elapsedMs: Math.round(performance.now() - leaseStart),
          status: row.status,
          attempts: row.attempts,
          maxAttempts: row.max_attempts,
          lockedBy: row.locked_by,
          lastError: row.last_error,
        });
        lastSig = sig;
      }
      if (row.status === 'completed' || row.status === 'failed') {
        recoveredRow = row;
        break;
      }
      await sleep(200);
    }
    const recoveryMs = Math.round(performance.now() - leaseStart);

    report.leaseRecovery = {
      jobId: crashJobId,
      simulatedInitialState: {
        status: 'processing',
        attempts: 1,
        maxAttempts: 3,
        lockedBy: 'worker_crashed_sim_99999',
        lockedUntilOffset: '-120s',
      },
      recovered: recoveredRow?.status === 'completed',
      finalStatus: recoveredRow?.status ?? 'timeout_stuck',
      finalAttempts: recoveredRow?.attempts ?? null,
      attemptsResetDetected: recoveredRow ? recoveredRow.attempts === 1 : false,
      finalLockedBy: recoveredRow?.locked_by ?? null,
      recoveryElapsedMs: recoveryMs,
      transitions,
    };

    // 6. Test B2: Probe exhausted-attempts expired lease (attempts = 3, max_attempts = 3, locked_until = now() - 120s)
    // Checks whether claimPendingExtractionJobs guards against reclaiming jobs with attempts >= max_attempts.
    const exhaustedJobId = randomUUID();
    await pool.query(
      `INSERT INTO extraction_jobs (
         id, organization_id, expense_id, invoice_id, queue_job_id,
         status, attempts, max_attempts, last_error,
         locked_until, locked_by, started_at, finished_at
       ) VALUES (
         $1, $2, $3, $4, $5,
         'processing', 3, 3, 'Simulated crash on final attempt',
         NOW() - INTERVAL '120 seconds', 'worker_crashed_exhausted_99999',
         NOW() - INTERVAL '180 seconds', NULL
       )`,
      [exhaustedJobId, report.sandboxOrgId, sampleRef.expenseId, sampleRef.invoiceId, `pg:exh_${runTag}`],
    );

    const exhStart = performance.now();
    let exhRow = null;
    while (performance.now() - exhStart < 10_000) {
      const r = await pool.query(
        `SELECT status, attempts, max_attempts, locked_by, last_error, finished_at
         FROM extraction_jobs WHERE id = $1`,
        [exhaustedJobId],
      );
      exhRow = r.rows[0];
      if (exhRow.status !== 'processing' || exhRow.locked_by !== 'worker_crashed_exhausted_99999') {
        break;
      }
      await sleep(250);
    }
    const exhElapsedMs = Math.round(performance.now() - exhStart);
    const wasReclaimedDespiteExhausted =
      exhRow.status === 'completed' ||
      (exhRow.status !== 'failed' && exhRow.locked_by !== 'worker_crashed_exhausted_99999') ||
      exhRow.attempts < 3;

    // Wait briefly so it finishes cleanly if reclaimed
    if (exhRow.status !== 'completed' && exhRow.status !== 'failed') {
      const waitEnd = performance.now() + 10_000;
      while (performance.now() < waitEnd) {
        const r = await pool.query(`SELECT status, attempts, locked_by FROM extraction_jobs WHERE id = $1`, [exhaustedJobId]);
        exhRow = r.rows[0];
        if (exhRow.status === 'completed' || exhRow.status === 'failed') break;
        await sleep(250);
      }
    }

    report.exhaustedAttemptsCheck = {
      jobId: exhaustedJobId,
      initialAttempts: 3,
      maxAttempts: 3,
      wasReclaimedDespiteExhausted,
      finalStatus: exhRow.status,
      finalAttempts: exhRow.attempts,
      finalLockedBy: exhRow.locked_by,
      observedElapsedMs: exhElapsedMs,
      note: wasReclaimedDespiteExhausted
        ? 'DEFECT: claimPendingExtractionJobs does not filter attempts < max_attempts and processExtractionJob resets attempts=1 on reclaim.'
        : 'Exhausted job was not reclaimed as completed.',
    };

    const deadlocksAfter = await getDeadlocks(pool);
    report.deadlocks.after = deadlocksAfter;
    report.deadlocks.delta = deadlocksAfter - deadlocksBefore;

    const burstOk =
      report.burstUpload.http202Count === BURST_COUNT &&
      report.burstUpload.completedJobs === BURST_COUNT &&
      report.burstUpload.stuckInProcessing === 0 &&
      report.burstUpload.duplicateJobsForInvoice === 0 &&
      report.deadlocks.delta === 0;
    const leaseOk = report.leaseRecovery.recovered === true;

    report.verdict = burstOk && leaseOk ? 'PASS' : 'FAIL';
  } finally {
    await pool.end();
  }

  mkdirSync(dirname(OUT_PATH), { recursive: true });
  writeFileSync(OUT_PATH, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
  if (report.verdict !== 'PASS') process.exitCode = 1;
}

main().catch((err) => {
  console.error(err.stack || err.message);
  process.exitCode = 1;
});
