// The client of ZAP, with a small fake ZAP on this computer (no real ZAP is needed).
const http = require('http');
const { callZap, getVersion, checkCapabilities, settingsFrom, ZAP, MESSAGES, WANTED_CALLS } = require('../src/services/zapClient');
const { formatCapabilities, START_HELP } = require('../src/browser/checkZap');

const KEY = 'test-key-0123456789abcdef';

// A fake ZAP. "answers" maps "component/view|action/name" to [status, body]. Every request is remembered.
function startFakeZap(answers = {}, { key = KEY } = {}) {
  const requests = [];
  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, url: req.url });
    res.setHeader('Content-Type', 'application/json');
    if (req.headers['x-zap-api-key'] !== key) {
      res.writeHead(400);
      return res.end(JSON.stringify({ code: 'bad_api_key', message: 'Bad API key' }));
    }
    const match = /^\/JSON\/(.+)\/$/.exec(url.pathname);
    const answer = match && answers[match[1]];
    if (!answer) {
      res.writeHead(400);
      return res.end(JSON.stringify({ code: 'no_implementor', message: 'No implementor for the call' }));
    }
    res.writeHead(answer[0]);
    return res.end(typeof answer[1] === 'string' ? answer[1] : JSON.stringify(answer[1]));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      resolve({ url: `http://127.0.0.1:${server.address().port}`, requests, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) });
    });
  });
}

const servers = [];
afterAll(() => Promise.all(servers.map((server) => server.close())));
const fakeZap = async (...args) => {
  const server = await startFakeZap(...args);
  servers.push(server);
  return server;
};

describe('settingsFrom', () => {
  const saved = { url: process.env.ZAP_URL, key: process.env.ZAP_API_KEY };
  afterEach(() => {
    if (saved.url === undefined) delete process.env.ZAP_URL; else process.env.ZAP_URL = saved.url;
    if (saved.key === undefined) delete process.env.ZAP_API_KEY; else process.env.ZAP_API_KEY = saved.key;
  });

  test('uses the options first, then the settings of the .env file, then the default address', () => {
    delete process.env.ZAP_URL;
    process.env.ZAP_API_KEY = ' envkey ';
    expect(settingsFrom({})).toEqual({ baseUrl: ZAP.baseUrl, apiKey: 'envkey' });
    process.env.ZAP_URL = 'http://localhost:9090/ignored/path';
    expect(settingsFrom({})).toEqual({ baseUrl: 'http://localhost:9090', apiKey: 'envkey' });
    expect(settingsFrom({ baseUrl: 'http://127.0.0.1:8123', apiKey: 'optionkey' })).toEqual({ baseUrl: 'http://127.0.0.1:8123', apiKey: 'optionkey' });
  });

  test.each([['http://[::1]:8090'], ['http://localhost'], ['http://127.0.0.1:8090']])('accepts the local address %s', (baseUrl) => {
    expect(settingsFrom({ baseUrl, apiKey: 'k' }).error).toBeUndefined();
  });

  test.each([
    ['http://example.com:8090'],
    ['http://10.0.0.5:8090'],
    ['http://192.168.1.5:8090'],
    ['https://127.0.0.1:8090'],
    ['ftp://127.0.0.1'],
    ['http://user:pass@127.0.0.1:8090'],
    ['http://127.0.0.1.example.com'],
    ['not an address'],
    [''],
  ])('refuses %p, so the key is never sent to another computer', (baseUrl) => {
    expect(settingsFrom({ baseUrl, apiKey: 'k' })).toEqual({ error: 'bad-url' });
  });

  test('a missing or empty key is reported', () => {
    delete process.env.ZAP_API_KEY;
    expect(settingsFrom({ baseUrl: 'http://127.0.0.1:8090' })).toEqual({ error: 'no-key' });
    expect(settingsFrom({ baseUrl: 'http://127.0.0.1:8090', apiKey: '   ' })).toEqual({ error: 'no-key' });
  });
});

