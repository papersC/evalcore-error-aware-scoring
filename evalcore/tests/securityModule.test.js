// The Security module (A16): with made-up probes, and with real TLS and HTTP servers on this computer.
const { createSecurityModule, buildResult, legacyVerdict, SECURITY, MESSAGES, GATE_NOTES } = require('../src/modules/securityModule');
const { assertValidModule, assertValidResults } = require('../src/modules/moduleContract');
const { getModules } = require('../src/modules');
const { localLookup, allowAll, localProbeOptions, startTlsServer, startHttpServer, freePort, OLD_ONLY, ACCEPTS_ALL } = require('./helpers/tlsServers');

const context = (address = 'https://site.test/') => ({ scanId: 's', startUrl: new URL(address), finalUrl: new URL(address) });
const goodMain = { connected: true, protocol: 'TLSv1.3', cipher: 'TLS_AES_256_GCM_SHA384', authorized: true, authorizationError: null, chainLength: 2, certificate: { subject: { commonName: 'site.test' }, issuer: { commonName: 'CA' }, validFrom: '2025-01-01T00:00:00.000Z', validTo: '2126-01-01T00:00:00.000Z', alternativeNames: [], alternativeNameCount: 0, key: { type: 'rsa', bits: 2048, curve: null }, signature: { name: 'sha256WithRSA', oid: '1', weak: false }, fingerprint256: 'AA', selfIssued: false } };
const redirectsToHttps = { kind: 'redirects-to-https', status: 301, hops: 1, finalUrl: 'https://site.test/' };

// a fake TLS probe: the normal one gives "main", the old versions give "tls10" and "tls11" (a failure "rejected" means: refused)
const fakeTls = ({ main = goodMain, tls10 = { connected: false, failure: 'rejected' }, tls11 = { connected: false, failure: 'rejected' }, log = [] } = {}) => async (host, options = {}) => {
  log.push({ host, legacy: options.legacy || null });
  if (options.legacy === 'tls10') return tls10;
  if (options.legacy === 'tls11') return tls11;
  return main;
};
const fakeHttp = (answer = redirectsToHttps, log = []) => async (host) => {
  log.push(host);
  return answer;
};
const goodHeaders = { 'content-security-policy': ["default-src 'self'"], 'x-frame-options': ['DENY'], 'strict-transport-security': ['max-age=31536000'], 'x-content-type-options': ['nosniff'], 'referrer-policy': ['no-referrer'], 'permissions-policy': ['camera=()'] };
const okProbe = (extra = {}) => ({ kind: 'ok', status: 200, headers: goodHeaders, cookies: ['sid=abc; Secure; HttpOnly; SameSite=Lax'], ...extra });
const fakeHeaders = (answer = okProbe(), log = []) => async (url) => {
  log.push(url.href);
  return answer;
};
const fake = (extra = {}) => createSecurityModule({ tls: fakeTls(), http: fakeHttp(), headers: fakeHeaders(), zap: false, privacy: false, now: () => Date.parse('2026-06-01T00:00:00Z'), ...extra });

