// The judgement of the security headers (A17) with made-up headers.
const { analyzeHeaders, parsePolicy, weaknesses, CHECKS, EXTRA_CHECKS, TITLES, SETTINGS } = require('../src/modules/headerMeasures');

const HTTPS = new URL('https://site.test/');
const HTTP = new URL('http://site.test/');
const GOOD = {
  'content-security-policy': ["default-src 'self'; frame-ancestors 'none'"],
  'x-frame-options': ['DENY'],
  'strict-transport-security': ['max-age=31536000; includeSubDomains; preload'],
  'x-content-type-options': ['nosniff'],
  'referrer-policy': ['strict-origin-when-cross-origin'],
  'permissions-policy': ['camera=()'],
};
const run = (headers = GOOD, finalUrl = HTTPS, status = 200) => analyzeHeaders({ finalUrl, probe: { kind: 'ok', status, headers } });
const without = (...names) => Object.fromEntries(Object.entries(GOOD).filter(([name]) => !names.includes(name)));
const check = (result, name) => result.measurement.checks[name] || result.measurement.extras[name];

describe('a website with everything right', () => {
  test('passes the four counted checks and the two extra ones', () => {
    const result = run();
    expect(result.measuredValue).toBe(4);
    expect(result.measurement).toMatchObject({ unit: 'checks', metric: 'security-headers', applicable: true, passed: 4, total: 4 });
    for (const name of [...CHECKS, ...EXTRA_CHECKS]) expect(check(result, name)).toMatchObject({ passed: true, inconclusive: false, title: TITLES[name] });
    expect(Object.keys(result.measurement.checks)).toEqual(['csp', 'frame', 'hsts', 'nosniff']);
    expect(Object.keys(result.measurement.extras)).toEqual(['referrer', 'permissions']);
    expect(result.headers['x-frame-options']).toEqual(['DENY']);
    expect(result.status).toBe(200);
  });

  test('a website with no headers at all has the value 0', () => {
    const result = run({});
    expect(result.measuredValue).toBe(0);
    expect(result.measurement).toMatchObject({ passed: 0, total: 4 });
    expect(result.headers).toEqual({});
    for (const name of [...CHECKS, ...EXTRA_CHECKS]) expect(check(result, name)).toMatchObject({ passed: false, code: expect.any(String) });
  });
});

describe('csp', () => {
  test('a missing policy fails', () => {
    expect(check(run(without('content-security-policy')), 'csp')).toMatchObject({ passed: false, code: 'missing' });
  });

  test('a report-only policy does not count, and says so', () => {
    const result = run({ ...without('content-security-policy'), 'content-security-policy-report-only': ["default-src 'self'"] });
    expect(check(result, 'csp')).toMatchObject({ passed: false, code: 'report-only' });
    expect(check(result, 'csp').reason).toContain('report-only');
  });

  test.each([
    ['upgrade-insecure-requests'],
    ["frame-ancestors 'none'"],
    ['img-src *; style-src *'],
  ])('a policy without default-src or script-src (%s) does not limit scripts', (policy) => {
    expect(check(run({ ...GOOD, 'content-security-policy': [policy] }), 'csp')).toMatchObject({ passed: false, code: 'no-script-limit' });
  });

  test.each([["script-src 'self'"], ["default-src 'none'"], ["DEFAULT-SRC 'self'"], ["img-src *; script-src 'self' https://cdn.test"]])('"%s" passes', (policy) => {
    const result = check(run({ ...GOOD, 'content-security-policy': [policy] }), 'csp');
    expect(result.passed).toBe(true);
    expect(result.warnings).toBeUndefined();
  });

  test('two policies pass when one of them limits scripts', () => {
    expect(check(run({ ...GOOD, 'content-security-policy': ['img-src *', "script-src 'self'"] }), 'csp').passed).toBe(true);
  });

  test.each([
    ["script-src 'self' 'unsafe-inline'", "inline scripts"],
    ["default-src 'unsafe-inline'", "inline scripts"],
    ["script-src 'self' 'unsafe-eval'", "'unsafe-eval'"],
    ['script-src *', 'any website'],
    ['script-src https:', 'any website'],
    ['script-src data:', 'any website'],
  ])('%s passes with a warning (%s)', (policy, word) => {
    const result = check(run({ ...GOOD, 'content-security-policy': [policy] }), 'csp');
    expect(result.passed).toBe(true);
    expect(result.warnings.join(' ')).toContain(word);
    expect(run({ ...GOOD, 'content-security-policy': [policy] }).measuredValue).toBe(4);
  });

  test.each([["script-src 'unsafe-inline' 'nonce-abc'"], ["script-src 'unsafe-inline' 'sha256-xyz'"], ["script-src 'unsafe-inline' 'strict-dynamic'"]])('%s: "unsafe-inline" is ignored by browsers when a nonce, hash or strict-dynamic is there', (policy) => {
    expect(check(run({ ...GOOD, 'content-security-policy': [policy] }), 'csp').warnings).toBeUndefined();
  });

  test('script-src decides, not default-src', () => {
    expect(weaknesses(parsePolicy("default-src 'unsafe-inline'; script-src 'self'"))).toEqual([]);
  });
});

