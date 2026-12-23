// Tests for the real visitor data of Google (Chrome UX Report). No internet needed:
// the answers are pretend, and one group of tests uses a small server on this computer.
const http = require('http');
const { fetchFieldInp, parseRecord, CRUX, MESSAGES, FORM_FACTORS } = require('../src/services/cruxClient');

const KEY = 'AIzaSyD-test-key-1234567890abcdef';

// A good answer of the API.
const record = (extra = {}) => ({
  record: {
    key: { formFactor: 'PHONE', url: 'https://www.example.com/page' },
    metrics: {
      interaction_to_next_paint: {
        histogram: [
          { start: 0, end: 200, density: 0.8123 },
          { start: 200, end: 500, density: 0.1432 },
          { start: 500, density: 0.0445 },
        ],
        percentiles: { p75: 109 },
      },
    },
    collectionPeriod: { firstDate: { year: 2026, month: 9, day: 12 }, lastDate: { year: 2026, month: 10, day: 9 } },
    ...extra,
  },
});

const answer = (status, body) => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) });
const notFound = () => answer(404, { error: { code: 404, message: 'chrome ux report data not found', status: 'NOT_FOUND' } });

// A pretend fetch: it answers from a list (the last answer is repeated) and writes down the calls.
function pretend(...answers) {
  const calls = [];
  const fetchFn = async (url, options) => {
    calls.push({ url, options, body: JSON.parse(options.body) });
    const next = answers[Math.min(calls.length - 1, answers.length - 1)];
    if (next instanceof Error) throw next;
    return next;
  };
  return { fetchFn, calls };
}
const ask = (fake, extra = {}) => fetchFieldInp('https://www.example.com/page', { apiKey: KEY, fetchFn: fake.fetchFn, ...extra });

describe('a page with data', () => {
  test('gives the 75th percentile, the shares and the 28 days, at the level of the page', async () => {
    const fake = pretend(answer(200, record()));
    expect(await ask(fake)).toEqual({
      available: true,
      level: 'page',
      formFactor: 'PHONE',
      p75Ms: 109,
      good: 0.8123,
      needsImprovement: 0.1432,
      poor: 0.0445,
      periodFirst: '2026-09-12',
      periodLast: '2026-10-09',
    });
    expect(fake.calls).toHaveLength(1);
  });

  test('asks for the page, for the phone, and only for the INP, with the key in the address and JSON in the body', async () => {
    const fake = pretend(answer(200, record()));
    await ask(fake);
    const call = fake.calls[0];
    expect(call.url).toBe(`${CRUX.endpoint}?key=${encodeURIComponent(KEY)}`);
    expect(call.options.method).toBe('POST');
    expect(call.options.headers['Content-Type']).toBe('application/json');
    expect(call.body).toEqual({ url: 'https://www.example.com/page', formFactor: 'PHONE', metrics: ['interaction_to_next_paint'] });
  });

  test('the desktop setting asks for DESKTOP, and anything else asks for PHONE', async () => {
    const desktop = pretend(answer(200, record()));
    expect((await ask(desktop, { formFactor: 'desktop' })).formFactor).toBe('DESKTOP');
    expect(desktop.calls[0].body.formFactor).toBe('DESKTOP');
    const other = pretend(answer(200, record()));
    await ask(other, { formFactor: 'tablet' });
    expect(other.calls[0].body.formFactor).toBe('PHONE');
    expect(FORM_FACTORS).toEqual({ mobile: 'PHONE', desktop: 'DESKTOP' });
  });

  test('the part after # is not sent', async () => {
    const fake = pretend(answer(200, record()));
    await fetchFieldInp('https://www.example.com/page?x=1#top', { apiKey: KEY, fetchFn: fake.fetchFn });
    expect(fake.calls[0].body.url).toBe('https://www.example.com/page?x=1');
  });

  test('the key is trimmed', async () => {
    const fake = pretend(answer(200, record()));
    await ask(fake, { apiKey: `  ${KEY}\n` });
    expect(fake.calls[0].url).toContain(encodeURIComponent(KEY));
    expect(fake.calls[0].url).not.toContain('%20');
  });
});

