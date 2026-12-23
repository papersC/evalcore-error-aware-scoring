// The check tool for the ZAP scan, and the scanner talking to a fake ZAP over real HTTP (the real zapClient is used).
const http = require('http');
const { parseArgs, formatOutcome } = require('../src/browser/checkZapScan');
const { createZapScanner } = require('../src/services/zapScanner');
const { analyzeZap } = require('../src/modules/zapMeasures');

describe('parseArgs', () => {
  test('takes an address', () => expect(parseArgs(['https://a.test'])).toMatchObject({ input: 'https://a.test', active: false, permission: false, allowLocal: false }));
  test('the active scan needs the permission option', () => {
    expect(parseArgs(['https://a.test', '--active']).error).toMatch(/permission/);
    expect(parseArgs(['https://a.test', '--active', '--i-have-permission'])).toMatchObject({ active: true, permission: true });
    expect(parseArgs(['https://a.test', '--i-have-permission']).error).toMatch(/only used together/);
  });
  test.each([[[], /missing/], [['a', 'b'], /one address/], [['a', '--nope'], /Unknown option/], [['a', '--json'], /file name/], [['a', '--json', '--active'], /file name/]])('%j is refused', (args, pattern) => {
    expect(parseArgs(args).error).toMatch(pattern);
  });
  test('reads --json and --allow-local', () => expect(parseArgs(['a', '--json', 'x.json', '--allow-local'])).toMatchObject({ jsonFile: 'x.json', allowLocal: true }));
});

// A small server that answers like ZAP: JSON, the key in a header, errors with a code.
function startFakeZap() {
  const seen = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://x');
    const path = url.pathname.replace(/^\/JSON\//, '').replace(/\/$/, '');
    seen.push({ path, key: req.headers['x-zap-api-key'], query: Object.fromEntries(url.searchParams) });
    const send = (body, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
    if (req.headers['x-zap-api-key'] !== 'secret') return send({ code: 'bad_api_key', message: 'Bad API key' }, 403);
    const table = {
      'core/view/version': { version: '2.15.0' },
      'spider/action/scan': { scan: '1' }, 'spider/view/status': { status: '100' }, 'pscan/view/recordsToScan': { recordsToScan: '0' },
      'context/action/newContext': { contextId: '1' }, 'core/view/urls': { urls: ['https://a.test/', 'https://a.test/p?x=1'] },
      'core/view/alerts': { alerts: [{ pluginId: '10020', alert: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', url: 'https://a.test/', cweid: '1021' }] },
    };
    return send(table[path] || { Result: 'OK' });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, seen, port: server.address().port })));
}

describe('the scanner with a fake ZAP over HTTP', () => {
  let zap;
  beforeAll(async () => { zap = await startFakeZap(); });
  afterAll(() => new Promise((resolve) => zap.server.close(resolve)));

  const proxyFake = () => {
    let requests = 0;
    return { requestsUp: () => { requests += 1; }, createProxy: () => ({ start: async () => ({ host: '127.0.0.1', port: 4000 }), stats: () => ({ requests, bytes: 0, blocked: [], limitHit: null }), stop: async () => {} }) };
  };

  test('runs a passive scan end to end and sends the key only in the header', async () => {
    // the proxy counts a request whenever ZAP is asked to open the test address
    const proxy = proxyFake();
    const scanner = createZapScanner({ client: { baseUrl: `http://127.0.0.1:${zap.port}`, apiKey: 'secret' }, assertHost: async () => {}, sleep: async () => {}, createProxy: proxy.createProxy, limits: { pollMs: 0 } });
    const original = zap.server.listeners('request')[0];
    zap.server.removeAllListeners('request');
    zap.server.on('request', (req, res) => { if (req.url.includes('accessUrl')) proxy.requestsUp(); original(req, res); });
    const result = await scanner.scan(new URL('https://a.test/'));
    zap.server.removeAllListeners('request');
    zap.server.on('request', original);
    expect(result).toMatchObject({ ok: true, zapVersion: '2.15.0', mode: 'passive', spider: { urls: 2, urlsWithParameters: 1 } });
    expect(analyzeZap(result).measuredValue).toBeNull();
    expect(zap.seen.every((entry) => entry.key === 'secret')).toBe(true);
    expect(JSON.stringify(zap.seen.map((entry) => entry.query))).not.toContain('secret');
  });

  test('a wrong key gives a clear reason and starts nothing', async () => {
    const proxy = proxyFake();
    const scanner = createZapScanner({ client: { baseUrl: `http://127.0.0.1:${zap.port}`, apiKey: 'wrong' }, assertHost: async () => {}, sleep: async () => {}, createProxy: proxy.createProxy });
    const result = await scanner.scan(new URL('https://a.test/'));
    expect(result.ok).toBe(false);
    expect(result.message).toBeTruthy();
  });
});

describe('formatOutcome', () => {
  test('prints the main facts as plain lines', () => {
    const outcome = { ok: true, zapVersion: '2.15.0', mode: 'active', spider: { status: 'complete', passiveComplete: true, urls: 4, urlsWithParameters: 2 }, active: { ran: true, complete: true, skipped: null }, alerts: [{ pluginId: '40018', name: 'SQL Injection', risk: 'High', confidence: 'High', cweId: 89, url: 'https://a.test/x?id=1', param: 'id' }], safety: { proxyApi: 'network', proxyRequests: 3, blocked: [], limitHit: null, applied: [], notApplied: ['setOptionMaxDepth'] } };
    const text = formatOutcome(outcome, analyzeZap(outcome));
    expect(text).toContain('ZAP 2.15.0, mode: active');
    expect(text).toContain('A18 value: 1 XSS or SQL injection problems (XSS 0, SQL 1)');
    expect(text).toContain('[High] SQL Injection x1 (SQL)');
    expect(text).toContain('Settings that ZAP did not accept: setOptionMaxDepth');
  });
  test('says when there is no value', () => {
    const outcome = { ok: true, zapVersion: '2.15.0', mode: 'passive', spider: { status: 'timeout', passiveComplete: false, urls: 0, urlsWithParameters: 0 }, active: { ran: false, complete: false, skipped: null }, alerts: [], safety: { proxyApi: 'core', proxyRequests: 1, blocked: [], limitHit: null, applied: [], notApplied: [] } };
    const text = formatOutcome(outcome, analyzeZap(outcome));
    expect(text).toContain('A18 value: none (only partly measured)');
    expect(text).toContain('stopped by the time limit');
    expect(text).toContain('Passive scan finished: NO');
  });
});