describe('parsePolicy', () => {
  test('reads directives, in any letter case, and the first one wins', () => {
    expect(parsePolicy("Default-Src 'self' a.test; script-src b.test; script-src c.test;;")).toEqual({ 'default-src': ["'self'", 'a.test'], 'script-src': ['b.test'] });
    expect(parsePolicy('')).toEqual({});
  });
});

describe('frame', () => {
  test.each([['DENY'], ['deny'], ['SAMEORIGIN'], [' sameorigin ']])('X-Frame-Options "%s" passes', (value) => {
    expect(check(run({ ...without('content-security-policy', 'x-frame-options'), 'x-frame-options': [value] }), 'frame')).toMatchObject({ passed: true, via: 'x-frame-options' });
  });

  test('frame-ancestors passes without X-Frame-Options', () => {
    const result = run({ ...without('x-frame-options'), 'content-security-policy': ["default-src 'self'; frame-ancestors 'self' https://a.test"] });
    expect(check(result, 'frame')).toMatchObject({ passed: true, via: 'frame-ancestors' });
  });

  test.each([["frame-ancestors *"], ['frame-ancestors'], ["frame-ancestors a.test *"]])('"%s" does not protect', (rule) => {
    expect(check(run({ ...without('x-frame-options'), 'content-security-policy': [`default-src 'self'; ${rule}`] }), 'frame')).toMatchObject({ passed: false, code: 'missing' });
  });

  test('ALLOW-FROM is obsolete and is not accepted', () => {
    const result = check(run({ ...without('content-security-policy', 'x-frame-options'), 'x-frame-options': ['ALLOW-FROM https://a.test'] }), 'frame');
    expect(result).toMatchObject({ passed: false, code: 'invalid-x-frame-options' });
    expect(result.reason).toContain('allow-from');
  });

  test('two X-Frame-Options headers are invalid for a browser', () => {
    expect(check(run({ ...without('content-security-policy', 'x-frame-options'), 'x-frame-options': ['DENY', 'SAMEORIGIN'] }), 'frame')).toMatchObject({ passed: false, code: 'invalid-x-frame-options' });
  });

  test('a missing header and a missing rule fail', () => {
    expect(check(run(without('x-frame-options', 'content-security-policy')), 'frame')).toMatchObject({ passed: false, code: 'missing' });
  });

  test('a wrong X-Frame-Options value is still saved with text that is cut', () => {
    const result = check(run({ ...without('content-security-policy', 'x-frame-options'), 'x-frame-options': ['x'.repeat(500)] }), 'frame');
    expect(result.reason.length).toBeLessThan(250);
  });
});