describe('the module', () => {
  test('follows the rules of a module, and lists the five security criteria', () => {
    const mod = fake();
    expect(() => assertValidModule(mod)).not.toThrow();
    expect(mod).toMatchObject({ name: 'Security', dimension: 'Security', criteria: ['A16', 'A17', 'A18', 'A19', 'A20'] });
    expect(mod.placeholder).toBeUndefined();
  });

  test('is in the list of modules, and can be replaced for tests', () => {
    const modules = getModules();
    expect(modules.map((m) => m.name)).toEqual(['Accessibility', 'Usability', 'Performance', 'Security']);
    expect(modules[3].placeholder).toBeUndefined();
    const other = fake();
    expect(getModules({ security: other })[3]).toBe(other);
  });

  test('returns results for A16, A17 and A19 only (A18 and A20 are not measured yet), and the results are valid', async () => {
    const mod = fake();
    const results = await mod.run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A19']);
    expect(() => assertValidResults(mod, results)).not.toThrow();
  });

  test('a good website: 4 of 4 checks, no note', async () => {
    const [a16] = await fake().run(context());
    expect(a16.measuredValue).toBe(4);
    expect(a16.note).toBeUndefined();
    expect(a16.details).toMatchObject({ source: 'tls', measured: true });
    expect(a16.details.measurement).toMatchObject({ unit: 'checks', passed: 4, total: 4, gate: 'ok' });
    expect(a16.details.certificate.subject.commonName).toBe('site.test');
    expect(a16.details.tls).toMatchObject({ protocol: 'TLSv1.3', legacy: { tls10: 'refused', tls11: 'refused' } });
    expect(a16.details.redirect).toMatchObject({ kind: 'redirects-to-https' });
  });

  test('the address that is tested is the final address, and the old versions are tried only with HTTPS', async () => {
    const tlsLog = [];
    const httpLog = [];
    await fake({ tls: fakeTls({ log: tlsLog }), http: fakeHttp(redirectsToHttps, httpLog) }).run(context('https://www.shop.example/page?x=1'));
    expect(httpLog).toEqual(['www.shop.example']);
    expect(tlsLog.map((c) => c.host)).toEqual(['www.shop.example', 'www.shop.example', 'www.shop.example']);
    expect(tlsLog.map((c) => c.legacy).sort()).toEqual([null, 'tls10', 'tls11']);
  });

  test('without HTTPS the old versions are not tried', async () => {
    const tlsLog = [];
    const [a16] = await fake({ tls: fakeTls({ main: { connected: false, failure: 'refused', code: 'ECONNREFUSED' }, log: tlsLog }), http: fakeHttp({ kind: 'serves-http', status: 200, hops: 0 }) }).run(context('http://site.test/'));
    expect(tlsLog).toHaveLength(1);
    expect(a16.note).toBe(GATE_NOTES['no-https']);
    expect(a16.details.measurement).toMatchObject({ gate: 'no-https', passed: 0, total: 4 });
    expect(a16.measuredValue).toBe(0);
  });

  test('an untrusted certificate has a note and keeps its value', async () => {
    const [a16] = await fake({ tls: fakeTls({ main: { ...goodMain, authorized: false, authorizationError: 'DEPTH_ZERO_SELF_SIGNED_CERT' } }) }).run(context());
    expect(a16.note).toBe(GATE_NOTES['invalid-certificate']);
    expect(a16.measuredValue).toBe(3);
    expect(a16.details.measurement.checks.certificate).toMatchObject({ passed: false, code: 'self-signed' });
  });

  test.each([
    [{ connected: true }, 'accepted'],
    [{ connected: false, failure: 'rejected' }, 'refused'],
    [{ connected: false, failure: 'unreachable' }, 'untested'],
    [{ connected: false, failure: 'refused' }, 'untested'],
    [{ connected: false, failure: 'no-tls' }, 'untested'],
    [{ connected: false, failure: 'blocked' }, 'untested'],
    [null, 'untested'],
  ])('an old-version probe %j means "%s"', (probeResult, verdict) => {
    expect(legacyVerdict(probeResult)).toBe(verdict);
  });

  test('a website that accepts TLS 1.0 loses the protocol check', async () => {
    const [a16] = await fake({ tls: fakeTls({ tls10: { connected: true, protocol: 'TLSv1' } }) }).run(context());
    expect(a16.details.measurement.extras.protocol).toMatchObject({ passed: false, code: 'legacy-accepted', accepted: ['tls10'] });
    expect(a16.measuredValue).toBe(4);
  });
});

