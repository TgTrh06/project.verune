import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import AxeBuilder from '@axe-core/playwright';
import { expect, type Page, type TestInfo } from '@playwright/test';

export const WEB_URL = process.env.VERUNE_E2E_BASE_URL ?? 'http://127.0.0.1:8080';
export const API_URL = process.env.VERUNE_E2E_API_URL ?? 'http://127.0.0.1:8081/api/v1';
export const AGENT_URL = process.env.VERUNE_E2E_AGENT_URL ?? 'http://127.0.0.1:8090';
export const MAILPIT_URL = process.env.VERUNE_E2E_MAILPIT_URL ?? 'http://127.0.0.1:8026';

export const EVIDENCE_DIR = join(process.cwd(), 'docs/qa/evidence/full-suite/e2e');
const SANDBOX_CACHE_FILE = join(EVIDENCE_DIR, '.shared-sandbox.json');

export interface SandboxAccount {
  role: 'admin' | 'accountant' | 'vendor';
  labelVi: string;
  email: string;
  password: string;
}

export interface SandboxInfo {
  organizationId: string;
  organizationName: string;
  taxCode: string;
  seededVendorsCount: number;
  seededExpensesCount: number;
  accounts: SandboxAccount[];
}

export function ensureEvidenceDir() {
  mkdirSync(EVIDENCE_DIR, { recursive: true });
}

export function recordMetric(filename: string, data: unknown) {
  ensureEvidenceDir();
  const fullPath = join(EVIDENCE_DIR, filename);
  mkdirSync(dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, JSON.stringify(data, null, 2), 'utf8');
}

export function appendMetric(filename: string, entry: unknown) {
  ensureEvidenceDir();
  const fullPath = join(EVIDENCE_DIR, filename);
  let arr: unknown[] = [];
  if (existsSync(fullPath)) {
    try {
      arr = JSON.parse(readFileSync(fullPath, 'utf8'));
      if (!Array.isArray(arr)) arr = [];
    } catch {
      arr = [];
    }
  }
  arr.push(entry);
  writeFileSync(fullPath, JSON.stringify(arr, null, 2), 'utf8');
}

export function getSandboxAccount(sandbox: SandboxInfo, role: 'admin' | 'accountant' | 'vendor'): SandboxAccount {
  const acc = sandbox.accounts.find(a => a.role === role);
  if (!acc) throw new Error(`Missing ${role} account in sandbox`);
  return acc;
}

export class LiveApiClient {
  private cookies = new Map<string, string>();
  public csrfToken = '';

  constructor(private readonly baseUrl = API_URL) {}

  private cookieHeader(): string {
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  private absorbCookies(res: Response) {
    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : res.headers.get('set-cookie')
          ? [res.headers.get('set-cookie') as string]
          : [];
    for (const raw of setCookies) {
      const pair = raw.split(';')[0];
      const idx = pair.indexOf('=');
      if (idx > 0) {
        const name = pair.slice(0, idx).trim();
        const val = pair.slice(idx + 1).trim();
        if (!val) this.cookies.delete(name);
        else this.cookies.set(name, val);
      }
    }
  }

  exportCookieHeader(): string {
    return this.cookieHeader();
  }

  async request(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; headers: Headers; text: string; json: <T = unknown>() => T; buffer: Buffer }> {
    const headers = new Headers(init.headers ?? {});
    const cookie = this.cookieHeader();
    if (cookie && !headers.has('cookie')) headers.set('cookie', cookie);
    const method = (init.method ?? 'GET').toUpperCase();
    if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(method) && this.csrfToken && !headers.has('x-xsrf-token')) {
      headers.set('x-xsrf-token', this.csrfToken);
    }
    if (!headers.has('origin')) {
      headers.set('origin', WEB_URL);
    }
    const url = path.startsWith('http') ? path : `${this.baseUrl}${path.startsWith('/') ? '' : '/'}${path}`;
    const res = await fetch(url, { ...init, headers });
    this.absorbCookies(res);
    const ab = await res.arrayBuffer();
    const buffer = Buffer.from(ab);
    const text = buffer.toString('utf8');
    return {
      status: res.status,
      headers: res.headers,
      text,
      buffer,
      json: <T = unknown>() => JSON.parse(text) as T,
    };
  }

  async getSession() {
    const res = await this.request('/auth/session');
    if (res.status === 200) {
      const body = res.json<{ authenticated: boolean; csrfToken?: string; account?: Record<string, unknown> | null }>();
      if (body.csrfToken) this.csrfToken = body.csrfToken;
      return { res, body };
    }
    return { res, body: null };
  }