describe('a page without data', () => {
  test('falls back to the whole site (the origin), and says so', async () => {
    const fake = pretend(notFound(), answer(200, record()));
    const result = await ask(fake);
    expect(result).toMatchObject({ available: true, level: 'site', p75Ms: 109 });
    expect(fake.calls).toHaveLength(2);
    expect(fake.calls[1].body).toEqual({ origin: 'https://www.example.com', formFactor: 'PHONE', metrics: ['interaction_to_next_paint'] });
  });

  test('no data for the page and no data for the site: "no-data"', async () => {
    const fake = pretend(notFound(), notFound());
    expect(await ask(fake)).toEqual({ available: false, reason: 'no-data', message: MESSAGES['no-data'] });
    expect(fake.calls).toHaveLength(2);
  });

  test('an answer without the INP (or with a wrong number) counts as no data', async () => {
    for (const body of [{ record: { metrics: {} } }, {}, { record: { metrics: { interaction_to_next_paint: { percentiles: {} } } } }, record({ metrics: { interaction_to_next_paint: { percentiles: { p75: -5 } } } }), record({ metrics: { interaction_to_next_paint: { percentiles: { p75: 'abc' } } } })]) {
      const result = await ask(pretend(answer(200, body)));
      expect(result).toMatchObject({ available: false, reason: 'no-data' });
    }
  });

  test('a number written as text is accepted', () => {
    const body = record({ metrics: { interaction_to_next_paint: { percentiles: { p75: '212' } } } });
    expect(parseRecord(body).p75Ms).toBe(212);
  });

  test('wrong shares and wrong dates become null, and the value is kept', () => {
    const body = record({
      metrics: { interaction_to_next_paint: { percentiles: { p75: 150 }, histogram: [{ density: 5 }, { density: 'x' }, {}] } },
      collectionPeriod: { firstDate: { year: 2026, month: 13, day: 1 }, lastDate: {} },
    });
    expect(parseRecord(body)).toEqual({ p75Ms: 150, good: null, needsImprovement: null, poor: null, periodFirst: null, periodLast: null });
  });
});

describe('when something goes wrong', () => {
  test('no key: nothing is sent', async () => {
    const fake = pretend(answer(200, record()));
    for (const apiKey of ['', '   ', undefined]) {
      const saved = process.env.CRUX_API_KEY;
      delete process.env.CRUX_API_KEY;
      try {
        const result = await fetchFieldInp('https://www.example.com/', { apiKey, fetchFn: fake.fetchFn });
        expect(result).toEqual({ available: false, reason: 'no-key', message: MESSAGES['no-key'] });
      } finally {
        if (saved !== undefined) process.env.CRUX_API_KEY = saved;
      }
    }
    expect(fake.calls).toHaveLength(0);
  });

  test('the key is read from CRUX_API_KEY when it is not given', async () => {
    const saved = process.env.CRUX_API_KEY;
    process.env.CRUX_API_KEY = KEY;
    try {
      const fake = pretend(answer(200, record()));
      await fetchFieldInp('https://www.example.com/', { fetchFn: fake.fetchFn });
      expect(fake.calls[0].url).toContain(encodeURIComponent(KEY));
    } finally {
      if (saved === undefined) delete process.env.CRUX_API_KEY;
      else process.env.CRUX_API_KEY = saved;
    }
  });

  test('a refused key (401, 403, or 400 "API key not valid") gives "key-refused", and no second call', async () => {
    for (const reply of [answer(403, { error: { message: 'API not enabled' } }), answer(401, {}), answer(400, { error: { message: 'API key not valid. Please pass a valid API key.', status: 'INVALID_ARGUMENT' } })]) {
      const fake = pretend(reply);
      expect(await ask(fake)).toMatchObject({ available: false, reason: 'key-refused', message: MESSAGES['key-refused'] });
      expect(fake.calls).toHaveLength(1);
    }
  });

  test('another 400 is a problem of the request: "error"', async () => {
    expect(await ask(pretend(answer(400, { error: { message: 'Invalid url', status: 'INVALID_ARGUMENT' } })))).toMatchObject({ reason: 'error' });
  });

  test('429 gives "limit"; 500 and a broken answer give "error"', async () => {
    expect(await ask(pretend(answer(429, {})))).toMatchObject({ available: false, reason: 'limit' });
    expect(await ask(pretend(answer(500, {})))).toMatchObject({ available: false, reason: 'error' });
    expect(await ask(pretend(answer(200, 'not json at all')))).toMatchObject({ available: false, reason: 'no-data' });
    expect(await ask(pretend(answer(200, 'x'.repeat(CRUX.maxBodyChars + 1))))).toMatchObject({ available: false, reason: 'no-data' });
  });

  test('a network error and a time-out give "error" and "timeout", and nothing is thrown', async () => {
    expect(await ask(pretend(new Error('getaddrinfo ENOTFOUND')))).toMatchObject({ available: false, reason: 'error' });
    const timeout = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    expect(await ask(pretend(timeout))).toMatchObject({ available: false, reason: 'timeout' });
  });

  test('a mistake after the page call (the site call fails) is reported, not hidden', async () => {
    const fake = pretend(notFound(), answer(500, {}));
    expect(await ask(fake)).toMatchObject({ available: false, reason: 'error' });
  });

  test('an address that is not http or https, or not an address, gives "no-data" without a call', async () => {
    const fake = pretend(answer(200, record()));
    for (const address of ['ftp://example.com/', 'javascript:alert(1)', 'not an address', '']) {
      expect(await fetchFieldInp(address, { apiKey: KEY, fetchFn: fake.fetchFn })).toMatchObject({ available: false, reason: 'no-data' });
    }
    expect(fake.calls).toHaveLength(0);
  });

  test('no message contains the key, the text of Google or the text of the network', async () => {
    const results = [
      await ask(pretend(answer(403, { error: { message: `bad ${KEY}` } }))),
      await ask(pretend(new Error(`failed for ${KEY}`))),
      await ask(pretend(answer(500, `oops ${KEY}`))),
    ];
    for (const result of results) expect(JSON.stringify(result)).not.toContain(KEY);
  });
});