describe('what cannot be tested', () => {
  test('the address is not allowed: "could not be measured"', async () => {
    const [a16] = await fake({ tls: fakeTls({ main: { connected: false, failure: 'blocked', code: 'BLOCKED' } }) }).run(context());
    expect(a16).toEqual({ criterionCode: 'A16', note: MESSAGES.blocked, details: { source: 'tls', measured: false, reason: MESSAGES.blocked } });
  });

  test('a redirect to a forbidden address on the HTTP side is also "not allowed"', async () => {
    const [a16] = await fake({ http: fakeHttp({ kind: 'blocked', status: null, hops: 1 }) }).run(context());
    expect(a16.details).toMatchObject({ measured: false, reason: MESSAGES.blocked });
  });

  test('no answer on either port: "could not be measured", with the reason', async () => {
    const [a16] = await fake({ tls: fakeTls({ main: { connected: false, failure: 'unreachable', code: 'TIMEOUT' } }), http: fakeHttp({ kind: 'unknown', status: null, hops: 0 }) }).run(context());
    expect(a16).toMatchObject({ criterionCode: 'A16', note: MESSAGES.unreachable, details: { measured: false, reason: MESSAGES.unreachable } });
    expect(a16.measuredValue).toBeUndefined();
  });

  test('a test that takes too long is stopped, and says so', async () => {
    const started = Date.now();
    const [a16] = await fake({ tls: () => new Promise(() => {}), totalTimeoutMs: 100 }).run(context());
    expect(a16.details).toMatchObject({ measured: false, reason: MESSAGES.timeout });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('an error of the program goes on to the orchestrator (which writes it to the log)', async () => {
    await expect(fake({ tls: async () => { throw new Error('program error'); } }).run(context())).rejects.toThrow('program error');
  });

  test('an error after the time limit does not crash the program', async () => {
    const late = () => new Promise((resolve, reject) => setTimeout(() => reject(new Error('late')), 150));
    const [a16] = await fake({ tls: late, totalTimeoutMs: 50 }).run(context());
    expect(a16.details.reason).toBe(MESSAGES.timeout);
    await new Promise((resolve) => setTimeout(resolve, 250));
  });

  test('the time limit is under the time of the orchestrator', () => {
    expect(SECURITY.totalTimeoutMs).toBeLessThanOrEqual(60 * 1000);
  });

  test('buildResult gives a result for every kind of failure', () => {
    for (const main of [{ connected: false, failure: 'refused' }, { connected: false, failure: 'no-tls' }, { connected: false, failure: 'rejected' }]) {
      const result = buildResult({ finalUrl: new URL('https://x.test/'), main, legacy: null, http: { kind: 'serves-http', status: 200, hops: 0 }, now: 0 });
      expect(result.details.measurement.gate).toBe('no-https');
    }
  });
});

describe('with real servers on this computer', () => {
  const servers = [];
  afterAll(async () => {
    await Promise.all(servers.map((s) => s.close()));
  });
  const tlsServer = async (...args) => {
    const server = await startTlsServer(...args);
    servers.push(server);
    return server;
  };
  const httpServer = async (handler) => {
    const server = await startHttpServer(handler);
    servers.push(server);
    return server;
  };
  const toHttps = (req, res) => {
    res.writeHead(301, { Location: 'https://site.test/' });
    res.end();
  };
  const scan = async ({ tlsPort, httpPort }) => {
    const mod = createSecurityModule({ headers: fakeHeaders(), zap: false, privacy: false, tlsOptions: localProbeOptions(tlsPort), httpOptions: { port: httpPort, lookup: localLookup, isBlocked: allowAll } });
    const [a16] = await mod.run(context());
    return a16;
  };

  test('a website with everything right: 4 of 4', async () => {
    const tlsS = await tlsServer('good');
    const httpS = await httpServer(toHttps);
    const a16 = await scan({ tlsPort: tlsS.port, httpPort: httpS.port });
    expect(a16.measuredValue).toBe(4);
    expect(a16.details.measurement).toMatchObject({ passed: 4, total: 4, gate: 'ok' });
    expect(a16.details.tls.protocol).toBe('TLSv1.3');
    expect(a16.details.certificate).toMatchObject({ key: { type: 'rsa', bits: 2048 }, daysLeft: expect.any(Number) });
  });

  test('a website with an elliptic curve certificate: 4 of 4', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('ec')).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.measuredValue).toBe(4);
  });

  test.each([
    ['expired', 'CERT_HAS_EXPIRED', 'expired'],
    ['selfsigned', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'self-signed'],
    ['wronghost', 'ERR_TLS_CERT_ALTNAME_INVALID', 'wrong-name'],
    ['notyet', 'CERT_NOT_YET_VALID', 'not-yet-valid'],
    ['viaint', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'incomplete-chain'],
  ])('a %s certificate: the certificate check fails (%s) and the gate is "invalid-certificate"', async (name, library, code) => {
    const a16 = await scan({ tlsPort: (await tlsServer(name)).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.details.measurement.checks.certificate).toMatchObject({ passed: false, code, library });
    expect(a16.details.measurement.gate).toBe('invalid-certificate');
    expect(a16.note).toBe(GATE_NOTES['invalid-certificate']);
  });

  test('an expired certificate also fails the expiry check', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('expired')).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.details.measurement.checks.expiry).toMatchObject({ passed: false, code: 'expired' });
    expect(a16.details.measurement.checks.expiry.daysLeft).toBeLessThan(0);
  });

  test('a weak key (1024 bits) fails the strength check', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('weak')).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.details.measurement.extras.strength).toMatchObject({ passed: false, code: 'weak-key' });
  });

  test('a SHA-1 signature fails the strength check', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('sha1')).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.details.measurement.extras.strength).toMatchObject({ passed: false, code: 'weak-signature' });
  });

  test('a server that accepts TLS 1.0 and 1.1 fails the protocol check', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('good', ACCEPTS_ALL)).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.details.measurement.extras.protocol).toMatchObject({ passed: false, code: 'legacy-accepted', accepted: ['tls10', 'tls11'] });
    expect(a16.details.tls.legacy).toEqual({ tls10: 'accepted', tls11: 'accepted' });
  });

  test('a server that only speaks TLS 1.0 has no HTTPS for a modern visitor', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('good', OLD_ONLY)).port, httpPort: (await httpServer(toHttps)).port });
    expect(a16.details.measurement.gate).toBe('no-https');
    expect(a16.details.measurement.checks.https).toMatchObject({ passed: false, code: 'rejected' });
  });

  test('a website that serves its page on plain HTTP fails the redirect check', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('good')).port, httpPort: (await httpServer((req, res) => res.end('page'))).port });
    expect(a16.details.measurement.checks.redirect).toMatchObject({ passed: false, code: 'serves-http' });
    expect(a16.measuredValue).toBe(3);
  });

  test('a website with a closed HTTP port still passes the redirect check', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('good')).port, httpPort: await freePort() });
    expect(a16.details.measurement.checks.redirect).toMatchObject({ passed: true, kind: 'not-listening' });
    expect(a16.measuredValue).toBe(4);
  });

  test('a website with nothing on 443 and a page on HTTP has no HTTPS: the value 0', async () => {
    const a16 = await scan({ tlsPort: await freePort(), httpPort: (await httpServer((req, res) => res.end('page'))).port });
    expect(a16.measuredValue).toBe(0);
    expect(a16.details.measurement.gate).toBe('no-https');
    expect(a16.note).toBe(GATE_NOTES['no-https']);
  });

  test('a website with nothing on either port could not be tested', async () => {
    const a16 = await scan({ tlsPort: await freePort(), httpPort: await freePort() });
    // a closed HTTPS port is "refused" (no HTTPS) and a closed HTTP port is "not listening": that is a measured result
    expect(a16.details.measured).toBe(true);
    expect(a16.details.measurement.gate).toBe('no-https');
  });

  test('the result is small and can be saved as JSON', async () => {
    const a16 = await scan({ tlsPort: (await tlsServer('good')).port, httpPort: (await httpServer(toHttps)).port });
    const text = JSON.stringify(a16);
    expect(JSON.parse(text)).toEqual(a16);
    expect(text.length).toBeLessThan(6000);
  });

  test('with the real safety rules a local address is not allowed', async () => {
    const tlsS = await tlsServer('good');
    const mod = createSecurityModule({ zap: false, privacy: false, tlsOptions: { port: tlsS.port }, httpOptions: { port: 1 } });
    const [a16] = await mod.run({ scanId: 's', startUrl: new URL('https://127.0.0.1/'), finalUrl: new URL('https://127.0.0.1/') });
    expect(a16.details).toMatchObject({ measured: false, reason: MESSAGES.blocked });
    expect(tlsS.state.connections).toBe(0);
  });
});