  async login(email: string, password: string, retries = 3) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (!this.csrfToken) await this.getSession();
      const res = await this.request('/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });
      if (res.status === 429 && attempt < retries) {
        await new Promise(r => setTimeout(r, 15_000));
        continue;
      }
      if (res.status === 200) {
        const body = res.json<{ authenticated: boolean; csrfToken?: string; account: Record<string, unknown> }>();
        if (body.csrfToken) this.csrfToken = body.csrfToken;
        return { res, body };
      }
      return { res, body: null };
    }
    throw new Error(`Login exhausted retries due to 429 for ${email}`);
  }

  async logout() {
    return this.request('/auth/logout', { method: 'POST' });
  }
}

export async function createFreshSandbox(): Promise<SandboxInfo> {
  const client = new LiveApiClient(`${WEB_URL}/api/v1`);
  await client.getSession();
  const res = await client.request('/demo/sandbox', { method: 'POST' });
  if (res.status !== 201) {
    throw new Error(`POST /demo/sandbox failed with ${res.status}: ${res.text}`);
  }
  return res.json<SandboxInfo>();
}

/**
 * Reuse one shared sandbox org across specs in the same run (saves rate limit quota:
 * max 40 sandboxes / 15 min / IP) when strict isolation is not required.
 */
export async function getSharedSandbox(): Promise<SandboxInfo> {
  ensureEvidenceDir();
  if (existsSync(SANDBOX_CACHE_FILE)) {
    try {
      const cached = JSON.parse(readFileSync(SANDBOX_CACHE_FILE, 'utf8')) as SandboxInfo;
      const admin = getSandboxAccount(cached, 'admin');
      const client = new LiveApiClient(`${WEB_URL}/api/v1`);
      const login = await client.login(admin.email, admin.password);
      if (login.res.status === 200) return cached;
    } catch {
      // recreate below
    }
  }
  const fresh = await createFreshSandbox();
  writeFileSync(SANDBOX_CACHE_FILE, JSON.stringify(fresh, null, 2), 'utf8');
  return fresh;
}

export async function uiLogin(page: Page, email: string, password: string) {
  for (let attempt = 0; attempt < 3; attempt++) {
    await page.goto('/#login');
    await page.locator('input[name="email"]').waitFor({ state: 'visible' });
    await page.locator('input[name="email"]').fill(email);
    await page.locator('input[name="password"]').fill(password);
    const respPromise = page
      .waitForResponse(r => r.url().includes('/api/v1/auth/login') && r.request().method() === 'POST', {
        timeout: 15_000,
      })
      .catch(() => null);
    await page.getByTestId('auth-submit-btn').click();
    const resp = await respPromise;
    if (resp && resp.status() === 429 && attempt < 2) {
      await page.waitForTimeout(20_000);
      continue;
    }
    await expect(page).not.toHaveURL(/\/#login$/, { timeout: 20_000 });
    return;
  }
}

export async function uiLogout(page: Page) {
  const res = await page.request.post(`${WEB_URL}/api/v1/auth/logout`, {
    headers: { origin: WEB_URL },
  });
  // Reloading ensures React clears in-memory session state
  if (res.status() === 204 || res.status() === 401) {
    await page.goto('/#login');
    await expect(page.locator('input[name="email"]')).toBeVisible({ timeout: 15_000 });
  }
}

export async function waitForExpenseJobSettled(
  api: LiveApiClient,
  expenseId: string,
  expectedMinInvoiceVersion = 1,
  timeoutMs = 45_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await api.request(`/expenses/${expenseId}`);
    if (res.status !== 200) throw new Error(`GET /expenses/${expenseId} returned ${res.status}`);
    const detail = res.json<{
      expense: {
        id: string;
        code: string;
        status: string;
        matchStatus?: string;
        fraudAlertCount?: number;
        fraudFindings?: Array<{ code: string; severity: string; message?: string }>;
      };
      activeInvoice: {
        id: string;
        version: number;
        filename: string;
        mimeType: string;
        extractionStatus?: string;
        extractedFields?: Record<string, unknown> | null;
        editedFields?: Record<string, unknown> | null;
        overrideHistory?: Array<Record<string, unknown>>;
        boundingBoxes?: Array<Record<string, unknown>>;
        warnings?: string[];
        hasDigitalSignature?: boolean;
        fraudFindings?: Array<{ code: string; severity: string; message?: string }>;
      } | null;
      invoices: Array<{ id: string; version: number }>;
      jobs: Array<{ id: string; status: string; attempts: number; lastError?: string | null }>;
    }>();
    const active = detail.activeInvoice;
    const activeJob = detail.jobs[0];
    const hasMinVersion = active && active.version >= expectedMinInvoiceVersion;
    const jobDone = !activeJob || ['completed', 'succeeded', 'failed', 'dead_letter'].includes(activeJob.status);
    const expenseSettled = ['matched', 'mismatch', 'flagged', 'approved', 'rejected', 'failed', 'proposed'].includes(
      detail.expense.status,
    );
    if (hasMinVersion && jobDone && expenseSettled) {
      return detail;
    }
    await new Promise(r => setTimeout(r, 800));
  }
  throw new Error(`Timed out waiting for OCR job on expense ${expenseId} (v>=${expectedMinInvoiceVersion})`);
}

