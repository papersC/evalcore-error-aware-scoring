// Tests for the PageSpeed Insights client and the comparison (no network: the answers of Google are pretended).
const { fetchPsi, parseResult, PSI, MESSAGES } = require('../src/services/psiClient');
const { compare, formatComparison, ourValues } = require('../src/services/psiComparison');
const { parseArgs } = require('../src/browser/checkCompare');

const KEY = 'AIzaSyFAKEKEYFORTESTING1234567890abcd';
const body = (extra = {}) => ({
  lighthouseResult: {
    lighthouseVersion: '13.0.1',
    fetchTime: '2026-10-18T10:00:00.000Z',
    audits: {
      'largest-contentful-paint': { numericValue: 3456.7 },
      'cumulative-layout-shift': { numericValue: 0.043219 },
      'total-byte-weight': { numericValue: 3549123.4 },
    },
  },
  loadingExperience: { metrics: { INTERACTION_TO_NEXT_PAINT: { percentile: 108.6 } }, origin_fallback: false },
  ...extra,
});
const answer = (status, content) => async () => ({ status, ok: status >= 200 && status < 300, text: async () => (typeof content === 'string' ? content : JSON.stringify(content)) });

describe('parseResult', () => {
  test('takes the values of the audits and the INP of real visitors', () => {
    expect(parseResult(body())).toEqual({
      lighthouseVersion: '13.0.1', fetchTime: '2026-10-18T10:00:00.000Z', lcpSeconds: 3.457, cls: 0.0432, totalBytes: 3549123, totalMegabytes: 3.549, fieldInpMs: 109, fieldLevel: 'page',
    });
  });

  test('the level is "site" when Google used the whole site', () => {
    expect(parseResult(body({ loadingExperience: { metrics: { INTERACTION_TO_NEXT_PAINT: { percentile: 200 } }, origin_fallback: true } })).fieldLevel).toBe('site');
  });

  test('a missing or broken value is null', () => {
    const result = parseResult({ lighthouseResult: { audits: { 'largest-contentful-paint': { numericValue: -1 }, 'cumulative-layout-shift': { numericValue: 'x' } } } });
    expect(result).toMatchObject({ lcpSeconds: null, cls: null, totalBytes: null, totalMegabytes: null, fieldInpMs: null, fieldLevel: null, lighthouseVersion: '', fetchTime: '' });
  });

  test('no Lighthouse result, or a Lighthouse error, gives nothing', () => {
    for (const bad of [null, undefined, {}, { lighthouseResult: null }, { lighthouseResult: {} }, { lighthouseResult: { audits: {}, runtimeError: { code: 'NO_FCP' } } }]) expect(parseResult(bad)).toBeNull();
    expect(parseResult({ lighthouseResult: { audits: {}, runtimeError: { code: 'NO_ERROR' } } })).not.toBeNull();
  });

  test('long texts are cut', () => {
    const result = parseResult(body({ lighthouseResult: { lighthouseVersion: 'x'.repeat(100), fetchTime: 'y'.repeat(100), audits: {} } }));
    expect(result.lighthouseVersion).toHaveLength(20);
    expect(result.fetchTime).toHaveLength(40);
  });
});