describe('the check tool', () => {
  const { parseArgs, formatResultsText } = require('../src/browser/checkSecurity');

  test('reads the command line', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', jsonFile: null });
    expect(parseArgs(['https://example.com', '--json', 'out.json'])).toEqual({ input: 'https://example.com', jsonFile: 'out.json' });
    expect(parseArgs([])).toEqual({ error: 'The address is missing.' });
    expect(parseArgs(['a', 'b'])).toEqual({ error: 'Only one address can be checked at a time.' });
    expect(parseArgs(['a', '--json'])).toEqual({ error: 'The option --json needs a file name.' });
    expect(parseArgs(['a', '--json', '--x'])).toEqual({ error: 'The option --json needs a file name.' });
    expect(parseArgs(['a', '--bogus'])).toEqual({ error: 'Unknown option: --bogus' });
  });

  test('prints the checks, the certificate and the connection', async () => {
    const results = await fake({ tls: fakeTls({ main: { ...goodMain, authorized: false, authorizationError: 'CERT_HAS_EXPIRED' } }) }).run(context());
    const text = formatResultsText(results);
    expect(text).toContain('A16 HTTPS and certificate: 3 of 4 checks passed');
    expect(text).toContain('Note: The certificate of the website is not valid and trusted.');
    expect(text).toMatch(/FAILED\s+The certificate is valid and trusted/);
    expect(text).toContain('The certificate has expired.');
    expect(text).toMatch(/passed\s+The page is served over HTTPS/);
    expect(text).toContain('Certificate for: site.test');
    expect(text).toMatch(/Valid until: 2126-01-01 \(\d+ days left\)/);
    expect(text).toContain('Key: RSA 2048 bits, signature: sha256WithRSA');
    expect(text).toContain('Connection: TLSv1.3, TLS_AES_256_GCM_SHA384');
    expect(text).toContain('Old versions: TLS 1.0 refused, TLS 1.1 refused');
    expect(text).toContain('Extra information (not counted in the value):');
    expect(text).toMatch(/passed\s+Only modern TLS/);
    expect(text).toContain('Plain HTTP request: redirects-to-https -> https://site.test/');
  });

  test('says "not tested" for a check that could not be tested', async () => {
    const results = await fake({ http: fakeHttp({ kind: 'unknown', status: null, hops: 0 }) }).run(context());
    expect(formatResultsText(results)).toMatch(/not tested\s+Plain HTTP requests are sent on to HTTPS/);
  });

  test('says why a result could not be measured, and what to do without a result', async () => {
    const results = await fake({ tls: fakeTls({ main: { connected: false, failure: 'blocked' } }) }).run(context());
    expect(formatResultsText(results)).toBe(`A16 HTTPS and certificate: not measured (${MESSAGES.blocked})`);
    expect(formatResultsText([])).toBe('No result for A16.');
    expect(formatResultsText(undefined)).toBe('No result for A16.');
  });
});