interface MailpitListResponse {
  messages: Array<{
    ID: string;
    Created: string;
    Subject: string;
    To: Array<{ Address: string }>;
    Snippet?: string;
  }>;
}

interface MailpitMessageDetail {
  ID: string;
  Subject: string;
  Text: string;
  HTML: string;
}

export async function fetchLatestOtpFromMailpit(
  recipientEmail: string,
  afterTimestampMs: number,
  timeoutMs = 25_000,
): Promise<{ messageId: string; subject: string; otp: string }> {
  const target = recipientEmail.trim().toLowerCase();
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const res = await fetch(`${MAILPIT_URL}/api/v1/messages?limit=50`);
    if (res.ok) {
      const data = (await res.json()) as MailpitListResponse;
      const matches = (data.messages ?? []).filter(m => {
        const toHit = (m.To ?? []).some(t => t.Address?.trim().toLowerCase() === target);
        const createdMs = Date.parse(m.Created);
        return toHit && (Number.isNaN(createdMs) || createdMs >= afterTimestampMs - 5_000);
      });
      if (matches.length > 0) {
        matches.sort((a, b) => Date.parse(b.Created) - Date.parse(a.Created));
        const latest = matches[0];
        const detailRes = await fetch(`${MAILPIT_URL}/api/v1/message/${latest.ID}`);
        if (detailRes.ok) {
          const detail = (await detailRes.json()) as MailpitMessageDetail;
          const body = `${detail.Text ?? ''}\n${detail.HTML ?? ''}`;
          // Match 6-digit code cleanly (prefer standalone 6 digits not part of longer number/hex)
          const otpMatch = body.match(/(?<!\d)(\d{6})(?!\d)/);
          if (otpMatch) {
            return { messageId: latest.ID, subject: detail.Subject, otp: otpMatch[1] };
          }
        }
      }
    }
    await new Promise(r => setTimeout(r, 700));
  }
  throw new Error(`No 6-digit OTP email found in Mailpit for ${recipientEmail} within ${timeoutMs}ms`);
}