describe('callZap', () => {
  test('sends the key in a header, not in the address, and gives the answer of ZAP', async () => {
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0' }] });
    const answer = await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY });
    expect(answer).toEqual({ ok: true, data: { version: '2.15.0' } });
    expect(zap.requests).toHaveLength(1);
    expect(zap.requests[0].headers['x-zap-api-key']).toBe(KEY);
    expect(zap.requests[0].url).not.toContain(KEY);
    expect(zap.requests[0].url).not.toMatch(/apikey/i);
  });

  test('sends the parameters, and leaves out the ones that are undefined or null', async () => {
    const zap = await fakeZap({ 'spider/action/scan': [200, { scan: '3' }] });
    await callZap('spider/action/scan', { url: 'https://site.test/a b', maxChildren: 5, recurse: true, none: undefined, nothing: null }, { baseUrl: zap.url, apiKey: KEY });
    expect(zap.requests[0].query).toEqual({ url: 'https://site.test/a b', maxChildren: '5', recurse: 'true' });
  });

  test.each([['core'], ['core/view'], ['core/other/x'], ['../core/view/version'], ['core/view/version/extra'], ['Core/view/version'], ['core/view/ver sion'], [''], [undefined], [42]])('refuses the call path %p without sending anything', async (path) => {
    const zap = await fakeZap({});
    expect(await callZap(path, {}, { baseUrl: zap.url, apiKey: KEY })).toMatchObject({ ok: false, reason: 'error' });
    expect(zap.requests).toHaveLength(0);
  });

  test('a wrong key gives "key-refused"', async () => {
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0' }] });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: 'wrong-key-0123456789' })).toEqual({ ok: false, reason: 'key-refused', message: MESSAGES['key-refused'] });
  });

  test.each([401, 403])('status %i gives "key-refused"', async (status) => {
    const zap = await fakeZap({ 'core/view/version': [status, {}] });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY })).toMatchObject({ ok: false, reason: 'key-refused' });
  });

  test('a call that ZAP does not know gives "api-error" with the code of ZAP', async () => {
    const zap = await fakeZap({});
    expect(await callZap('core/view/nothing', {}, { baseUrl: zap.url, apiKey: KEY })).toEqual({ ok: false, reason: 'api-error', message: MESSAGES['api-error'], code: 'no_implementor', detail: 'No implementor for the call' });
  });

  test('an error status without a code is reported with the status', async () => {
    const zap = await fakeZap({ 'core/view/version': [500, { oops: true }] });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY })).toMatchObject({ ok: false, reason: 'api-error', code: 'http_500', detail: '' });
  });

  test.each([['text that is not JSON'], ['[1,2]'], ['"text"'], ['null']])('an answer that cannot be used (%s) gives "bad-answer"', async (body) => {
    const zap = await fakeZap({ 'core/view/version': [200, body] });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY })).toMatchObject({ ok: false, reason: 'bad-answer' });
  });

  test('an answer that is too big is not read', async () => {
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0', padding: 'x'.repeat(500) }] });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY, maxBodyChars: 100 })).toMatchObject({ ok: false, reason: 'bad-answer' });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY, maxBodyChars: 1000 })).toMatchObject({ ok: true });
  });

  test('an error status with a body that cannot be read gives "error"', async () => {
    const zap = await fakeZap({ 'core/view/version': [502, 'Bad gateway'] });
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY })).toMatchObject({ ok: false, reason: 'error' });
  });

  test('a ZAP that is not running gives "not-running"', async () => {
    const zap = await startFakeZap({});
    await zap.close();
    expect(await callZap('core/view/version', {}, { baseUrl: zap.url, apiKey: KEY })).toEqual({ ok: false, reason: 'not-running', message: MESSAGES['not-running'] });
  });

  test('a ZAP that never answers gives "timeout"', async () => {
    const server = http.createServer(() => {});
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const started = Date.now();
      const answer = await callZap('core/view/version', {}, { baseUrl: `http://127.0.0.1:${server.address().port}`, apiKey: KEY, timeoutMs: 200 });
      expect(answer).toEqual({ ok: false, reason: 'timeout', message: MESSAGES.timeout });
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test('a bad address or a missing key stops before any request', async () => {
    const fetchFn = jest.fn();
    expect(await callZap('core/view/version', {}, { baseUrl: 'http://example.com', apiKey: KEY, fetchFn })).toMatchObject({ ok: false, reason: 'bad-url' });
    expect(await callZap('core/view/version', {}, { baseUrl: 'http://127.0.0.1:8090', apiKey: '', fetchFn })).toMatchObject({ ok: false, reason: 'no-key' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  test('never throws, even when fetch itself fails in an unexpected way', async () => {
    const answer = await callZap('core/view/version', {}, { baseUrl: 'http://127.0.0.1:8090', apiKey: KEY, fetchFn: async () => { throw new Error('boom'); } });
    expect(answer).toEqual({ ok: false, reason: 'error', message: MESSAGES.error });
  });

  test('the message never contains the key', async () => {
    const zap = await fakeZap({});
    const answer = await callZap('core/view/nothing', {}, { baseUrl: zap.url, apiKey: KEY });
    expect(JSON.stringify(answer)).not.toContain(KEY);
  });
});

describe('getVersion', () => {
  test('gives the version', async () => {
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0' }] });
    expect(await getVersion({ baseUrl: zap.url, apiKey: KEY })).toEqual({ available: true, version: '2.15.0' });
  });

  test.each([[{ version: '' }], [{ version: 5 }], [{}]])('an answer without a usable version (%j) is "bad-answer"', async (body) => {
    const zap = await fakeZap({ 'core/view/version': [200, body] });
    expect(await getVersion({ baseUrl: zap.url, apiKey: KEY })).toMatchObject({ available: false, reason: 'bad-answer' });
  });

  test('gives the reason when ZAP is not available', async () => {
    expect(await getVersion({ baseUrl: 'http://127.0.0.1:8090', apiKey: '' })).toEqual({ available: false, reason: 'no-key', message: MESSAGES['no-key'] });
  });
});

describe('checkCapabilities', () => {
  test('marks the calls that ZAP knows as present, and the ones it does not know as missing', async () => {
    const answers = { 'core/view/version': [200, { version: '2.15.0' }], 'core/view/alerts': [200, { alerts: [] }] };
    // A call that needs a parameter is answered with another error, which still means that ZAP knows it.
    answers['spider/view/status'] = [400, { code: 'missing_parameter', message: 'scanId' }];
    answers['network/view/getHttpProxy'] = [200, { httpProxy: {} }];
    const zap = await fakeZap(answers);
    const result = await checkCapabilities({ baseUrl: zap.url, apiKey: KEY });
    expect(result.available).toBe(true);
    expect(result.version).toBe('2.15.0');
    expect(result.calls.map((call) => call.id)).toEqual(WANTED_CALLS.map((call) => call.id));
    const byId = Object.fromEntries(result.calls.map((call) => [call.id, call.present]));
    expect(byId).toMatchObject({ version: true, alerts: true, spider: true, proxyNew: true, proxyOld: false, active: false, contexts: false });
  });

  test('"url_not_found" also means that the call is not there', async () => {
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0' }], 'core/view/alerts': [400, { code: 'url_not_found' }] });
    const result = await checkCapabilities({ baseUrl: zap.url, apiKey: KEY });
    expect(result.calls.find((call) => call.id === 'alerts').present).toBe(false);
  });

  test('only looks: every call is a view, and nothing is changed in ZAP', async () => {
    expect(WANTED_CALLS.every((call) => /^[a-z]+\/view\//.test(call.path))).toBe(true);
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0' }] });
    await checkCapabilities({ baseUrl: zap.url, apiKey: KEY });
    expect(zap.requests.every((request) => request.path.includes('/view/'))).toBe(true);
  });

  test('gives the reason when ZAP is not available, and asks nothing more', async () => {
    const zap = await startFakeZap({});
    await zap.close();
    const result = await checkCapabilities({ baseUrl: zap.url, apiKey: KEY });
    expect(result).toEqual({ available: false, reason: 'not-running', message: MESSAGES['not-running'] });
    expect(zap.requests).toHaveLength(0);
  });
});

describe('the check tool', () => {
  test('prints the version and every call', async () => {
    const zap = await fakeZap({ 'core/view/version': [200, { version: '2.15.0' }] });
    const text = formatCapabilities(await checkCapabilities({ baseUrl: zap.url, apiKey: KEY }));
    expect(text).toContain('ZAP answers. Version: 2.15.0');
    expect(text).toContain('present  core/view/version');
    expect(text).toContain('MISSING  ascan/view/status');
    expect(text).toContain('call(s) are missing');
  });

  test('says when everything is present', () => {
    const calls = WANTED_CALLS.map((call) => ({ ...call, present: true }));
    expect(formatCapabilities({ available: true, version: '2.15.0', calls })).toContain('All the calls that we want are present.');
  });

  test('prints why ZAP is not available, and how to start it', () => {
    expect(formatCapabilities({ available: false, reason: 'not-running', message: MESSAGES['not-running'] })).toBe(`ZAP is not available: ${MESSAGES['not-running']}`);
    expect(START_HELP).toContain('-daemon -port 8090 -config api.key=YOUR_KEY');
  });
});