describe('hsts', () => {
  test('passes with a long max-age, and keeps the facts', () => {
    expect(check(run(), 'hsts')).toMatchObject({ passed: true, maxAgeSeconds: 31536000, includeSubDomains: true, preload: true });
  });

  test('the limit is 6 months: one second less fails, the limit itself passes', () => {
    expect(SETTINGS.minHstsSeconds).toBe(15768000);
    expect(check(run({ ...GOOD, 'strict-transport-security': [`max-age=${SETTINGS.minHstsSeconds}`] }), 'hsts').passed).toBe(true);
    const short = check(run({ ...GOOD, 'strict-transport-security': [`max-age=${SETTINGS.minHstsSeconds - 1}`] }), 'hsts');
    expect(short).toMatchObject({ passed: false, code: 'too-short', maxAgeSeconds: SETTINGS.minHstsSeconds - 1 });
    expect(short.reason).toContain('182 days');
    expect(short.reason).toContain('6 months');
  });

  test.each([['max-age=0'], ['max-age=86400'], ['max-age=1']])('%s is too short', (value) => {
    expect(check(run({ ...GOOD, 'strict-transport-security': [value] }), 'hsts')).toMatchObject({ passed: false, code: 'too-short' });
  });

  test('says "1 day" in the singular', () => {
    expect(check(run({ ...GOOD, 'strict-transport-security': ['max-age=86400'] }), 'hsts').reason).toContain('1 day ');
  });

  test.each([['max-age=31536000'], ['MAX-AGE=31536000'], ['includeSubDomains; max-age=31536000'], ['max-age="31536000"'], [' max-age = 31536000 ']])('reads "%s"', (value) => {
    expect(check(run({ ...GOOD, 'strict-transport-security': [value] }), 'hsts')).toMatchObject({ passed: true, maxAgeSeconds: 31536000 });
  });

  test.each([['includeSubDomains'], ['max-age=abc'], ['max-age='], ['']])('"%s" has no readable max-age', (value) => {
    expect(check(run({ ...GOOD, 'strict-transport-security': [value] }), 'hsts')).toMatchObject({ passed: false, code: 'no-max-age' });
  });

  test('a missing header fails', () => {
    expect(check(run(without('strict-transport-security')), 'hsts')).toMatchObject({ passed: false, code: 'missing' });
  });

  test('a page on plain HTTP fails, even with the header, because browsers ignore it there', () => {
    expect(check(run(GOOD, HTTP), 'hsts')).toMatchObject({ passed: false, code: 'no-https' });
  });

  test('"preload" and "includeSubDomains" are only facts', () => {
    const result = check(run({ ...GOOD, 'strict-transport-security': ['max-age=31536000'] }), 'hsts');
    expect(result).toMatchObject({ passed: true, includeSubDomains: false, preload: false });
  });
});

describe('nosniff', () => {
  test.each([['nosniff'], ['NoSniff'], ['nosniff, nosniff']])('"%s" passes', (value) => {
    expect(check(run({ ...GOOD, 'x-content-type-options': [value] }), 'nosniff').passed).toBe(true);
  });
  test.each([['sniff'], ['no'], ['']])('"%s" fails', (value) => {
    expect(check(run({ ...GOOD, 'x-content-type-options': [value] }), 'nosniff')).toMatchObject({ passed: false, code: 'wrong-value' });
  });
  test('a missing header fails', () => {
    expect(check(run(without('x-content-type-options')), 'nosniff')).toMatchObject({ passed: false, code: 'missing' });
  });
});

describe('the extra checks do not change the value', () => {
  test('without a referrer policy and a permissions policy the value stays 4', () => {
    const result = run(without('referrer-policy', 'permissions-policy'));
    expect(result.measuredValue).toBe(4);
    expect(result.measurement.extras.referrer).toMatchObject({ passed: false, code: 'missing' });
    expect(result.measurement.extras.permissions).toMatchObject({ passed: false, code: 'missing' });
  });

  test.each([['unsafe-url'], ['no-referrer-when-downgrade'], ['strict-origin, unsafe-url'], ['']])('the referrer policy "%s" is weak', (value) => {
    expect(check(run({ ...GOOD, 'referrer-policy': [value] }), 'referrer')).toMatchObject({ passed: false, code: 'weak' });
  });

  test.each([['no-referrer'], ['same-origin'], ['origin'], ['strict-origin'], ['strict-origin-when-cross-origin'], ['unsafe-url, no-referrer']])('the referrer policy "%s" passes', (value) => {
    expect(check(run({ ...GOOD, 'referrer-policy': [value] }), 'referrer').passed).toBe(true);
  });
});

describe('the result', () => {
  test('counts only the counted checks: one missing header gives 3', () => {
    for (const [name, header] of [['csp', 'content-security-policy'], ['hsts', 'strict-transport-security'], ['nosniff', 'x-content-type-options']]) {
      const result = run(without(header, ...(name === 'csp' ? ['x-frame-options-none'] : [])));
      expect(check(result, name).passed).toBe(false);
      expect(result.measuredValue).toBe(name === 'csp' ? 3 : 3);
    }
  });

  test('keeps long header values cut, and only the known headers', () => {
    const result = run({ ...GOOD, 'content-security-policy': ["default-src 'self' " + 'a'.repeat(600)], unknown: ['x'] });
    expect(result.headers['content-security-policy'][0].length).toBe(300);
    expect(result.headers.unknown).toBeUndefined();
  });

  test('can be saved as JSON', () => {
    const result = run();
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});