describe('fetchPsi', () => {
  test('asks for the page on a phone with the key, and gives the values', async () => {
    const calls = [];
    const fetchFn = async (url, options) => {
      calls.push({ url, options });
      return answer(200, body())();
    };
    const result = await fetchPsi('https://www.bbc.com/news#top', { apiKey: KEY, fetchFn });
    expect(result).toMatchObject({ available: true, formFactor: 'mobile', lcpSeconds: 3.457, totalMegabytes: 3.549, fieldInpMs: 109 });
    expect(calls).toHaveLength(1);
    const url = new URL(calls[0].url);
    expect(url.origin + url.pathname).toBe(PSI.endpoint);
    expect(url.searchParams.get('url')).toBe('https://www.bbc.com/news');
    expect(url.searchParams.get('strategy')).toBe('mobile');
    expect(url.searchParams.get('category')).toBe('performance');
    expect(url.searchParams.get('key')).toBe(KEY);
    expect(calls[0].options.method).toBe('GET');
    expect(calls[0].options.signal).toBeInstanceOf(AbortSignal);
  });

  test('desktop, and no key when there is none', async () => {
    let seen;
    const fetchFn = async (url) => {
      seen = new URL(url);
      return answer(200, body())();
    };
    const result = await fetchPsi('https://example.com', { apiKey: '', fetchFn, formFactor: 'desktop' });
    expect(result.formFactor).toBe('desktop');
    expect(seen.searchParams.get('strategy')).toBe('desktop');
    expect(seen.searchParams.has('key')).toBe(false);
  });

  test('the key is read from CRUX_API_KEY when it is not given', async () => {
    const before = process.env.CRUX_API_KEY;
    process.env.CRUX_API_KEY = ` ${KEY} `;
    let seen;
    await fetchPsi('https://example.com', { fetchFn: async (url) => { seen = new URL(url); return answer(200, body())(); } });
    process.env.CRUX_API_KEY = before === undefined ? '' : before;
    if (before === undefined) delete process.env.CRUX_API_KEY;
    expect(seen.searchParams.get('key')).toBe(KEY);
  });

  test('every problem becomes a safe reason and a fixed text, and the key is never in a message', async () => {
    const cases = [
      [429, {}, 'limit'], [401, {}, 'key-refused'], [403, { error: { message: 'API not enabled' } }, 'key-refused'],
      [400, { error: { message: 'API key not valid. Please pass a valid API key.' } }, 'key-refused'],
      [400, { error: { message: 'PageSpeed Insights API has not been used in project 123 before or it is disabled' } }, 'key-refused'],
      [400, { error: { message: 'Invalid value for url' } }, 'page-failed'],
      [500, { error: { message: `Lighthouse returned error: FAILED_DOCUMENT_REQUEST ${KEY}` } }, 'page-failed'],
      [502, {}, 'error'], [503, 'not json', 'error'], [404, {}, 'error'],
    ];
    for (const [status, content, reason] of cases) {
      const result = await fetchPsi('https://example.com', { apiKey: KEY, fetchFn: answer(status, content) });
      expect(result).toEqual({ available: false, reason, message: MESSAGES[reason] });
      expect(JSON.stringify(result)).not.toContain(KEY);
    }
  });

  test('an answer without a Lighthouse result, broken JSON, or a huge answer is "page-failed"', async () => {
    for (const content of [{}, '<html>', 'x'.repeat(PSI.maxBodyChars + 1)]) {
      expect(await fetchPsi('https://example.com', { fetchFn: answer(200, content) })).toMatchObject({ available: false, reason: 'page-failed' });
    }
  });

  test('a network error is "error", a timeout is "timeout", and nothing is thrown', async () => {
    expect(await fetchPsi('https://example.com', { fetchFn: async () => { throw new Error(`socket hang up ${KEY}`); } })).toEqual({ available: false, reason: 'error', message: MESSAGES.error });
    const timeout = Object.assign(new Error('x'), { name: 'TimeoutError' });
    expect(await fetchPsi('https://example.com', { fetchFn: async () => { throw timeout; } })).toMatchObject({ reason: 'timeout' });
    const abort = Object.assign(new Error('x'), { name: 'AbortError' });
    expect(await fetchPsi('https://example.com', { fetchFn: async () => { throw abort; } })).toMatchObject({ reason: 'timeout' });
    expect(await fetchPsi('https://example.com', { fetchFn: async () => ({ status: 200, ok: true, text: async () => { throw new Error('reset'); } }) })).toMatchObject({ reason: 'error' });
  });

  test('an address that is not http(s) is refused without a call', async () => {
    let called = false;
    const fetchFn = async () => { called = true; return answer(200, body())(); };
    for (const bad of ['ftp://example.com', 'javascript:alert(1)', 'not a url', '']) expect(await fetchPsi(bad, { fetchFn })).toMatchObject({ available: false, reason: 'page-failed' });
    expect(called).toBe(false);
  });

  test('really stops a call that does not answer (short time limit)', async () => {
    const fetchFn = (url, options) => new Promise((resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason)));
    const started = Date.now();
    const result = await fetchPsi('https://example.com', { fetchFn, timeoutMs: 100 });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result).toMatchObject({ available: false, reason: 'timeout' });
  });
});