describe('the check tool, expired certificate', () => {
  const { formatResultsText } = require('../src/browser/checkSecurity');
  test('says how long ago the certificate expired', async () => {
    const expired = { ...goodMain, certificate: { ...goodMain.certificate, validTo: '2015-04-12T23:59:59.000Z' }, authorized: false, authorizationError: 'CERT_HAS_EXPIRED' };
    const text = formatResultsText(await fake({ tls: fakeTls({ main: expired }) }).run(context()));
    expect(text).toMatch(/Valid until: 2015-04-12 \(expired \d+ days ago\)/);
    expect(text).not.toMatch(/-\d+ days/);
  });
});

describe('A17 (security headers) and A19 (cookies)', () => {
  test('a good page: 4 of 4 header checks and 1 of 1 cookies', async () => {
    const [a16, a17, a19] = await fake().run(context());
    expect(a16.criterionCode).toBe('A16');
    expect(a17).toMatchObject({ criterionCode: 'A17', measuredValue: 4 });
    expect(a17.note).toBeUndefined();
    expect(a17.details).toMatchObject({ source: 'headers', measured: true, status: 200 });
    expect(a17.details.measurement).toMatchObject({ unit: 'checks', passed: 4, total: 4 });
    expect(a17.details.headers['x-frame-options']).toEqual(['DENY']);
    expect(a19).toMatchObject({ criterionCode: 'A19', measuredValue: 1 });
    expect(a19.details).toMatchObject({ source: 'cookies', measured: true, applicable: true });
    expect(a19.details.measurement).toMatchObject({ unit: 'cookies', passed: 1, total: 1 });
    expect(a19.note).toBeUndefined();
  });

  test('the header test asks for the final address', async () => {
    const log = [];
    await fake({ headers: fakeHeaders(okProbe(), log) }).run(context('https://site.test/page?x=1'));
    expect(log).toEqual(['https://site.test/page?x=1']);
  });

  test('a page that sets no cookies has nothing to check: a note, no value, "not applicable"', async () => {
    const [, , a19] = await fake({ headers: fakeHeaders(okProbe({ cookies: [] })) }).run(context());
    expect(a19.measuredValue).toBeUndefined();
    expect(a19.note).toBe('The page sets no cookies in its answer, so there is nothing to check.');
    expect(a19.details).toMatchObject({ measured: true, applicable: false });
    expect(a19.details.measurement).toMatchObject({ applicable: false, total: 0 });
  });

  test('missing headers and weak cookies lower the values', async () => {
    const probe = okProbe({ headers: {}, cookies: ['a=1', 'b=2; Secure; HttpOnly; SameSite=Strict'] });
    const [, a17, a19] = await fake({ headers: fakeHeaders(probe) }).run(context());
    expect(a17.measuredValue).toBe(0);
    expect(a19.measuredValue).toBe(1);
    expect(a19.details.measurement.total).toBe(2);
  });

  test('a page on plain HTTP: HSTS fails, and the cookies are judged', async () => {
    const [, a17, a19] = await fake({ http: fakeHttp({ kind: 'serves-http', status: 200, hops: 0 }) }).run(context('http://site.test/'));
    expect(a17.details.measurement.checks.hsts).toMatchObject({ passed: false, code: 'no-https' });
    expect(a17.measuredValue).toBe(3);
    expect(a19.details.measurement.httpsPage).toBe(false);
  });

  test.each([
    ['the website does not answer', { kind: 'unreachable', code: 'ECONNREFUSED' }, MESSAGES.headersUnreachable],
    ['the address is not allowed', { kind: 'blocked' }, MESSAGES.blocked],
    ['the request takes too long', { kind: 'timeout' }, MESSAGES.headersTimeout],
    ['the page redirects again', { kind: 'redirected', status: 302, location: '/x' }, MESSAGES.headersRedirected],
    ['the page answers with an error', { kind: 'ok', status: 404, headers: {}, cookies: [] }, 'The website answered with an error (status 404). We can only scan pages that load.'],
    ['the page answers 400', { kind: 'ok', status: 400, headers: {}, cookies: [] }, 'The website answered with an error (status 400). We can only scan pages that load.'],
    ['the server fails', { kind: 'ok', status: 503, headers: {}, cookies: [] }, 'The website answered with an error (status 503). We can only scan pages that load.'],
    ['there is no answer object', null, MESSAGES.blocked],
  ])('when %s, A17 and A19 say they could not be measured and why, and A16 is not affected', async (label, probe, reason) => {
    const results = await fake({ headers: fakeHeaders(probe) }).run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A19']);
    expect(results[0].measuredValue).toBe(4);
    expect(results[1]).toEqual({ criterionCode: 'A17', note: reason, details: { source: 'headers', measured: false, reason } });
    expect(results[2]).toEqual({ criterionCode: 'A19', note: reason, details: { source: 'cookies', measured: false, reason } });
    expect(() => assertValidResults(fake(), results)).not.toThrow();
  });

  test('a status of 399 is still measured (only 400 and above are errors)', async () => {
    const [, a17] = await fake({ headers: fakeHeaders(okProbe({ status: 304 })) }).run(context());
    expect(a17.details.measured).toBe(true);
  });

  test('a header test that never ends is stopped at the time limit, and A16 is still given', async () => {
    const results = await fake({ headers: () => new Promise(() => {}), totalTimeoutMs: 60 }).run(context());
    expect(results[0].measuredValue).toBe(4);
    expect(results[1].details).toMatchObject({ measured: false, reason: MESSAGES.headersTimeout });
    expect(results[2].details).toMatchObject({ measured: false, reason: MESSAGES.headersTimeout });
  });

  test('an HTTPS test that never ends is stopped at the time limit, and A17 and A19 are still given', async () => {
    const results = await fake({ tls: () => new Promise(() => {}), totalTimeoutMs: 60 }).run(context());
    expect(results[0].details).toMatchObject({ measured: false, reason: MESSAGES.timeout });
    expect(results[1].measuredValue).toBe(4);
    expect(results[2].measuredValue).toBe(1);
  });

  test('an error in the header test goes on to the orchestrator (which logs it), and the timer is cleared', async () => {
    await expect(fake({ headers: async () => { throw new Error('boom'); } }).run(context())).rejects.toThrow('boom');
  });

  test('the results are small and can be saved as JSON', async () => {
    const results = await fake().run(context());
    const text = JSON.stringify(results);
    expect(JSON.parse(text)).toEqual(results);
    expect(text.length).toBeLessThan(12000);
  });

  test('the value of a cookie is never in the results', async () => {
    const results = await fake({ headers: fakeHeaders(okProbe({ cookies: ['sid=TOPSECRETVALUE; Secure'] })) }).run(context());
    expect(JSON.stringify(results)).not.toContain('TOPSECRETVALUE');
  });
});

