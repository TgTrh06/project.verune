import http from 'k6/http';
import { check, sleep } from 'k6';
import { Counter, Trend } from 'k6/metrics';

const BASE_URL = (__ENV.API_BASE_URL || 'http://host.docker.internal:8081/api/v1').replace(/\/$/, '');
const WEB_ORIGIN = (__ENV.WEB_ORIGIN || 'http://127.0.0.1:8080').replace(/\/$/, '');
const SESSION_COOKIE_NAME = 'VERUNE_SESSION';

const endpointErrors = new Counter('verune_endpoint_errors');
const writeCount = new Counter('verune_write_requests');
const readCount = new Counter('verune_read_requests');
const createExpenseDuration = new Trend('verune_create_expense_ms', true);

export const options = {
  stages: [
    { duration: '15s', target: 20 },
    { duration: '20s', target: 50 },
    { duration: '15s', target: 100 },
    { duration: '10s', target: 0 },
  ],
  thresholds: {
    http_req_failed: ['rate<0.01'],
    http_req_duration: ['p(95)<500', 'p(99)<1500'],
  },
  summaryTrendStats: ['avg', 'min', 'med', 'p(90)', 'p(95)', 'p(99)', 'max'],
  discardResponseBodies: false,
};

function extractSessionCookie(res) {
  if (res.cookies && res.cookies[SESSION_COOKIE_NAME] && res.cookies[SESSION_COOKIE_NAME].length > 0) {
    return `${SESSION_COOKIE_NAME}=${res.cookies[SESSION_COOKIE_NAME][0].value}`;
  }
  const setCookie = res.headers['Set-Cookie'] || res.headers['set-cookie'];
  if (!setCookie) return '';
  const values = Array.isArray(setCookie) ? setCookie : [setCookie];
  for (const raw of values) {
    const pair = String(raw).split(';', 1)[0].trim();
    if (pair.startsWith(`${SESSION_COOKIE_NAME}=`)) {
      return pair;
    }
  }
  return '';
}

function safeJson(res) {
  try {
    return res.json();
  } catch {
    return null;
  }
}

export function setup() {
  const sandboxRes = http.post(`${BASE_URL}/demo/sandbox`, JSON.stringify({}), {
    headers: {
      'Content-Type': 'application/json',
      Origin: WEB_ORIGIN,
    },
    tags: { endpoint: 'setup:sandbox' },
    timeout: '30s',
  });

  if (sandboxRes.status !== 201) {
    throw new Error(`Sandbox creation failed: status=${sandboxRes.status} body=${sandboxRes.body}`);
  }
  const sandbox = safeJson(sandboxRes);
  if (!sandbox || !Array.isArray(sandbox.accounts)) {
    throw new Error(`Invalid sandbox response: ${sandboxRes.body}`);
  }
  const adminAccount = sandbox.accounts.find((a) => a.role === 'admin');
  if (!adminAccount) {
    throw new Error('No admin account returned by /demo/sandbox');
  }

  const sessionRes = http.get(`${BASE_URL}/auth/session`, {
    headers: { Origin: WEB_ORIGIN },
    tags: { endpoint: 'setup:session' },
    timeout: '15s',
  });
  if (sessionRes.status !== 200) {
    throw new Error(`GET /auth/session failed: status=${sessionRes.status}`);
  }
  const sessionBody = safeJson(sessionRes) || {};
  const anonCookie = extractSessionCookie(sessionRes);
  const anonCsrf = sessionBody.csrfToken || '';
  if (!anonCookie || !anonCsrf) {
    throw new Error(`Missing anon session cookie or csrfToken: cookie=${Boolean(anonCookie)} csrf=${Boolean(anonCsrf)}`);
  }

  const loginRes = http.post(
    `${BASE_URL}/auth/login`,
    JSON.stringify({ email: adminAccount.email, password: adminAccount.password }),
    {
      headers: {
        'Content-Type': 'application/json',
        Origin: WEB_ORIGIN,
        Cookie: anonCookie,
        'X-XSRF-TOKEN': anonCsrf,
      },
      tags: { endpoint: 'setup:login' },
      timeout: '15s',
    },
  );
  if (loginRes.status !== 200) {
    throw new Error(`POST /auth/login failed: status=${loginRes.status} body=${loginRes.body}`);
  }
  const loginBody = safeJson(loginRes) || {};
  const authCookie = extractSessionCookie(loginRes) || anonCookie;
  const authCsrf = loginBody.csrfToken || anonCsrf;

  const vendorsRes = http.get(`${BASE_URL}/expenses/vendors`, {
    headers: {
      Origin: WEB_ORIGIN,
      Cookie: authCookie,
    },
    tags: { endpoint: 'setup:vendors' },
    timeout: '15s',
  });
  if (vendorsRes.status !== 200) {
    throw new Error(`GET /expenses/vendors failed: status=${vendorsRes.status}`);
  }
  const vendorsBody = safeJson(vendorsRes) || {};
  const activeVendor = (vendorsBody.vendors || []).find((v) => v.status === 'active') || (vendorsBody.vendors || [])[0];
  if (!activeVendor || !activeVendor.id) {
    throw new Error('No active vendor found in sandbox org');
  }

  return {
    baseUrl: BASE_URL,
    webOrigin: WEB_ORIGIN,
    organizationId: sandbox.organizationId,
    cookieHeader: authCookie,
    csrfToken: authCsrf,
    vendorId: activeVendor.id,
  };
}