describe('the comparison', () => {
  const results = [
    { criterionCode: 'A11', measuredValue: 3.9, details: { measured: true } },
    { criterionCode: 'A12', measuredValue: 0.05, details: { measured: true } },
    { criterionCode: 'A13', measuredValue: 109, details: { measured: true, measurement: { source: 'field', valueMs: 109 } } },
    { criterionCode: 'A14', measuredValue: 5, details: { measured: true } },
    { criterionCode: 'A15', measuredValue: 3.5, details: { measured: true } },
  ];
  const psi = { available: true, lcpSeconds: 3.457, cls: 0.0432, totalMegabytes: 3.549, fieldInpMs: 109, lighthouseVersion: '13.0.1', fetchTime: '2026-10-18T10:00:00.000Z', fieldLevel: 'page' };

  test('our values that PageSpeed Insights also has', () => {
    expect(ourValues(results)).toEqual({ lcpSeconds: 3.9, cls: 0.05, totalMegabytes: 3.5, fieldInpMs: 109 });
  });

  test('the INP is only compared when ours is from real visitors', () => {
    const lab = results.map((r) => (r.criterionCode === 'A13' ? { ...r, measuredValue: 300, details: { measured: true, measurement: { source: 'lab', valueMs: 300 } } } : r));
    expect(ourValues(lab).fieldInpMs).toBeNull();
    expect(ourValues(results.filter((r) => r.criterionCode !== 'A13')).fieldInpMs).toBeNull();
  });

  test('ours, theirs, the difference and the difference in percent of theirs', () => {
    const rows = compare(results, psi);
    expect(rows.map((r) => r.key)).toEqual(['lcpSeconds', 'cls', 'totalMegabytes', 'fieldInpMs']);
    expect(rows[0]).toMatchObject({ ours: 3.9, psi: 3.457, difference: 0.443, differencePercent: 12.8 });
    expect(rows[1]).toMatchObject({ ours: 0.05, psi: 0.0432, difference: 0.0068, differencePercent: 15.7 });
    expect(rows[2]).toMatchObject({ difference: -0.049, differencePercent: -1.4 });
    expect(rows[3]).toMatchObject({ ours: 109, psi: 109, difference: 0, differencePercent: 0 });
  });

  test('a value that one side does not have gives no difference', () => {
    const rows = compare(results.slice(1), { ...psi, cls: null });
    expect(rows[0]).toMatchObject({ ours: null, psi: 3.457, difference: null, differencePercent: null });
    expect(rows[1]).toMatchObject({ ours: 0.05, psi: null, difference: null, differencePercent: null });
  });

  test('without PageSpeed Insights, only our values are there', () => {
    const rows = compare(results, { available: false, reason: 'limit', message: MESSAGES.limit });
    expect(rows.every((r) => r.psi === null && r.difference === null)).toBe(true);
    expect(rows[0].ours).toBe(3.9);
    expect(compare(null, null).every((r) => r.ours === null && r.psi === null)).toBe(true);
  });

  test('a value of 0 on their side has no percent', () => {
    expect(compare(results, { ...psi, cls: 0 })[1]).toMatchObject({ psi: 0, difference: 0.05, differencePercent: null });
  });

  test('the text shows the table, the version and a reminder, or the reason', () => {
    const text = formatComparison(compare(results, psi), psi);
    expect(text).toMatch(/A11 Largest Contentful Paint +3\.9 s +3\.457 s +\+0\.443 s +\+12\.8%/);
    expect(text).toMatch(/A15 Page size +3\.5 MB +3\.549 MB +-0\.049 MB +-1\.4%/);
    expect(text).toMatch(/A13 INP of real visitors +109 ms +109 ms +0 ms +0%/);
    expect(text).toContain('PageSpeed Insights: Lighthouse 13.0.1, tested 2026-10-18T10:00:00.000Z');
    expect(text).toContain('small differences are normal');
    const site = formatComparison(compare(results, { ...psi, fieldLevel: 'site' }), { ...psi, fieldLevel: 'site' });
    expect(site).toContain('real visitors: whole site');
    const none = formatComparison(compare(results, { available: false, reason: 'limit', message: MESSAGES.limit }), { available: false, message: MESSAGES.limit });
    expect(none).toContain(`PageSpeed Insights: not available (${MESSAGES.limit})`);
    expect(none).toMatch(/A11 Largest Contentful Paint +3\.9 s +- +- +-/);
    expect(formatComparison(compare([], null), null)).toContain('not available (no answer)');
  });
});

describe('the command line of the comparison', () => {
  test('reads the address and the options', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', formFactor: 'mobile', jsonFile: null });
    expect(parseArgs(['https://example.com', '--desktop', '--json', 'c.json'])).toEqual({ input: 'https://example.com', formFactor: 'desktop', jsonFile: 'c.json' });
    expect(parseArgs(['--desktop', '--mobile', 'a']).formFactor).toBe('mobile');
  });

  test('refuses what it does not understand', () => {
    expect(parseArgs([]).error).toBe('The address is missing.');
    expect(parseArgs(['a', 'b']).error).toBe('Only one address can be checked at a time.');
    expect(parseArgs(['a', '--runs']).error).toBe('Unknown option: --runs');
    expect(parseArgs(['a', '--json']).error).toBe('The option --json needs a file name.');
  });
});