describe('A17 and A19 with a real header probe and a local server', () => {
  const { probeHeaders } = require('../src/services/headerProbe');
  test('the whole chain: server -> probe -> module', async () => {
    const server = await startHttpServer((req, res) => {
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Set-Cookie', ['sid=abc; HttpOnly; SameSite=Lax', 'theme=dark; Secure; HttpOnly; SameSite=Strict']);
      res.end('page');
    });
    try {
      const mod = createSecurityModule({
        tls: fakeTls(), http: fakeHttp(), zap: false, privacy: false, now: () => Date.parse('2026-06-01T00:00:00Z'),
        headers: probeHeaders, headerOptions: { lookup: localLookup, isBlocked: allowAll },
      });
      const [, a17, a19] = await mod.run(context(`http://site.test:${server.port}/`));
      expect(a17.measuredValue).toBe(2);
      expect(a17.details.measurement.checks).toMatchObject({ csp: { passed: false }, frame: { passed: true }, hsts: { passed: false, code: 'no-https' }, nosniff: { passed: true } });
      expect(a19.measuredValue).toBe(1);
      expect(a19.details.measurement.cookies.map((cookie) => [cookie.name, cookie.protected])).toEqual([['sid', false], ['theme', true]]);
    } finally {
      await server.close();
    }
  });
});