export default function (data) {
  const baseHeaders = {
    Origin: data.webOrigin,
    Cookie: data.cookieHeader,
  };

  const roll = Math.random();
  let res;
  let endpointName;

  if (roll < 0.21) {
    endpointName = 'GET /expenses/dashboard';
    readCount.add(1);
    res = http.get(`${data.baseUrl}/expenses/dashboard`, {
      headers: baseHeaders,
      tags: { endpoint: endpointName, kind: 'read' },
    });
  } else if (roll < 0.46) {
    endpointName = 'GET /expenses';
    readCount.add(1);
    res = http.get(`${data.baseUrl}/expenses`, {
      headers: baseHeaders,
      tags: { endpoint: endpointName, kind: 'read' },
    });
  } else if (roll < 0.67) {
    endpointName = 'GET /expenses/sidebar-counts';
    readCount.add(1);
    res = http.get(`${data.baseUrl}/expenses/sidebar-counts`, {
      headers: baseHeaders,
      tags: { endpoint: endpointName, kind: 'read' },
    });
  } else if (roll < 0.82) {
    endpointName = 'GET /expenses/reports/summary';
    readCount.add(1);
    res = http.get(`${data.baseUrl}/expenses/reports/summary`, {
      headers: baseHeaders,
      tags: { endpoint: endpointName, kind: 'read' },
    });
  } else if (roll < 0.96) {
    endpointName = 'GET /expenses/fraud-alerts';
    readCount.add(1);
    res = http.get(`${data.baseUrl}/expenses/fraud-alerts`, {
      headers: baseHeaders,
      tags: { endpoint: endpointName, kind: 'read' },
    });
  } else {
    endpointName = 'POST /expenses';
    writeCount.add(1);
    const subtotal = 1000000 + ((__VU * 1000 + __ITER) % 50) * 100000;
    const vat = Math.round(subtotal * 0.1);
    const total = subtotal + vat;
    const payload = JSON.stringify({
      vendorId: data.vendorId,
      title: `K6 Load Expense VU${__VU}-${__ITER}`,
      description: 'Automated k6 spike write sample',
      currency: 'VND',
      expectedSubtotalVnd: subtotal,
      expectedVatVnd: vat,
      expectedTotalVnd: total,
      vatRatePct: 10,
    });
    res = http.post(`${data.baseUrl}/expenses`, payload, {
      headers: {
        ...baseHeaders,
        'Content-Type': 'application/json',
        'X-XSRF-TOKEN': data.csrfToken,
      },
      tags: { endpoint: endpointName, kind: 'write' },
    });
    createExpenseDuration.add(res.timings.duration);
  }

  const ok = check(res, {
    'status is 2xx': (r) => r.status >= 200 && r.status < 300,
    'has X-Request-ID': (r) => Boolean(r.headers['X-Request-Id'] || r.headers['x-request-id']),
  });

  if (!ok) {
    endpointErrors.add(1, { endpoint: endpointName, status: String(res.status) });
  }

  sleep(0.2 + Math.random() * 0.25);
}

export function teardown(data) {
  console.log(`k6 teardown complete for sandbox orgId=${data.organizationId}`);
}
