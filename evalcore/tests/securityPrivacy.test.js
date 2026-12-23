// Criterion A20 in the Security module and on the status page (made-up outcomes, no browser, no AI).
const { createSecurityModule, buildPrivacyResult, MESSAGES } = require('../src/modules/securityModule');
const { assertValidResults } = require('../src/modules/moduleContract');
const { presentResult, formatValue } = require('../src/services/resultPresenter');
const { KEYS, MINORS } = require('../src/modules/privacyMeasures');

const context = () => ({ scanId: 's', startUrl: new URL('https://site.test/'), finalUrl: new URL('https://site.test/') });
const goodMain = { connected: true, protocol: 'TLSv1.3', cipher: 'X', authorized: true, authorizationError: null, chainLength: 2, certificate: { subject: { commonName: 'site.test' }, issuer: { commonName: 'CA' }, validFrom: '2026-01-01T00:00:00Z', validTo: '2027-01-01T00:00:00Z', key: { type: 'rsa', bits: 2048 }, signature: { name: 'sha256WithRSAEncryption' } } };
const base = { tls: async () => goodMain, http: async () => ({ kind: 'redirects-to-https', status: 301, hops: 1, finalUrl: 'https://site.test/' }), headers: async () => ({ kind: 'ok', status: 200, headers: {}, cookies: [] }), zap: false, now: () => Date.parse('2026-06-01T00:00:00Z') };
const sections = (mk = []) => Object.fromEntries([...KEYS, ...MINORS].map((n) => [n, { present: !mk.includes(n), quote: mk.includes(n) ? '' : 'q' }]));
const analysis = (language, mk = []) => ({ url: `https://site.test/${language}`, language, chars: 3000, truncated: false, isPolicy: true, sections: sections(mk) });
const outcome = (analyses, extra = {}) => ({ ok: true, linkOnPage: true, inFooter: true, opened: analyses.length, analyses, failures: [], ai: { provider: 'gemini', model: 'm' }, ...extra });
const make = (privacy, extra = {}) => createSecurityModule({ ...base, privacy, ...extra });

describe('A20 in the Security module', () => {
  test('is the last result, comes with the others, and the results are valid', async () => {
    const calls = [];
    const mod = make(async (url, options) => { calls.push({ url, options }); return outcome([analysis('en'), analysis('ar')]); });
    const results = await mod.run(context());
    expect(() => assertValidResults(mod, results)).not.toThrow();
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A19', 'A20']);
    expect(results[3]).toMatchObject({ measuredValue: 5, details: { source: 'privacy-policy', measured: true } });
    expect(calls).toHaveLength(1);
    expect(calls[0].url.href).toBe('https://site.test/');
  });
  test('comes after A19 also when ZAP is on', async () => {
    const results = await make(async () => outcome([analysis('en')]), { zap: async () => ({ ok: false, message: 'ZAP is not running.' }) }).run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A18', 'A19', 'A20']);
  });
  test('privacy: false gives no A20', async () => {
    const results = await make(false).run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A19']);
  });
  test('options are passed to the check', async () => {
    const seen = [];
    await make(async (url, options) => { seen.push(options); return outcome([]); }, { privacyOptions: { aiOptions: { model: 'x' } } }).run(context());
    expect(seen[0]).toEqual({ aiOptions: { model: 'x' } });
  });
  test.each([
    ['the check returns nothing', async () => null, MESSAGES.privacyError],
    ['the check throws', async () => { throw new Error('boom'); }, MESSAGES.privacyError],
    ['the check fails with a message', async () => ({ ok: false, message: 'This address is not allowed.' }), 'This address is not allowed.'],
  ])('%s: A20 says why, and the other results stay', async (name, privacy, reason) => {
    const results = await make(privacy).run(context());
    expect(results.map((r) => r.criterionCode)).toEqual(['A16', 'A17', 'A19', 'A20']);
    expect(results[3].details).toEqual({ source: 'privacy-policy', measured: false, reason });
    expect(results[0].details.measured).toBe(true);
  });
  test('a check that takes too long is stopped with a message', async () => {
    const results = await make(() => new Promise(() => {}), { privacyTimeoutMs: 30 }).run(context());
    expect(results[3].details.reason).toBe(MESSAGES.privacyTimeout);
  });
  test('buildPrivacyResult gives level 0 when no link was found', () => {
    expect(buildPrivacyResult(outcome([], { linkOnPage: false })).measuredValue).toBe(0);
  });
});

describe('A20 on the status page', () => {
  const row = (result) => ({ code: 'A20', name: 'Privacy policy', measured_value: result.measuredValue === undefined ? null : result.measuredValue, note: result.note || null, details: result.details });
  test('the value text says privacy policy level', () => {
    expect(formatValue(row(buildPrivacyResult(outcome([analysis('en'), analysis('ar')]))))).toBe('5 of 5 (privacy policy level)');
  });
  test('shows the policies found and the missing sections', () => {
    const shown = presentResult(row(buildPrivacyResult(outcome([analysis('en', ['rights', 'contact']), analysis('ar')]))));
    expect(shown.valueText).toBe('3 of 5 (privacy policy level)');
    const titles = shown.evidence.map((g) => g.title);
    expect(titles).toEqual(['Privacy policies found', 'Important sections that are missing']);
    expect(shown.evidence[0].items.map((i) => i.label)).toEqual(['English policy', 'Arabic policy']);
    expect(shown.evidence[1].items.map((i) => i.label)).toEqual(['English: the right to delete data', 'English: contact for privacy']);
  });
  test('English is shown before Arabic even when the database keeps them the other way round', () => {
    const result = buildPrivacyResult(outcome([analysis('en'), analysis('ar')]));
    const r = row(result);
    r.details = { ...r.details, measurement: { ...r.details.measurement, languages: { ar: r.details.measurement.languages.ar, en: r.details.measurement.languages.en } } };
    expect(presentResult(r).evidence[0].items.map((i) => i.label)).toEqual(['English policy', 'Arabic policy']);
  });
  test('no policy: the note is shown and there is no evidence', () => {
    const shown = presentResult(row(buildPrivacyResult(outcome([], { linkOnPage: false }))));
    expect(shown.valueText).toBe('0 of 5 (privacy policy level)');
    expect(shown.note).toMatch(/No link to a privacy policy/);
    expect(shown.evidence).toEqual([]);
  });
  test('not measured shows the reason', () => {
    const shown = presentResult(row(buildPrivacyResult({ ok: false, message: 'Not allowed.' })));
    expect(shown.valueText).toBeNull();
    expect(shown.note).toBe('Not allowed.');
  });
  test('bad details do not crash', () => {
    expect(() => presentResult({ code: 'A20', name: 'x', measured_value: 3, details: { source: 'privacy-policy', measured: true, measurement: { languages: { en: 'x', ar: { keyMissing: 'no' } } } } })).not.toThrow();
  });
});
