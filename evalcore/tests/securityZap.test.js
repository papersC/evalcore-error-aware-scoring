// Criterion A18 in the Security module and on the status page (made-up ZAP answers, no real ZAP).
const { createSecurityModule, buildZapResult, MESSAGES } = require('../src/modules/securityModule');
const { assertValidResults } = require('../src/modules/moduleContract');
const { presentResult, formatValue } = require('../src/services/resultPresenter');

const context = (extra = {}) => ({ scanId: 's', startUrl: new URL('https://site.test/'), finalUrl: new URL('https://site.test/'), ...extra });
const goodMain = { connected: true, protocol: 'TLSv1.3', cipher: 'X', authorized: true, authorizationError: null, chainLength: 2, certificate: { subject: { commonName: 'site.test' }, issuer: { commonName: 'CA' }, validFrom: '2025-01-01T00:00:00.000Z', validTo: '2126-01-01T00:00:00.000Z', alternativeNames: [], alternativeNameCount: 0, key: { type: 'rsa', bits: 2048, curve: null }, signature: { name: 'sha256WithRSA', oid: '1', weak: false }, fingerprint256: 'AA', selfIssued: false } };
const tls = async () => goodMain;
const http = async () => ({ kind: 'redirects-to-https', status: 301, hops: 1, finalUrl: 'https://site.test/' });
const headers = async () => ({ kind: 'ok', status: 200, headers: {}, cookies: [] });
const passiveOutcome = (extra = {}) => ({ ok: true, zapVersion: '2.15.0', mode: 'passive', spider: { status: 'complete', passiveComplete: true, urls: 3, urlsWithParameters: 1 }, active: { ran: false, complete: false, skipped: null }, alerts: [{ pluginId: '10020', name: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', cweId: 1021, url: 'https://site.test/', param: '' }], safety: { proxyApi: 'network', proxyRequests: 1, blocked: [], limitHit: null, applied: [], notApplied: [] }, ...extra });
const make = (zap, extra = {}) => createSecurityModule({ tls, http, headers, zap, privacy: false, ...extra });

describe('A18 in the Security module', () => {
  test('with a passive scan: no value, a note, and the problems that were found', async () => {
    const calls = [];
    const results = await make(async (url, options) => { calls.push({ url, options }); return passiveOutcome(); }).run(context());
    expect(() => assertValidResults(make(false), results)).not.toThrow();
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A18', 'A19']);
    const a18 = results[2];
    expect(a18.measuredValue).toBeUndefined();
    expect(a18.note).toMatch(/only partly measured/);
    expect(a18.details).toMatchObject({ source: 'zap', measured: true, applicable: true, measurement: { mode: 'passive', partial: true }, safety: { proxyApi: 'network' } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url.href).toBe('https://site.test/');
    expect(calls[0].options.mode).toBe('passive');
  });

  test('is active ONLY when the scan context says so with exactly true', async () => {
    for (const [value, mode] of [[true, 'active'], ['true', 'passive'], [1, 'passive'], [undefined, 'passive'], [false, 'passive']]) {
      let seen;
      // eslint-disable-next-line no-await-in-loop
      await make(async (url, options) => { seen = options.mode; return passiveOutcome(); }).run(context({ activeScan: value }));
      expect(seen).toBe(mode);
    }
  });

  test('a finished active scan gives the number of problems', async () => {
    const outcome = passiveOutcome({ mode: 'active', active: { ran: true, complete: true, skipped: null }, alerts: [{ pluginId: '40018', name: 'SQL Injection', risk: 'High', confidence: 'High', cweId: 89, url: 'https://site.test/a?id=1', param: 'id' }] });
    const results = await make(async () => outcome).run(context({ activeScan: true }));
    expect(results[2]).toMatchObject({ criterionCode: 'A18', measuredValue: 1 });
    expect(results[2].details.measurement).toMatchObject({ unit: 'findings', sql: 1, xss: 0, total: 1 });
  });

  test.each([
    ['ZAP is not running', async () => ({ ok: false, reason: 'not-running', message: 'ZAP is not running.' }), 'ZAP is not running.'],
    ['the scanner returns nothing', async () => null, MESSAGES.zapError],
    ['the scanner throws', async () => { throw new Error('boom'); }, MESSAGES.zapError],
  ])('when %s, A18 is "not measured" and A16, A17, A19 are still given', async (label, zap, message) => {
    const results = await make(zap).run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A18', 'A19']);
    expect(results[2]).toMatchObject({ criterionCode: 'A18', note: message, details: { source: 'zap', measured: false, reason: message } });
    expect(results[2].measuredValue).toBeUndefined();
    expect(results[0].measuredValue).toBeDefined();
  });

  test('a scan that takes too long is stopped and written as not measured', async () => {
    const results = await make(() => new Promise(() => {}), { zapTimeoutMs: 30 }).run(context());
    expect(results[2].note).toBe(MESSAGES.zapTimeout);
    expect(results[2].details.measured).toBe(false);
  });

  test('with zap false there is no A18 result at all', async () => {
    const results = await make(false).run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A19']);
  });

  test('buildZapResult does not accept a scan that did not work', () => {
    expect(buildZapResult({ ok: false }).details.reason).toBe(MESSAGES.zapError);
    expect(buildZapResult(undefined).details.measured).toBe(false);
  });
});

describe('A18 on the status page', () => {
  const row = (extra = {}) => ({ code: 'A18', name: 'Protection against XSS and SQL injection', measured_value: null, note: null, details: null, ...extra });
  const alerts = [
    { pluginId: '40012', name: 'Cross Site Scripting (Reflected)', risk: 'High', confidence: 'High', cweId: 79, url: 'https://site.test/a?q=1', param: 'q' },
    { pluginId: '10020', name: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', cweId: 1021, url: 'https://site.test/', param: '' },
  ];

  test('formats the number of problems', () => {
    const f = (value) => formatValue(row({ measured_value: value, details: { measurement: { unit: 'findings' } } }));
    expect(f('0')).toBe('0 XSS or SQL injection problems found');
    expect(f('1')).toBe('1 XSS or SQL injection problem found');
    expect(f('3')).toBe('3 XSS or SQL injection problems found');
  });

  test('shows the injection problems first, then the other problems', async () => {
    const results = await make(async () => passiveOutcome({ mode: 'active', active: { ran: true, complete: true, skipped: null }, alerts })).run(context({ activeScan: true }));
    const saved = results[2];
    const shown = presentResult(row({ measured_value: String(saved.measuredValue), note: saved.note, details: JSON.parse(JSON.stringify(saved.details)) }));
    expect(shown.valueText).toBe('1 XSS or SQL injection problem found');
    expect(shown.evidence.map((g) => g.title)).toEqual(['Injection problems found (XSS and SQL injection)', 'Other problems found by the passive scan']);
    expect(shown.evidence[0].items[0]).toMatchObject({ label: 'Cross Site Scripting (Reflected) (High)', detail: '1 found. https://site.test/a?q=1 (q)' });
  });

  test('a passive result shows no value, the note, and the problems', () => {
    const shown = presentResult(row({ note: 'Only the passive scan was run.', details: { source: 'zap', measured: true, measurement: { unit: 'findings' }, groups: [{ pluginId: '1', name: 'Missing header', risk: 'Low', kind: null, count: 2, examples: ['https://a.test/'] }] } }));
    expect(shown.valueText).toBeNull();
    expect(shown.note).toBe('Only the passive scan was run.');
    expect(shown.evidence).toHaveLength(1);
  });

  test('a result that was not measured shows the reason and no groups', () => {
    const shown = presentResult(row({ details: { source: 'zap', measured: false, reason: 'ZAP is not running.' } }));
    expect(shown.note).toBe('ZAP is not running.');
    expect(shown.evidence).toEqual([]);
  });

  test('broken data does not crash the page', () => {
    expect(presentResult(row({ details: { source: 'zap', measured: true, groups: 'nope' } })).evidence).toEqual([]);
    expect(presentResult(row({ details: { source: 'zap', measured: true, groups: [null, 5, { name: 'x', kind: 'xss', examples: 'bad', count: 'many' }] } })).evidence[0].items).toHaveLength(1);
  });
});
