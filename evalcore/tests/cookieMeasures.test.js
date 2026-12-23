// The judgement of the cookies (A19) with made-up Set-Cookie headers.
const { analyzeCookies, parseSetCookie, judge } = require('../src/modules/cookieMeasures');

const HTTPS = new URL('https://site.test/');
const HTTP = new URL('http://site.test/');
const run = (cookies, finalUrl = HTTPS) => analyzeCookies({ finalUrl, probe: { kind: 'ok', status: 200, headers: {}, cookies } });

describe('parseSetCookie', () => {
  test('reads the name and the three attributes, in any letter case and order', () => {
    expect(parseSetCookie('sid=abc123; Path=/; SECURE; httponly; SameSite=Lax; Max-Age=3600')).toEqual({ name: 'sid', secure: true, httpOnly: true, sameSite: 'lax' });
    expect(parseSetCookie('a=b')).toEqual({ name: 'a', secure: false, httpOnly: false, sameSite: null });
    expect(parseSetCookie('a=b; samesite="Strict"')).toMatchObject({ sameSite: 'strict' });
    expect(parseSetCookie('a=b; SameSite=None; Secure')).toMatchObject({ sameSite: 'none', secure: true });
  });

  test('the first SameSite wins, and unknown attributes are ignored', () => {
    expect(parseSetCookie('a=b; SameSite=Lax; SameSite=None; Domain=site.test; Foo=bar').sameSite).toBe('lax');
  });

  test('the value of the cookie is never kept', () => {
    expect(JSON.stringify(parseSetCookie('sid=TOPSECRETVALUE; Secure'))).not.toContain('TOPSECRETVALUE');
  });

  test('a value with "=" in it, and a name with spaces, are read', () => {
    expect(parseSetCookie(' token = a=b=c ; Secure').name).toBe('token');
  });

  test.each([[''], ['novalue'], ['=value'], ['  ; Secure'], [undefined]])('"%s" is not a cookie', (raw) => {
    expect(parseSetCookie(raw)).toBeNull();
  });

  test('a long name is cut', () => {
    expect(parseSetCookie(`${'n'.repeat(200)}=v`).name).toBe(`${'n'.repeat(80)}...`);
  });
});

describe('judge', () => {
  test.each([
    ['Strict', 'strict', true],
    ['Lax', 'lax', true],
    ['None', 'none', false],
    ['not set', null, false],
    ['invalid', 'banana', false],
  ])('SameSite %s: passed = %s', (label, sameSite, passed) => {
    const result = judge({ name: 'a', secure: true, httpOnly: true, sameSite });
    expect(result.problems.includes('sameSite')).toBe(!passed);
    expect(result.protected).toBe(passed);
  });

  test('names each missing protection', () => {
    expect(judge({ name: 'a', secure: false, httpOnly: false, sameSite: null })).toMatchObject({ protected: false, problems: ['secure', 'httpOnly', 'sameSite'], sameSite: null });
    expect(judge({ name: 'a', secure: true, httpOnly: false, sameSite: 'lax' })).toMatchObject({ protected: false, problems: ['httpOnly'], sameSite: 'Lax' });
    expect(judge({ name: 'a', secure: false, httpOnly: true, sameSite: 'strict' })).toMatchObject({ protected: false, problems: ['secure'], sameSite: 'Strict' });
    expect(judge({ name: 'a', secure: true, httpOnly: true, sameSite: 'banana' })).toMatchObject({ sameSite: 'invalid' });
    expect(judge({ name: 'a', secure: true, httpOnly: true, sameSite: 'none' })).toMatchObject({ sameSite: 'None', problems: ['sameSite'] });
  });
});

describe('analyzeCookies', () => {
  test('counts the cookies that have all three protections', () => {
    const result = run(['a=1; Secure; HttpOnly; SameSite=Lax', 'b=2; Secure; HttpOnly', 'c=3; HttpOnly; SameSite=Strict', 'd=4; Secure; HttpOnly; SameSite=Strict']);
    expect(result.measuredValue).toBe(2);
    expect(result.measurement).toMatchObject({ unit: 'cookies', metric: 'cookie-attributes', applicable: true, passed: 2, total: 4, skipped: 0, httpsPage: true });
    expect(result.measurement.attributes).toEqual({ secure: { passed: 3, total: 4 }, httpOnly: { passed: 4, total: 4 }, sameSite: { passed: 3, total: 4 } });
    expect(result.measurement.cookies.map((cookie) => [cookie.name, cookie.protected])).toEqual([['a', true], ['b', false], ['c', false], ['d', true]]);
  });

  test('all cookies protected', () => {
    expect(run(['a=1; Secure; HttpOnly; SameSite=Lax']).measuredValue).toBe(1);
  });

  test('no cookie protected gives 0, not "nothing to check"', () => {
    const result = run(['a=1', 'b=2']);
    expect(result.measuredValue).toBe(0);
    expect(result.measurement).toMatchObject({ applicable: true, passed: 0, total: 2 });
  });

  test('a page without cookies has nothing to check: no value, applicable false', () => {
    const result = run([]);
    expect(result.measuredValue).toBeNull();
    expect(result.measurement).toMatchObject({ applicable: false, passed: 0, total: 0, cookies: [] });
  });

  test('texts that are not cookies are counted as skipped, and do not count', () => {
    const result = run(['garbage', 'a=1; Secure; HttpOnly; SameSite=Lax']);
    expect(result.measurement).toMatchObject({ total: 1, skipped: 1 });
    expect(run(['garbage']).measuredValue).toBeNull();
    expect(run(['garbage']).measurement.skipped).toBe(1);
  });

  test('a page on plain HTTP says so', () => {
    expect(run(['a=1; Secure; HttpOnly; SameSite=Lax'], HTTP).measurement.httpsPage).toBe(false);
  });

  test('no cookie value is in the result', () => {
    expect(JSON.stringify(run(['sid=TOPSECRETVALUE; Secure; HttpOnly']))).not.toContain('TOPSECRETVALUE');
  });

  test('a missing list of cookies is the same as no cookies', () => {
    expect(analyzeCookies({ finalUrl: HTTPS, probe: { kind: 'ok', status: 200, headers: {} } }).measuredValue).toBeNull();
  });

  test('can be saved as JSON', () => {
    const result = run(['a=1; Secure']);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});
