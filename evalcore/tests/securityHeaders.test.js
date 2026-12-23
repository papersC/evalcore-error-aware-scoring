const { createApp } = require('../src/app');
const { createScanRouter } = require('../src/routes/scan');
const { createLimiters } = require('../src/middleware/rateLimit');

// The real web server on a free port, with fake parts.
let server;
let base;

async function start({ production = false, limits } = {}) {
  const router = createScanRouter({
    followRedirectsFn: async () => new URL('https://example.com/'),
    orchestrator: { startScan: async () => ({ id: 'x', status: 'queued' }) },
    repository: { getScanForUser: async () => null, getResults: async () => [] },
    getUserId: async () => 1,
    logger: { error: () => {} },
  });
  const config = { production, trustProxy: 1, publicHost: 'evalcore.example.com' };
  const app = createApp({ scanRouter: router, limiters: createLimiters(limits), config });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
}

afterEach(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
});

// Reads the Content-Security-Policy into a list: { 'script-src': ["'self'"], ... }
function parseCsp(response) {
  const csp = {};
  for (const part of response.headers.get('content-security-policy').split(';')) {
    const [name, ...values] = part.trim().split(/\s+/);
    if (name) csp[name] = values;
  }
  return csp;
}

describe('security headers on the home page (development)', () => {
  test('the main headers are present', async () => {
    await start();
    const response = await fetch(base);

    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('referrer-policy')).toBe('no-referrer');
    expect(response.headers.get('permissions-policy')).toContain('camera=()');
    expect(response.headers.get('cross-origin-opener-policy')).toBe('same-origin');
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  test('the Content-Security-Policy is strict', async () => {
    await start();
    const csp = parseCsp(await fetch(base));

    expect(csp['default-src']).toEqual(["'self'"]);
    expect(csp['script-src']).toEqual(["'self'"]);
    expect(csp['style-src']).toEqual(["'self'"]);
    expect(csp['object-src']).toEqual(["'none'"]);
    expect(csp['frame-ancestors']).toEqual(["'none'"]);
    expect(csp['form-action']).toEqual(["'self'"]);
    expect(csp['base-uri']).toEqual(["'self'"]);
  });

  test('no policy allows inline code or eval', async () => {
    await start();
    const header = (await fetch(base)).headers.get('content-security-policy');
    expect(header).not.toContain('unsafe-inline');
    expect(header).not.toContain('unsafe-eval');
  });

  test('HSTS and upgrade-insecure-requests are off, so http://localhost keeps working', async () => {
    await start();
    const response = await fetch(base);
    expect(response.headers.get('strict-transport-security')).toBeNull();
    expect(parseCsp(response)['upgrade-insecure-requests']).toBeUndefined();
  });
});

describe('security headers in production', () => {
  // In production, a request over plain http is redirected. These requests come
  // through a proxy that handles https, so they carry this header.
  const https = { headers: { 'X-Forwarded-Proto': 'https' } };

  test('HSTS is sent with 180 days', async () => {
    await start({ production: true });
    const response = await fetch(base, https);
    expect(response.headers.get('strict-transport-security')).toBe('max-age=15552000');
  });

  test('upgrade-insecure-requests is added', async () => {
    await start({ production: true });
    expect(parseCsp(await fetch(base, https))['upgrade-insecure-requests']).toEqual([]);
  });
});

describe('every kind of answer has the headers', () => {
  test.each([
    ['the style sheet', '/style.css', 200],
    ['the update script', '/scan-status.js', 200],
    ['a page that does not exist', '/nothing-here', 404],
    // A person who is not logged in is sent to the login page.
    ['a scan page without a login', '/scan/22222222-2222-4222-8222-222222222222', 303],
  ])('%s', async (label, path, status) => {
    await start();
    const response = await fetch(`${base}${path}`, { redirect: 'manual' });
    expect(response.status).toBe(status);
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    // Express makes its own, even stricter policy ('none') for a page that does not exist.
    expect(response.headers.get('content-security-policy')).toMatch(/default-src '(self|none)'/);
  });

  test('the "too many requests" answer has them too', async () => {
    await start({ limits: { general: { limit: 1 } } });
    await fetch(base);
    const refused = await fetch(base);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('x-frame-options')).toBe('DENY');
  });
});