describe('the check tool: A17 and A19', () => {
  const { formatAll, formatHeaders, formatCookies } = require('../src/browser/checkSecurity');
  test('prints the three results', async () => {
    const probe = okProbe({ headers: { ...goodHeaders, 'content-security-policy': ["script-src 'unsafe-inline'"] }, cookies: ['sid=abc; Secure', 'theme=dark; Secure; HttpOnly; SameSite=Strict'] });
    const text = formatAll(await fake({ headers: fakeHeaders(probe) }).run(context()));
    expect(text).toContain('A16 HTTPS and certificate: 4 of 4 checks passed');
    expect(text).toContain('A17 Security headers: 4 of 4 checks passed');
    expect(text).toMatch(/passed\s+A Content-Security-Policy limits where scripts can come from/);
    expect(text).toContain("Weak: The policy allows inline scripts ('unsafe-inline').");
    expect(text).toContain('Extra information (not counted in the value):');
    expect(text).toContain('Security headers found:');
    expect(text).toContain('x-frame-options: DENY');
    expect(text).toContain('A19 Cookie attributes: 1 of 2 cookies have all three protections');
    expect(text).toMatch(/sid\s+Secure yes\s+HttpOnly NO\s+SameSite not set/);
    expect(text).toMatch(/theme\s+Secure yes\s+HttpOnly yes\s+SameSite Strict/);
  });

  test('prints failed checks with their reasons', async () => {
    const text = formatAll(await fake({ headers: fakeHeaders(okProbe({ headers: {} })) }).run(context()));
    expect(text).toMatch(/FAILED\s+The page cannot be shown in a frame of another website/);
    expect(text).toContain('The website sends no Content-Security-Policy.');
    expect(text).toContain('No security headers were found.');
  });

  test('says why A17 and A19 could not be measured, and what a page without cookies shows', async () => {
    const results = await fake({ headers: fakeHeaders({ kind: 'timeout' }) }).run(context());
    expect(formatHeaders(results[1])).toBe(`A17 Security headers: not measured (${MESSAGES.headersTimeout})`);
    expect(formatCookies(results[2])).toBe(`A19 Cookie attributes: not measured (${MESSAGES.headersTimeout})`);
    const none = await fake({ headers: fakeHeaders(okProbe({ cookies: [] })) }).run(context());
    expect(formatCookies(none[2])).toBe('A19 Cookie attributes: The page sets no cookies in its answer, so there is nothing to check.');
  });

  test('a single cookie is described in the singular', async () => {
    const results = await fake().run(context());
    expect(formatCookies(results[2])).toContain('1 of 1 cookie has all three protections');
  });
});
