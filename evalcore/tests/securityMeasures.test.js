// The judgement of A16 (no network): made-up facts in, checks out.
const { analyze, CHECKS, EXTRA_CHECKS, TITLES, SETTINGS, daysUntil } = require('../src/modules/securityMeasures');

const NOW = Date.parse('2026-06-01T00:00:00.000Z');
const DAY = 24 * 60 * 60 * 1000;
const inDays = (days) => new Date(NOW + days * DAY).toISOString();
const HTTPS = new URL('https://www.example.com/');
const HTTP = new URL('http://www.example.com/');

const certificate = (extra = {}) => ({
  subject: { commonName: 'www.example.com', organization: '' },
  issuer: { commonName: 'Good CA', organization: 'Good CA Ltd' },
  validFrom: inDays(-100),
  validTo: inDays(200),
  alternativeNames: ['www.example.com'],
  alternativeNameCount: 1,
  key: { type: 'rsa', bits: 2048, curve: null },
  signature: { oid: '1.2.840.113549.1.1.11', name: 'sha256WithRSA', weak: false },
  fingerprint256: 'AA:BB',
  selfIssued: false,
  ...extra,
});
const good = (extra = {}) => ({ connected: true, protocol: 'TLSv1.3', cipher: 'TLS_AES_256_GCM_SHA384', authorized: true, authorizationError: null, certificate: certificate(), chainLength: 2, ...extra });
const refusedLegacy = { tls10: 'refused', tls11: 'refused' };
const redirects = { kind: 'redirects-to-https', status: 301, hops: 1, finalUrl: 'https://www.example.com/' };
const run = (extra = {}) => analyze({ finalUrl: HTTPS, main: good(), legacy: refusedLegacy, http: redirects, now: NOW, ...extra });
const check = (result, name) => result.measurement.checks[name] || result.measurement.extras[name];

describe('a website with everything right', () => {
  test('passes all four counted checks, and the extra ones', () => {
    const result = run();
    expect(result.measuredValue).toBe(4);
    expect(result.measurement).toMatchObject({ unit: 'checks', metric: 'tls-checks', applicable: true, passed: 4, total: 4, gate: 'ok' });
    for (const name of [...CHECKS, ...EXTRA_CHECKS]) expect(check(result, name)).toMatchObject({ passed: true, inconclusive: false, title: TITLES[name] });
  });

  test('keeps the facts about the certificate, the connection and the redirect', () => {
    const result = run();
    expect(result.certificate).toMatchObject({ subject: { commonName: 'www.example.com' }, daysLeft: 200, chainLength: 2, key: { type: 'rsa', bits: 2048 } });
    expect(result.tls).toMatchObject({ protocol: 'TLSv1.3', authorized: true, legacy: refusedLegacy });
    expect(result.redirect).toEqual({ kind: 'redirects-to-https', status: 301, hops: 1, finalUrl: 'https://www.example.com/' });
  });

  test('the checks are six and have titles', () => {
    expect(CHECKS).toEqual(['https', 'certificate', 'expiry', 'redirect']);
    expect(EXTRA_CHECKS).toEqual(['protocol', 'strength']);
    for (const name of CHECKS) expect(TITLES[name]).toMatch(/\S/);
  });

  test('the result can be saved as JSON and is small', () => {
    const text = JSON.stringify(run());
    expect(JSON.parse(text)).toEqual(run());
    expect(text.length).toBeLessThan(6000);
  });
});

describe('https', () => {
  test('a final address on plain HTTP fails, even when HTTPS works', () => {
    const result = run({ finalUrl: HTTP });
    expect(check(result, 'https')).toMatchObject({ passed: false, code: 'final-http' });
    expect(result.measuredValue).toBe(3);
    expect(result.measurement.gate).toBe('ok');
  });

  test.each([
    ['refused', 'Nothing answers on the HTTPS port'],
    ['no-tls', 'not with TLS'],
    ['rejected', 'refused the connection'],
  ])('no HTTPS connection (%s): every check that needs HTTPS fails, and the gate is "no-https"', (failure, text) => {
    const result = run({ main: { connected: false, failure, code: 'X' }, legacy: null });
    expect(check(result, 'https')).toMatchObject({ passed: false, code: failure });
    expect(check(result, 'https').reason).toContain(text);
    for (const name of ['certificate', 'expiry', 'protocol', 'strength']) expect(check(result, name)).toMatchObject({ passed: false, inconclusive: false, code: 'no-https' });
    expect(result.measurement).toMatchObject({ gate: 'no-https', passed: 1, total: 4 });
    expect(check(result, 'redirect').passed).toBe(true);
    expect(result.certificate).toBeNull();
    expect(result.tls).toEqual({ connected: false, failure, code: 'X' });
  });

  test('a website with no HTTPS and a page on plain HTTP has the value 0', () => {
    const result = run({ finalUrl: HTTP, main: { connected: false, failure: 'refused', code: 'ECONNREFUSED' }, legacy: null, http: { kind: 'serves-http', status: 200, hops: 0 } });
    expect(result.measuredValue).toBe(0);
    expect(result.measurement).toMatchObject({ passed: 0, total: 4, gate: 'no-https' });
  });
});