export function buildDecree123Xml(opts: {
  series?: string;
  number: string;
  issueDate?: string;
  sellerName: string;
  sellerTaxCode: string;
  buyerName: string;
  buyerTaxCode: string;
  subtotal: number;
  vat: number;
  total: number;
  signed: boolean;
  mccqt?: string;
}): Buffer {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const series = opts.series ?? '1C26TVR';
  const issueDate = opts.issueDate ?? '2026-12-28';
  const mccqt = opts.mccqt ?? `M1-26-QA-${opts.number}`;
  const sigXml = opts.signed
    ? `<DSCKS><NBan><Signature><SignatureValue>VERUNE_QA_XMLDSIG_VALID_${opts.number}</SignatureValue><KeyInfo><X509Data><X509SubjectName>CN=${esc(opts.sellerName)}, MST=${opts.sellerTaxCode}</X509SubjectName><X509Certificate>VERUNE_QA_CERT</X509Certificate></X509Data></KeyInfo></Signature></NBan><CQT><Signature><SignatureValue>CQT_QA_SIG</SignatureValue></Signature></CQT></DSCKS>`
    : '';
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<HDon>
  <DLHDon>
    <TTChung>
      <KHMSHDon>1</KHMSHDon>
      <KHHDon>${esc(series)}</KHHDon>
      <SHDon>${esc(opts.number)}</SHDon>
      <NLap>${esc(issueDate)}</NLap>
      <DVTTe>VND</DVTTe>
    </TTChung>
    <NDHDon>
      <NBan>
        <Ten>${esc(opts.sellerName)}</Ten>
        <MST>${esc(opts.sellerTaxCode)}</MST>
      </NBan>
      <NMua>
        <Ten>${esc(opts.buyerName)}</Ten>
        <MST>${esc(opts.buyerTaxCode)}</MST>
      </NMua>
      <DSHHDVu>
        <HHDVu>
          <STT>1</STT>
          <MHHDVu>DV-QA</MHHDVu>
          <THHDVu>Dich vu thiet bi van phong QA</THHDVu>
          <DVTinh>Goi</DVTinh>
          <SLuong>1</SLuong>
          <DGia>${opts.subtotal}</DGia>
          <ThTien>${opts.subtotal}</ThTien>
          <TSuat>10%</TSuat>
        </HHDVu>
      </DSHHDVu>
      <TToan>
        <TgTCThue>${opts.subtotal}</TgTCThue>
        <TgTThue>${opts.vat}</TgTThue>
        <TgTTTBSo>${opts.total}</TgTTTBSo>
      </TToan>
    </NDHDon>
  </DLHDon>
  <MCCQT>${esc(mccqt)}</MCCQT>
  ${sigXml}
</HDon>`;
  return Buffer.from(xml, 'utf8');
}

export function buildMinimalInvoicePdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const textOps = lines
    .map((line, idx) => `BT /F1 ${idx === 0 ? 15 : 11} Tf 50 ${760 - idx * 24} Td (${esc(line)}) Tj ET`)
    .join('\n');
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(textOps, 'utf8')} >>\nstream\n${textOps}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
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

export function attachErrorCollector(
  page: Page,
  options?: { ignoreStatuses?: number[]; ignorePatterns?: RegExp[] },
) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  const ignoreStatuses = options?.ignoreStatuses ?? [];
  const ignorePatterns = options?.ignorePatterns ?? [];

  page.on('pageerror', err => {
    pageErrors.push(err.message);
  });
  page.on('console', msg => {
    if (msg.type() !== 'error') return;
    const text = msg.text();
    if (ignoreStatuses.some(s => text.includes(`status of ${s}`))) return;
    if (ignorePatterns.some(p => p.test(text))) return;
    // Ignore browser-native failed-to-load resource messages caused by intentional abort/cancel on navigation
    if (/ERR_ABORTED/i.test(text)) return;
    consoleErrors.push(text);
  });

  return {
    consoleErrors,
    pageErrors,
    reset() {
      consoleErrors.length = 0;
      pageErrors.length = 0;
    },
    assertClean(label: string) {
      expect(pageErrors, `Page errors on ${label}`).toEqual([]);
      expect(consoleErrors, `Console errors on ${label}`).toEqual([]);
    },
  };
}

export async function assertNoHorizontalOverflow(page: Page, label: string): Promise<number> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `Horizontal overflow (${overflow}px) on ${label}`).toBeLessThanOrEqual(1);
  return overflow;
}

export async function setAppTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate(t => {
    window.localStorage.setItem('verune.theme', t);
    document.documentElement.setAttribute('data-theme', t);
    document.documentElement.style.colorScheme = t;
  }, theme);
  await page.waitForTimeout(150);
}

export interface AxeViolationSummary {
  id: string;
  impact: string | null | undefined;
  description: string;
  nodesCount: number;
  targets: string[];
}

export async function runAxeAudit(
  page: Page,
  label: string,
  testInfo?: TestInfo,
  theme: 'light' | 'dark' = 'light',
): Promise<AxeViolationSummary[]> {
  const result = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa'])
    .analyze();

  const summary: AxeViolationSummary[] = result.violations.map(v => ({
    id: v.id,
    impact: v.impact,
    description: v.description,
    nodesCount: v.nodes.length,
    targets: v.nodes.slice(0, 5).map(n => n.target.join(' ')),
  }));

  const blocking = summary.filter(v => v.impact === 'critical' || v.impact === 'serious');

  appendMetric('axe-results.json', {
    project: testInfo?.project.name ?? 'unknown',
    route: label,
    theme,
    totalViolations: summary.length,
    blockingViolations: blocking.length,
    violations: summary,
  });

  expect
    .soft(blocking, `Critical/Serious WCAG 2.1 AA violations on ${label} (${theme}): ${JSON.stringify(blocking)}`)
    .toEqual([]);

  return summary;
}