describe('with a real server on this computer (the real fetch of Node)', () => {
  let server;
  let endpoint;
  let seen;
  let mode;

  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let data = '';
      req.on('data', (chunk) => (data += chunk));
      req.on('end', () => {
        seen.push({ method: req.method, url: req.url, type: req.headers['content-type'], body: data });
        if (mode === 'hang') return; // never answers
        res.writeHead(mode === 'none' ? 404 : 200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify(mode === 'none' ? { error: { code: 404 } } : record()));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    endpoint = `http://127.0.0.1:${server.address().port}/v1/records:queryRecord`;
  });
  afterAll(() => new Promise((resolve) => server.close(resolve)));
  beforeEach(() => {
    seen = [];
    mode = 'ok';
  });

  test('sends a POST with JSON and the key, and reads the answer', async () => {
    const result = await fetchFieldInp('https://www.example.com/page', { apiKey: KEY, endpoint });
    expect(result).toMatchObject({ available: true, level: 'page', p75Ms: 109 });
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({ method: 'POST', type: 'application/json', url: `/v1/records:queryRecord?key=${encodeURIComponent(KEY)}` });
    expect(JSON.parse(seen[0].body)).toEqual({ url: 'https://www.example.com/page', formFactor: 'PHONE', metrics: ['interaction_to_next_paint'] });
  });

  test('a 404 for the page and for the site gives "no-data" after two calls', async () => {
    mode = 'none';
    expect(await fetchFieldInp('https://www.example.com/page', { apiKey: KEY, endpoint })).toMatchObject({ available: false, reason: 'no-data' });
    expect(seen).toHaveLength(2);
  });

  test('a server that never answers is stopped by the time limit', async () => {
    mode = 'hang';
    const started = Date.now();
    const result = await fetchFieldInp('https://www.example.com/page', { apiKey: KEY, endpoint, timeoutMs: 300 });
    expect(result).toMatchObject({ available: false, reason: 'timeout' });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(seen).toHaveLength(1);
  });

  test('a server that is not there gives "error"', async () => {
    const result = await fetchFieldInp('https://www.example.com/page', { apiKey: KEY, endpoint: 'http://127.0.0.1:1/v1/records:queryRecord' });
    expect(result).toMatchObject({ available: false, reason: 'error' });
  });
});

describe('the settings', () => {
  test('the address is the one of Google, over https, and the time limit of a call is short', () => {
    expect(CRUX.endpoint).toBe('https://chromeuxreport.googleapis.com/v1/records:queryRecord');
    expect(CRUX.metric).toBe('interaction_to_next_paint');
    expect(CRUX.timeoutMs).toBeLessThanOrEqual(10 * 1000);
  });
});