describe('certificate', () => {
  test.each([
    ['CERT_HAS_EXPIRED', 'expired'],
    ['CERT_NOT_YET_VALID', 'not-yet-valid'],
    ['DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed'],
    ['SELF_SIGNED_CERT_IN_CHAIN', 'untrusted-issuer'],
    ['UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'untrusted-issuer'],
    ['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'incomplete-chain'],
    ['ERR_TLS_CERT_ALTNAME_INVALID', 'wrong-name'],
    ['CERT_REVOKED', 'revoked'],
    ['UNSPECIFIED', 'weak-or-invalid'],
    ['SOMETHING_NEW', 'untrusted'],
  ])('%s fails with the code %s, and the gate is "invalid-certificate"', (error, code) => {
    const result = run({ main: good({ authorized: false, authorizationError: error }) });
    expect(check(result, 'certificate')).toMatchObject({ passed: false, inconclusive: false, code, library: error });
    expect(check(result, 'certificate').reason).toMatch(/\S/);
    expect(result.measurement.gate).toBe('invalid-certificate');
    expect(result.measuredValue).toBe(3);
  });

  test('the reason is in plain words and says what is wrong', () => {
    expect(check(run({ main: good({ authorized: false, authorizationError: 'CERT_HAS_EXPIRED' }) }), 'certificate').reason).toBe('The certificate has expired.');
    expect(check(run({ main: good({ authorized: false, authorizationError: 'ERR_TLS_CERT_ALTNAME_INVALID' }) }), 'certificate').reason).toBe('The certificate was not made for this website name.');
  });
});

describe('expiry', () => {
  test.each([
    [200, true],
    [30, true],
    [14, true],
    [13, false],
    [1, false],
    [0, false],
    [-1, false],
    [-400, false],
  ])('%i days left: passed = %s', (days, passed) => {
    const result = run({ main: good({ certificate: certificate({ validTo: inDays(days) }) }) });
    expect(check(result, 'expiry').passed).toBe(passed);
    expect(check(result, 'expiry').daysLeft).toBe(days);
  });

  test('the codes and words', () => {
    const at = (days) => check(run({ main: good({ certificate: certificate({ validTo: inDays(days) }) }) }), 'expiry');
    expect(at(13)).toMatchObject({ code: 'expires-soon', reason: 'The certificate expires in 13 days.' });
    expect(at(1).reason).toBe('The certificate expires in 1 day.');
    expect(at(-5)).toMatchObject({ code: 'expired', reason: 'The certificate has expired.' });
    expect(SETTINGS.expiryWarningDays).toBe(14);
  });

  test('a date that cannot be read is "inconclusive", and the check is left out of the total', () => {
    const result = run({ main: good({ certificate: certificate({ validTo: null }) }) });
    expect(check(result, 'expiry')).toMatchObject({ passed: false, inconclusive: true, code: 'unreadable' });
    expect(result.measurement).toMatchObject({ passed: 3, total: 3 });
  });

  test('daysUntil rounds down and handles bad dates', () => {
    expect(daysUntil(inDays(2.9), NOW)).toBe(2);
    expect(daysUntil(inDays(-0.1), NOW)).toBe(-1);
    expect(daysUntil('not a date', NOW)).toBeNull();
    expect(daysUntil(null, NOW)).toBeNull();
  });
});

describe('protocol', () => {
  test('TLS 1.2 or 1.3 and both old versions refused: passed', () => {
    for (const protocol of ['TLSv1.2', 'TLSv1.3']) expect(check(run({ main: good({ protocol }) }), 'protocol').passed).toBe(true);
  });

  test.each(['TLSv1', 'TLSv1.1', 'SSLv3', '', undefined])('a connection with %p is outdated', (protocol) => {
    expect(check(run({ main: good({ protocol }) }), 'protocol')).toMatchObject({ passed: false, inconclusive: false, code: 'outdated-negotiated' });
  });

  test.each([
    [{ tls10: 'accepted', tls11: 'refused' }, ['tls10'], 'TLS 1.0'],
    [{ tls10: 'refused', tls11: 'accepted' }, ['tls11'], 'TLS 1.1'],
    [{ tls10: 'accepted', tls11: 'accepted' }, ['tls10', 'tls11'], 'TLS 1.0 and TLS 1.1'],
    [{ tls10: 'untested', tls11: 'accepted' }, ['tls11'], 'TLS 1.1'],
  ])('old versions accepted %j fail', (legacy, accepted, words) => {
    const result = run({ legacy });
    expect(check(result, 'protocol')).toMatchObject({ passed: false, code: 'legacy-accepted', accepted });
    expect(check(result, 'protocol').reason).toContain(words);
  });

  test('both old versions untested: inconclusive, left out of the total', () => {
    const result = run({ legacy: { tls10: 'untested', tls11: 'untested' } });
    expect(check(result, 'protocol')).toMatchObject({ passed: false, inconclusive: true, code: 'legacy-untested' });
    expect(result.measurement).toMatchObject({ passed: 4, total: 4 });
  });

  test('no legacy information at all is also inconclusive', () => {
    expect(check(run({ legacy: null }), 'protocol')).toMatchObject({ inconclusive: true });
  });

  test('one old version refused and the other untested: passed, with a note', () => {
    const result = check(run({ legacy: { tls10: 'refused', tls11: 'untested' } }), 'protocol');
    expect(result).toMatchObject({ passed: true, inconclusive: false });
    expect(result.note).toMatch(/could not be tested/);
  });
});

describe('strength', () => {
  const withKey = (key, signature = { oid: '1.2.840.113549.1.1.11', name: 'sha256WithRSA', weak: false }) => run({ main: good({ certificate: certificate({ key, signature }) }) });

  test.each([
    [{ type: 'rsa', bits: 2048, curve: null }, true],
    [{ type: 'rsa', bits: 4096, curve: null }, true],
    [{ type: 'rsa', bits: 2047, curve: null }, false],
    [{ type: 'rsa', bits: 1024, curve: null }, false],
    [{ type: 'rsa-pss', bits: 2048, curve: null }, true],
    [{ type: 'ec', bits: null, curve: 'prime256v1' }, true],
    [{ type: 'ec', bits: null, curve: 'secp384r1' }, true],
    [{ type: 'ec', bits: null, curve: 'secp224r1' }, false],
    [{ type: 'ec', bits: null, curve: 'unknown-curve' }, false],
    [{ type: 'ed25519', bits: null, curve: null }, true],
    [{ type: 'ed448', bits: null, curve: null }, true],
    [{ type: 'dsa', bits: 2048, curve: null }, false],
  ])('the key %j: passed = %s', (key, passed) => {
    expect(check(withKey(key), 'strength').passed).toBe(passed);
  });

  test('a weak key has the code "weak-key" and says the size', () => {
    const result = check(withKey({ type: 'rsa', bits: 1024, curve: null }), 'strength');
    expect(result).toMatchObject({ code: 'weak-key', problems: ['weak-key'] });
    expect(result.reason).toContain('1024 bits');
  });

  test.each([
    ['sha1WithRSA', true],
    ['md5WithRSA', true],
    ['ecdsaWithSHA1', true],
    ['sha256WithRSA', false],
  ])('the signature %s: weak = %s', (name, weak) => {
    const result = check(withKey({ type: 'rsa', bits: 2048, curve: null }, { oid: '1', name, weak }), 'strength');
    expect(result.passed).toBe(!weak);
    if (weak) expect(result).toMatchObject({ code: 'weak-signature' });
  });

  test('a weak key and a weak signature are both named', () => {
    const result = check(withKey({ type: 'rsa', bits: 1024, curve: null }, { oid: '1', name: 'sha1WithRSA', weak: true }), 'strength');
    expect(result.problems).toEqual(['weak-key', 'weak-signature']);
    expect(result.reason).toContain('1024 bits');
    expect(result.reason).toContain('sha1WithRSA');
  });

  test('a signature that is not known keeps the check passed, with a note', () => {
    const result = check(withKey({ type: 'rsa', bits: 2048, curve: null }, { oid: '1.2.3', name: null, weak: null }), 'strength');
    expect(result).toMatchObject({ passed: true });
    expect(result.note).toMatch(/not known/);
  });

  test('a missing signature is not a failure', () => {
    expect(check(withKey({ type: 'rsa', bits: 2048, curve: null }, null), 'strength').passed).toBe(true);
  });

  test('a key that cannot be read is inconclusive', () => {
    expect(check(withKey({ type: null, bits: null, curve: null }), 'strength')).toMatchObject({ inconclusive: true });
    expect(check(withKey({ type: 'rsa', bits: null, curve: null }), 'strength')).toMatchObject({ inconclusive: true });
    expect(check(run({ main: good({ certificate: null }) }), 'strength')).toMatchObject({ inconclusive: true });
  });
});

describe('redirect', () => {
  test.each([
    [{ kind: 'redirects-to-https' }, true, false],
    [{ kind: 'not-listening' }, true, false],
    [{ kind: 'serves-http' }, false, false],
    [{ kind: 'redirects-to-http' }, false, false],
    [{ kind: 'unknown' }, false, true],
    [{ kind: 'blocked' }, false, true],
    [null, false, true],
  ])('%j: passed = %s, inconclusive = %s', (http, passed, inconclusive) => {
    expect(check(run({ http }), 'redirect')).toMatchObject({ passed, inconclusive });
  });

  test('a website that answers on plain HTTP fails, and the reason says so', () => {
    const result = check(run({ http: { kind: 'serves-http', status: 200, hops: 0 } }), 'redirect');
    expect(result.code).toBe('serves-http');
    expect(result.reason).toContain('instead of sending the visitor to HTTPS');
  });

  test('a closed HTTP port passes with a note about visitors who type http://', () => {
    expect(check(run({ http: { kind: 'not-listening' } }), 'redirect').note).toMatch(/types http/);
  });
});

describe('the whole judgement', () => {
  test('nothing can be told when the website answers on neither port', () => {
    expect(run({ main: { connected: false, failure: 'unreachable', code: 'TIMEOUT' }, http: { kind: 'unknown', status: null, hops: 0 } })).toBeNull();
    expect(run({ main: { connected: false, failure: 'unreachable', code: 'TIMEOUT' }, http: null })).toBeNull();
  });

  test('but a website that answers on plain HTTP and is silent on HTTPS has no HTTPS', () => {
    const result = run({ main: { connected: false, failure: 'unreachable', code: 'TIMEOUT' }, legacy: null, http: { kind: 'serves-http', status: 200, hops: 0 } });
    expect(result.measurement.gate).toBe('no-https');
  });

  test('the value is the number of passed checks out of the ones that could be tested', () => {
    const result = run({
      main: good({ authorized: false, authorizationError: 'CERT_HAS_EXPIRED', certificate: certificate({ validTo: inDays(-3), key: { type: 'rsa', bits: 1024, curve: null } }) }),
      legacy: { tls10: 'untested', tls11: 'untested' },
      http: { kind: 'unknown' },
    });
    // https passes; certificate and expiry fail; redirect cannot be tested (protocol and strength are only extra information)
    expect(result.measurement).toMatchObject({ passed: 1, total: 3 });
    expect(result.measuredValue).toBe(1);
  });

  test('the gate shows what no other check can make good', () => {
    expect(run().measurement.gate).toBe('ok');
    expect(run({ main: good({ authorized: false, authorizationError: 'CERT_HAS_EXPIRED' }) }).measurement.gate).toBe('invalid-certificate');
    expect(run({ main: { connected: false, failure: 'refused' }, legacy: null }).measurement.gate).toBe('no-https');
  });

  test('uses the clock that is given', () => {
    const later = analyze({ finalUrl: HTTPS, main: good(), legacy: refusedLegacy, http: redirects, now: NOW + 190 * DAY });
    expect(check(later, 'expiry')).toMatchObject({ passed: false, daysLeft: 10 });
  });
});

describe('the extra checks (protocol and strength) are not counted', () => {
  test('a failed protocol and a weak key do not change the value, and are saved in "extras"', () => {
    const result = run({
      main: good({ certificate: certificate({ key: { type: 'rsa', bits: 1024, curve: null } }) }),
      legacy: { tls10: 'accepted', tls11: 'accepted' },
    });
    expect(result.measuredValue).toBe(4);
    expect(result.measurement).toMatchObject({ passed: 4, total: 4 });
    expect(Object.keys(result.measurement.checks)).toEqual(['https', 'certificate', 'expiry', 'redirect']);
    expect(Object.keys(result.measurement.extras)).toEqual(['protocol', 'strength']);
    expect(result.measurement.extras.protocol).toMatchObject({ passed: false, code: 'legacy-accepted' });
    expect(result.measurement.extras.strength).toMatchObject({ passed: false, code: 'weak-key' });
  });
});
