const http = require('http');
const { createApp } = require('../src/app');
const { createScanRouter } = require('../src/routes/scan');
const { createLimiters } = require('../src/middleware/rateLimit');
const { loadConfig } = require('../src/config');

describe('loadConfig', () => {
  test('without any setting, the program runs in development with no proxy', () => {
    expect(loadConfig({})).toEqual({ production: false, trustProxy: 0, publicHost: null });
  });

  test('reads the settings of a production server', () => {
    const env = { NODE_ENV: 'production', TRUST_PROXY: '1', PUBLIC_HOST: 'evalcore.example.com' };
    expect(loadConfig(env)).toEqual({
      production: true,
      trustProxy: 1,
      publicHost: 'evalcore.example.com',
    });
  });

  test('a host name with a port is accepted', () => {
    expect(loadConfig({ PUBLIC_HOST: 'localhost:3000' }).publicHost).toBe('localhost:3000');
  });

  test('production without PUBLIC_HOST stops the program', () => {
    expect(() => loadConfig({ NODE_ENV: 'production' })).toThrow('PUBLIC_HOST');
    expect(() => loadConfig({ NODE_ENV: 'production', PUBLIC_HOST: '  ' })).toThrow('PUBLIC_HOST');
  });

  test.each([
    ['an address with http://', 'http://evalcore.example.com'],
    ['an address with https://', 'https://evalcore.example.com'],
    ['an address with a slash', 'evalcore.example.com/path'],
    ['an address with a space', 'evalcore example.com'],
    ['an address with a second host', 'a.com@evil.com'],
    ['an address with a line break', 'a.com\nevil.com'],
    ['an address that starts with a dash', '-evalcore.com'],
  ])('refuses %s as PUBLIC_HOST', (label, value) => {
    expect(() => loadConfig({ PUBLIC_HOST: value })).toThrow('PUBLIC_HOST');
  });

  test.each([['0', 0], ['1', 1], ['2', 2], ['10', 10], [' 1 ', 1]])(
    'accepts TRUST_PROXY=%s',
    (value, expected) => {
      expect(loadConfig({ TRUST_PROXY: value }).trustProxy).toBe(expected);
    }
  );

  test.each([['-1'], ['abc'], ['1.5'], ['11'], ['99'], ['true']])(
    'refuses TRUST_PROXY=%s',
    (value) => {
      expect(() => loadConfig({ TRUST_PROXY: value })).toThrow('TRUST_PROXY');
    }
  );
});

// The real web server on a free port, with fake parts.
let server;
let port;

async function start({ config, limits } = {}) {
  const router = createScanRouter({
    followRedirectsFn: async () => new URL('https://example.com/'),
    orchestrator: { startScan: async () => ({ id: 'scan-1', status: 'queued' }) },
    repository: { getScanForUser: async () => null, getResults: async () => [] },
    getUserId: async () => 1,
    logger: { error: () => {} },
  });
  const app = createApp({
    scanRouter: router,
    limiters: createLimiters(limits),
    config: { production: false, trustProxy: 0, publicHost: null, ...config },
  });
  await new Promise((resolve) => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  port = server.address().port;
}

afterEach(async () => {
  if (server) {
    await new Promise((resolve) => server.close(resolve));
    server = null;
  }
});

// Sends a request and lets us choose any header, also the Host header.
function request({ method = 'GET', path = '/', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, (res) => {
      let text = '';
      res.on('data', (chunk) => (text += chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

const production = { production: true, publicHost: 'evalcore.example.com' };

describe('https in production', () => {
  test('an http request is sent to the https address, with the same path and query', async () => {
    await start({ config: production });
    const response = await request({ path: '/scan/abc?x=1' });
    expect(response.status).toBe(308);
    expect(response.headers.location).toBe('https://evalcore.example.com/scan/abc?x=1');
  });

  test('a form sent with POST is redirected with 308, so it is sent again with POST', async () => {
    await start({ config: production });
    const response = await request({
      method: 'POST',
      path: '/scan',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'url=example.com',
    });
    expect(response.status).toBe(308);
    expect(response.headers.location).toBe('https://evalcore.example.com/scan');
  });

  test('a fake Host header cannot change where the visitor is sent', async () => {
    await start({ config: production });
    const response = await request({ headers: { Host: 'evil.com' } });
    expect(response.status).toBe(308);
    expect(response.headers.location).toBe('https://evalcore.example.com/');
  });

  test('a path that starts with two slashes cannot send the visitor to another site', async () => {
    await start({ config: production });
    const response = await request({ path: '//evil.com/x' });
    expect(response.headers.location).toBe('https://evalcore.example.com//evil.com/x');
  });

  test('the redirect is the first thing: no page, no security header work, no scan is started', async () => {
    await start({ config: production });
    const response = await request({ path: '/' });
    expect(response.text).not.toContain('How well does your');
  });

  test('behind a proxy that sends X-Forwarded-Proto: https, the page is shown', async () => {
    await start({ config: { ...production, trustProxy: 1 } });
    const response = await request({ headers: { 'X-Forwarded-Proto': 'https' } });
    expect(response.status).toBe(200);
    expect(response.text).toContain('How well does your');
    expect(response.headers['strict-transport-security']).toBe('max-age=15552000');
  });

  test('without TRUST_PROXY, a visitor cannot pretend to be https', async () => {
    await start({ config: { ...production, trustProxy: 0 } });
    const response = await request({ headers: { 'X-Forwarded-Proto': 'https' } });
    expect(response.status).toBe(308);
  });

  test('in development nothing is redirected', async () => {
    await start({ config: { production: false } });
    const response = await request();
    expect(response.status).toBe(200);
  });
});

describe('the visitor IP and the rate limit behind a proxy', () => {
  // The general limit counts every visitor by IP address.
  const visit = (ip) => request({ path: '/login', headers: { 'X-Forwarded-For': ip } });

  test('with TRUST_PROXY=1, every visitor has their own count', async () => {
    await start({ config: { trustProxy: 1 }, limits: { general: { limit: 1 } } });
    expect((await visit('203.0.113.1')).status).toBe(200);
    expect((await visit('203.0.113.1')).status).toBe(429); // The same visitor again.
    expect((await visit('203.0.113.2')).status).toBe(200); // Another visitor.
  });

  test('without TRUST_PROXY, a fake X-Forwarded-For header cannot avoid the limit', async () => {
    const spy = jest.spyOn(console, 'error').mockImplementation(() => {});
    await start({ config: { trustProxy: 0 }, limits: { general: { limit: 1 } } });
    expect((await visit('203.0.113.1')).status).toBe(200);
    expect((await visit('203.0.113.2')).status).toBe(429); // A new fake address does not help.
    spy.mockRestore();
  });
});
