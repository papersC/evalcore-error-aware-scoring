// Tests for the presenter of the saved results (no browser, no database).
const { presentResults, presentResult, presentSummary, formatValue, flattenTarget, MAX_GROUPS, MAX_ITEMS } = require('../src/services/resultPresenter');

const row = (overrides = {}) => ({ code: 'A1', name: 'Alternative text for all images', measured_value: '50.00', note: null, details: null, ...overrides });
const axeDetails = (extra = {}) => ({
  source: 'axe-core',
  measured: true,
  measurement: { unit: 'percent' },
  violations: [
    {
      id: 'image-alt',
      help: 'Images must have alternative text',
      nodeCount: 1,
      nodes: [{ target: ['img:nth-child(2)'], html: '<img src="x.png">', summary: 'Fix any of the following: no alt' }],
    },
  ],
  incomplete: [],
  ...extra,
});

describe('formatValue for the Performance values', () => {
  const value = (measured, measurement, details = {}) => formatValue(row({ measured_value: measured, details: { measurement, ...details } }));

  test('milliseconds, megabytes and mobile checks have their units', () => {
    expect(value('456', { unit: 'milliseconds' })).toBe('456 ms');
    expect(value('3.549', { unit: 'megabytes' })).toBe('3.549 MB');
    expect(value('0.000', { unit: 'megabytes' })).toBe('0 MB');
    expect(value('4', { unit: 'checks', total: 5 })).toBe('4 of 5 checks passed');
    expect(value('4', { unit: 'checks' })).toBe('4 checks passed');
    expect(value('4', { unit: 'checks', total: '5' })).toBe('4 checks passed');
  });

  test('a score has no unit, and an unknown unit shows the number only', () => {
    expect(value('0.0432', { unit: 'score' })).toBe('0.0432');
    expect(value('7', { unit: 'weird' })).toBe('7');
  });

  test('the INP says if it is from real visitors or from the lab test, and if it is "or more"', () => {
    expect(value('109', { unit: 'milliseconds', source: 'field', level: 'page' })).toBe('109 ms (real visitors)');
    expect(value('109', { unit: 'milliseconds', source: 'field', level: 'site' })).toBe('109 ms (real visitors, whole site)');
    expect(value('312', { unit: 'milliseconds', source: 'lab' }, { field: { available: false } })).toBe('312 ms (lab test)');
    expect(value('312', { unit: 'milliseconds', source: 'lab', runCount: 3 }, { field: { available: false } })).toBe('312 ms (lab test, middle of 3 runs)');
    expect(value('312', { unit: 'milliseconds', source: 'lab' })).toBe('312 ms (lab test)');
    expect(value('5000', { unit: 'milliseconds', source: 'lab', lowerBound: true }, { field: { available: false } })).toBe('5000 ms or more (lab test)');
    expect(value('16', { unit: 'milliseconds', source: 'lab', upperBound: true })).toBe('16 ms or less (lab test)');
  });

  test('only a real true counts for "or more" and "or less"', () => {
    expect(value('300', { unit: 'milliseconds', lowerBound: 'yes', upperBound: 1 })).toBe('300 ms');
  });

  test('the old units are not changed', () => {
    expect(value('50.00', { unit: 'percent' })).toBe('50%');
    expect(value('2.345', { unit: 'seconds' })).toBe('2.345 s');
  });
});

describe('the mobile layout evidence (A14)', () => {
  const layoutRow = (layout, extra = {}) => row({ code: 'A14', measured_value: '3', details: { source: 'mobile-layout', measured: true, measurement: { unit: 'checks', total: 5 }, layout, ...extra } });

  test('shows the small targets and the elements that are too wide, with their sizes', () => {
    const result = presentResult(layoutRow({
      tap: { violations: 7, examples: [{ tag: 'button', label: 'Close', widthPx: 20, heightPx: 18.5 }] },
      widths: [
        { width: 320, scrollsSideways: true, culprits: [{ tag: 'table', label: 'Prices', widthPx: 900, beyondPx: 580 }] },
        { width: 412, scrollsSideways: false, culprits: [{ tag: 'div', label: 'hidden', widthPx: 1, beyondPx: 1 }] },
      ],
    }));
    expect(result.valueText).toBe('3 of 5 checks passed');
    expect(result.evidence).toHaveLength(2);
    expect(result.evidence[0].title).toBe('Buttons, links and fields smaller than 24 pixels');
    expect(result.evidence[0].items[0]).toMatchObject({ label: '<button> "Close"', detail: '20 x 18.5 px' });
    expect(result.evidence[0].more).toBe(6);
    expect(result.evidence[1].title).toBe('Too wide at 320 pixels (the visitor must scroll sideways)');
    expect(result.evidence[1].items[0]).toMatchObject({ label: '<table> "Prices"', detail: '900 px wide, 580 px beyond the screen' });
    expect(result.evidenceCount).toBe(8);
  });

  test('a page with no problems has no evidence', () => {
    expect(presentResult(layoutRow({ tap: { violations: 0, examples: [] }, widths: [{ width: 320, scrollsSideways: false, culprits: [] }] })).evidence).toEqual([]);
  });

  test('garbage in the layout does not break the page, and texts are cut', () => {
    const result = presentResult(layoutRow({ tap: { violations: 'x', examples: [null, 'a', { tag: 5, label: 'x'.repeat(500), widthPx: 'w' }] }, widths: 'nope' }));
    expect(result.evidence[0].items.every((item) => item.label.length <= 200)).toBe(true);
    expect(() => presentResult(layoutRow(null))).not.toThrow();
    expect(() => presentResult(layoutRow({ widths: [null, 5, { width: 'a', scrollsSideways: true, culprits: 'x' }] }))).not.toThrow();
  });

  test('a page that could not be measured shows the reason and no evidence', () => {
    const result = presentResult(row({ code: 'A14', measured_value: null, details: { source: 'mobile-layout', measured: false, reason: 'The mobile layout test did not run.' } }));
    expect(result.valueText).toBeNull();
    expect(result.evidence).toEqual([]);
    expect(result.note).toBe('The mobile layout test did not run.');
  });
});

describe('formatValue', () => {
  test('adds the % sign when the unit is percent, and removes useless zeros', () => {
    expect(formatValue(row({ details: { measurement: { unit: 'percent' } } }))).toBe('50%');
    expect(formatValue(row({ measured_value: '66.66', details: { measurement: { unit: 'percent' } } }))).toBe('66.66%');
    expect(formatValue(row({ measured_value: 100, details: { measurement: { unit: 'percent' } } }))).toBe('100%');
    expect(formatValue(row({ measured_value: '0.00', details: { measurement: { unit: 'percent' } } }))).toBe('0%');
  });

  test('adds " s" when the unit is seconds, and shows a score without a unit', () => {
    expect(formatValue(row({ measured_value: '2.345', details: { measurement: { unit: 'seconds' } } }))).toBe('2.345 s');
    expect(formatValue(row({ measured_value: '3.000', details: { measurement: { unit: 'seconds' } } }))).toBe('3 s');
    expect(formatValue(row({ measured_value: '0.0432', details: { measurement: { unit: 'score' } } }))).toBe('0.0432');
    expect(formatValue(row({ measured_value: '0.0000', details: { measurement: { unit: 'score' } } }))).toBe('0');
  });

  test('shows the plain number when the unit is not known', () => {
    expect(formatValue(row({ measured_value: '92.5' }))).toBe('92.5');
  });

  test('gives null when there is no value', () => {
    expect(formatValue(row({ measured_value: null }))).toBeNull();
    expect(formatValue(row({ measured_value: undefined }))).toBeNull();
    expect(formatValue(row({ measured_value: 'abc' }))).toBeNull();
  });
});

describe('presentResult', () => {
  test('a result without details (older rows) still works', () => {
    const r = presentResult(row({ details: undefined }));
    expect(r).toMatchObject({ code: 'A1', valueText: '50', note: '', evidence: [], evidenceCount: 0 });
  });

  test('keeps the note', () => {
    expect(presentResult(row({ note: '1 of 2 images has no alternative text.' })).note).toBe('1 of 2 images has no alternative text.');
  });

  test('a criterion that could not be measured says why', () => {
    const r = presentResult(row({ measured_value: null, note: null, details: { measured: false, reason: 'We could not load this page.' } }));
    expect(r.valueText).toBeNull();
    expect(r.note).toBe('We could not load this page.');
    expect(r.evidence).toEqual([]);
  });

  test('shows the failed elements of axe-core rules as evidence', () => {
    const r = presentResult(row({ details: axeDetails() }));
    expect(r.evidence).toHaveLength(1);
    expect(r.evidence[0].title).toBe('Images must have alternative text (1 element)');
    expect(r.evidence[0].items[0]).toEqual({
      label: '',
      selector: 'img:nth-child(2)',
      html: '<img src="x.png">',
      detail: 'Fix any of the following: no alt',
    });
    expect(r.evidenceCount).toBe(1);
  });

  test('names elements that need a review separately', () => {
    const details = axeDetails({ violations: [], incomplete: [{ id: 'color-contrast', help: 'Contrast', nodeCount: 2, nodes: [{ target: ['p'], html: '<p>', summary: '' }] }] });
    const r = presentResult(row({ code: 'A2', details }));
    expect(r.evidence[0].title).toBe('Could not be checked automatically: Contrast (2 elements)');
    expect(r.evidence[0].more).toBe(1);
  });

  test('shows at most ten elements of a rule, and says how many more there are', () => {
    const nodes = Array.from({ length: 10 }, (_, i) => ({ target: [`#n${i}`], html: '<img>', summary: '' }));
    const r = presentResult(row({ details: axeDetails({ violations: [{ id: 'image-alt', help: 'Help', nodeCount: 2000, nodes }] }) }));
    expect(r.evidence[0].items).toHaveLength(MAX_ITEMS);
    expect(r.evidence[0].more).toBe(1990);
    expect(r.evidenceCount).toBe(2000);
  });

  test('shows at most twelve groups', () => {
    const violations = Array.from({ length: 30 }, (_, i) => ({ id: `rule-${i}`, help: `Rule ${i}`, nodeCount: 1, nodes: [{ target: ['p'], html: '<p>', summary: '' }] }));
    expect(presentResult(row({ details: axeDetails({ violations }) })).evidence).toHaveLength(MAX_GROUPS);
  });

  test('uses the rule id if axe-core gave no help text', () => {
    const r = presentResult(row({ details: axeDetails({ violations: [{ id: 'image-alt', help: '', nodeCount: 1, nodes: [] }] }) }));
    expect(r.evidence[0].title).toBe('image-alt (1 element)');
  });

  test('A3: shows the trap, the elements that cannot be reached and the elements without a focus indicator', () => {
    const details = {
      source: 'keyboard-test',
      measured: true,
      measurement: { unit: 'percent' },
      evidence: {
        trap: { tag: 'input', text: 'Search', selector: 'input#q', html: '<input id="q">' },
        unreachable: [{ kind: 'mouse-only', tag: 'div', text: 'Fake', selector: 'div', html: '<div onclick="1">' }],
        noFocusIndicator: [{ tag: 'a', text: 'Home', selector: 'a', html: '<a href="/">' }],
      },
    };
    const r = presentResult(row({ code: 'A3', details }));
    expect(r.evidence.map((g) => g.title)).toEqual(['Keyboard trap: the focus cannot leave this element', 'Not reachable with the Tab key', 'No visible focus indicator']);
    expect(r.evidence[0].items[0].label).toBe('<input> "Search"');
    expect(r.evidence[1].items[0].detail).toBe('looks clickable, but cannot be reached with the keyboard');
  });

  test('A3 without problems has no evidence', () => {
    const details = { source: 'keyboard-test', measured: true, measurement: { unit: 'percent' }, evidence: { trap: null, unreachable: [], noFocusIndicator: [] } };
    expect(presentResult(row({ code: 'A3', details })).evidence).toEqual([]);
  });

  test('A4: adds the language and direction examples to the axe-core rules', () => {
    const details = axeDetails({
      violations: [],
      evidence: {
        arabicWithoutArabicLanguage: [{ tag: 'p', text: 'x', selector: 'p', html: '<p>', lang: 'en' }],
        arabicNotRightToLeft: [{ tag: 'p', text: 'y', selector: 'p', html: '<p>', direction: 'ltr' }],
        latinMarkedArabic: [],
      },
    });
    const r = presentResult(row({ code: 'A4', details }));
    expect(r.evidence.map((g) => g.title)).toEqual(['Arabic text without an Arabic language (lang)', 'Arabic text not shown from right to left']);
    expect(r.evidence[0].items[0].detail).toBe('lang="en"');
    expect(r.evidence[1].items[0].detail).toBe('direction: ltr');
  });

  test('cuts long text and removes control characters, so the page stays small and clean', () => {
    const details = axeDetails({ violations: [{ id: 'image-alt', help: 'h', nodeCount: 1, nodes: [{ target: ['p'], html: `<p>${'x'.repeat(5000)}\u0007</p>`, summary: 'y'.repeat(5000) }] }] });
    const item = presentResult(row({ details })).evidence[0].items[0];
    expect(item.html.length).toBeLessThanOrEqual(203);
    expect(item.html).not.toContain('\u0007');
    expect(item.detail.length).toBeLessThanOrEqual(303);
  });

  test('wrong or strange data does not break the page', () => {
    const strange = [
      row({ details: 'text' }),
      row({ details: { source: 'axe-core', measured: true, violations: 'x', incomplete: [null, 5, {}] } }),
      row({ details: { source: 'keyboard-test', measured: true, evidence: { trap: 'x', unreachable: [null, 3], noFocusIndicator: 'y' } } }),
      row({ details: axeDetails({ violations: [{ id: 'a', nodes: 'x' }, null] }) }),
    ];
    expect(() => presentResults(strange)).not.toThrow();
  });
});

describe('presentResults', () => {
  test('gives one entry for each row, in the same order', () => {
    const list = presentResults([row({ code: 'A1' }), row({ code: 'A2' })]);
    expect(list.map((r) => r.code)).toEqual(['A1', 'A2']);
  });

  test('gives an empty list for no rows or for wrong input', () => {
    expect(presentResults([])).toEqual([]);
    expect(presentResults(undefined)).toEqual([]);
    expect(presentResults([null, 'x'])).toEqual([]);
  });

  test('the result can be saved as JSON', () => {
    const list = presentResults([row({ details: axeDetails() })]);
    expect(JSON.parse(JSON.stringify(list))).toEqual(list);
  });
});

describe('flattenTarget', () => {
  test('joins nested targets (frames and shadow trees)', () => {
    expect(flattenTarget(['iframe', ['host', '.inner']])).toBe('iframe host .inner');
    expect(flattenTarget(undefined)).toBe('');
  });
});

describe('the HTTPS test (A16)', () => {
  const { createSecurityModule } = require('../src/modules/securityModule');
  const good = { connected: true, protocol: 'TLSv1.3', cipher: 'TLS_AES_256_GCM_SHA384', authorized: true, authorizationError: null, chainLength: 2, certificate: { subject: { commonName: 'site.test', organization: '' }, issuer: { commonName: 'Test CA', organization: 'Test Org' }, validFrom: '2025-01-01T00:00:00.000Z', validTo: '2126-01-01T00:00:00.000Z', alternativeNames: ['site.test'], alternativeNameCount: 1, key: { type: 'rsa', bits: 2048, curve: null }, signature: { name: 'sha256WithRSA', oid: '1', weak: false }, fingerprint256: 'AA', selfIssued: false } };
  const row = async (extra = {}) => {
    const mod = createSecurityModule({
      tls: async (host, options = {}) => (options.legacy ? { connected: false, failure: 'rejected' } : good),
      http: async () => ({ kind: 'serves-http', status: 200, hops: 0 }),
      headers: async () => ({ kind: 'unreachable', code: 'X' }),
      zap: false, privacy: false,
      now: () => Date.parse('2026-06-01T00:00:00Z'),
      ...extra,
    });
    const [a16] = await mod.run({ scanId: 's', startUrl: new URL('https://site.test/'), finalUrl: new URL('https://site.test/') });
    return { code: 'A16', name: 'HTTPS enforcement and SSL certificate validity', measured_value: String(a16.measuredValue), note: a16.note || null, details: a16.details };
  };

  test('shows the value as "3 of 4 checks passed"', async () => {
    expect(presentResult(await row()).valueText).toBe("3 of 4 checks passed");
  });

  test('shows the failed check with its reason, and the facts of the certificate', async () => {
    const shown = presentResult(await row());
    const failed = shown.evidence.find((group) => group.title === 'HTTPS checks that failed');
    expect(failed.items).toHaveLength(1);
    expect(failed.items[0]).toMatchObject({ label: 'Plain HTTP requests are sent on to HTTPS' });
    expect(failed.items[0].detail).toContain('instead of sending the visitor to HTTPS');
    const facts = shown.evidence.find((group) => group.title === 'Certificate and connection');
    const byLabel = Object.fromEntries(facts.items.map((item) => [item.label, item.detail]));
    expect(byLabel['Issued to']).toBe('site.test');
    expect(byLabel['Issued by']).toBe('Test CA, Test Org');
    expect(byLabel['Valid until']).toMatch(/^2126-01-01 \(\d+ days left\)$/);
    expect(byLabel.Key).toBe('RSA 2048 bits');
    expect(byLabel.Signature).toBe('sha256WithRSA');
    expect(byLabel.Connection).toBe('TLSv1.3, TLS_AES_256_GCM_SHA384');
  });

  test('encryption findings (old TLS versions) are shown apart and say they are not counted', async () => {
    const shown = presentResult(await row({ tls: async (host, options = {}) => (options.legacy ? { connected: true, protocol: 'TLSv1' } : good) }));
    expect(shown.valueText).toBe('3 of 4 checks passed');
    const other = shown.evidence.find((group) => group.title === 'Other findings (not counted in the value)');
    expect(other.items.map((item) => item.label)).toEqual(['Only modern TLS (1.2 or 1.3) is accepted']);
    expect(other.items[0].detail).toContain('TLS 1.0');
  });

  test('shows the checks that could not be tested in their own group', async () => {
    const shown = presentResult(await row({ http: async () => ({ kind: 'unknown', status: null, hops: 0 }) }));
    const unknown = shown.evidence.find((group) => group.title === 'HTTPS checks that could not be tested');
    expect(unknown.items.map((item) => item.label)).toEqual(['Plain HTTP requests are sent on to HTTPS']);
    expect(shown.evidence.find((group) => group.title === 'HTTPS checks that failed')).toBeUndefined();
  });

  test('a website without HTTPS shows its failed checks and no certificate facts', async () => {
    const shown = presentResult(await row({ tls: async () => ({ connected: false, failure: 'refused', code: 'ECONNREFUSED' }) }));
    expect(shown.valueText).toBe("0 of 4 checks passed");
    expect(shown.note).toBe('The website has no working HTTPS.');
    expect(shown.evidence.map((group) => group.title)).toEqual(['HTTPS checks that failed']);
    expect(shown.evidence[0].items).toHaveLength(4);
  });

  test('a result that could not be measured shows the reason and no evidence', () => {
    const shown = presentResult({ code: 'A16', name: 'x', measured_value: null, note: null, details: { source: 'tls', measured: false, reason: 'The HTTPS test took too long and was stopped.' } });
    expect(shown).toMatchObject({ valueText: null, note: 'The HTTPS test took too long and was stopped.', evidence: [], evidenceCount: 0 });
  });

  test('texts that come from the certificate are cut and cleaned', () => {
    const shown = presentResult({
      code: 'A16', name: 'x', measured_value: '6',
      details: { source: 'tls', measured: true, measurement: { unit: 'checks', total: 6, checks: {} }, certificate: { subject: { commonName: `evil\u0000${'x'.repeat(400)}` }, issuer: {}, key: {}, signature: null, validTo: 'not a date' }, tls: {} },
    });
    const facts = shown.evidence.find((group) => group.title === 'Certificate and connection');
    expect(facts.items[0].detail.length).toBeLessThanOrEqual(203);
    expect(facts.items[0].detail).not.toContain('\u0000');
    expect(facts.items.find((item) => item.label === 'Valid until')).toBeUndefined();
  });
});

describe('daysText', () => {
  const { daysText } = require('../src/services/resultPresenter');
  test.each([[41, '41 days left'], [1, '1 day left'], [0, 'expires today'], [-1, 'expired 1 day ago'], [-4208, 'expired 4208 days ago']])('%i gives "%s"', (days, text) => {
    expect(daysText(days)).toBe(text);
  });
});

describe('the header test (A17) and the cookie test (A19)', () => {
  const { createSecurityModule } = require('../src/modules/securityModule');
  const run = async (probe, finalUrl = 'https://site.test/') => {
    const mod = createSecurityModule({
      tls: async () => ({ connected: false, failure: 'refused', code: 'X' }),
      http: async () => ({ kind: 'not-listening', status: null, hops: 0 }),
      headers: async () => probe,
      zap: false, privacy: false,
      now: () => Date.parse('2026-06-01T00:00:00Z'),
    });
    const results = await mod.run({ scanId: 's', startUrl: new URL(finalUrl), finalUrl: new URL(finalUrl) });
    const row = (r, name) => ({ code: r.criterionCode, name, measured_value: r.measuredValue === undefined ? null : String(r.measuredValue), note: r.note || null, details: r.details });
    return { a17: presentResult(row(results[1], 'HTTP security headers')), a19: presentResult(row(results[2], 'Cookie security attributes')) };
  };
  const headers = { 'content-security-policy': ["script-src 'self' 'unsafe-inline'"], 'x-content-type-options': ['nosniff'] };

  test('A17 shows "N of 6 security headers found", the missing headers, the weak parts and the headers found', async () => {
    const { a17 } = await run({ kind: 'ok', status: 200, headers, cookies: [] });
    expect(a17.valueText).toBe('2 of 6 security headers found');
    const titles = a17.evidence.map((group) => group.title);
    expect(titles).toEqual([
      'Security headers that are missing or wrong',
      'Weak parts of the Content-Security-Policy (the check still counts as passed)',
      'Security headers that were found',
    ]);
    const missing = a17.evidence[0].items.map((item) => item.label);
    expect(missing).toEqual([
      'The page cannot be shown in a frame of another website',
      'Strict-Transport-Security (HSTS) tells browsers to use only HTTPS',
      'A Referrer-Policy limits what is sent to other websites',
      'A Permissions-Policy limits browser features',
    ]);
    expect(a17.evidence[1].items[0].detail).toContain('inline scripts');
    expect(a17.evidence[2].items.map((item) => item.label)).toEqual(['Content-Security-Policy', 'X-Content-Type-Options']);
    expect(a17.evidence[2].items[1].detail).toBe('nosniff');
  });

  test('A17 counts a found Referrer-Policy and Permissions-Policy in the value', async () => {
    const some = { ...headers, 'referrer-policy': ['no-referrer'], 'permissions-policy': ['camera=()'] };
    const { a17 } = await run({ kind: 'ok', status: 200, headers: some, cookies: [] });
    expect(a17.valueText).toBe('4 of 6 security headers found');
    expect(a17.evidence[0].items.map((item) => item.label)).toEqual([
      'The page cannot be shown in a frame of another website',
      'Strict-Transport-Security (HSTS) tells browsers to use only HTTPS',
    ]);
  });

  test('A17 with every header right shows only the headers that were found', async () => {
    const all = { 'content-security-policy': ["default-src 'self'"], 'x-frame-options': ['DENY'], 'strict-transport-security': ['max-age=31536000'], 'x-content-type-options': ['nosniff'], 'referrer-policy': ['no-referrer'], 'permissions-policy': ['camera=()'] };
    const { a17 } = await run({ kind: 'ok', status: 200, headers: all, cookies: [] });
    expect(a17.valueText).toBe('6 of 6 security headers found');
    expect(a17.evidence.map((group) => group.title)).toEqual(['Security headers that were found']);
  });

  test('A19 shows "N of M cookies have all three protections" and each weak cookie with what it misses', async () => {
    const { a19 } = await run({ kind: 'ok', status: 200, headers: {}, cookies: ['sid=1; Secure', 'theme=2; Secure; HttpOnly; SameSite=Lax', 'x=3; HttpOnly; SameSite=None'] });
    expect(a19.valueText).toBe('1 of 3 cookies have all three protections');
    expect(a19.evidence).toHaveLength(1);
    expect(a19.evidence[0].title).toBe('Cookies that miss a protection');
    expect(a19.evidence[0].items.map((item) => [item.label, item.detail])).toEqual([
      ['sid', 'Missing: HttpOnly, SameSite (Strict or Lax)'],
      ['x', 'Missing: Secure, SameSite (Strict or Lax)'],
    ]);
  });

  test('A19 uses the singular for one cookie, and shows no evidence when it is protected', async () => {
    const { a19 } = await run({ kind: 'ok', status: 200, headers: {}, cookies: ['sid=1; Secure; HttpOnly; SameSite=Lax'] });
    expect(a19.valueText).toBe('1 of 1 cookie has all three protections');
    expect(a19.evidence).toEqual([]);
  });

  test('A19 without cookies shows the note and no value', async () => {
    const { a19 } = await run({ kind: 'ok', status: 200, headers: {}, cookies: [] });
    expect(a19).toMatchObject({ valueText: null, note: 'The page sets no cookies in its answer, so there is nothing to check.', evidence: [], evidenceCount: 0 });
  });

  test('A17 and A19 that could not be measured show the reason and no evidence', async () => {
    const { a17, a19 } = await run({ kind: 'timeout' });
    for (const shown of [a17, a19]) expect(shown).toMatchObject({ valueText: null, note: 'Reading the headers and cookies took too long and was stopped.', evidence: [], evidenceCount: 0 });
  });

  test('texts from the website are cut and cleaned, and a cookie list is limited', () => {
    const cookies = Array.from({ length: 30 }, (v, i) => ({ name: `c${i}\u0000${'x'.repeat(300)}`, protected: false, problems: ['secure', 'bogus'] }));
    const shown = presentResult({
      code: 'A19', name: 'x', measured_value: '0',
      details: { source: 'cookies', measured: true, measurement: { unit: 'cookies', total: 30, cookies } },
    });
    expect(shown.evidence[0].items).toHaveLength(MAX_ITEMS);
    expect(shown.evidence[0].more).toBe(20);
    expect(shown.evidence[0].items[0].label.length).toBeLessThanOrEqual(93);
    expect(shown.evidence[0].items[0].label).not.toContain('\u0000');
    expect(shown.evidence[0].items[0].detail).toBe('Missing: Secure, bogus');
    const headersShown = presentResult({
      code: 'A17', name: 'x', measured_value: '0',
      details: { source: 'headers', measured: true, measurement: { unit: 'checks', total: 4, checks: {} }, headers: { 'content-security-policy': ['a\u0000'.repeat(500), 42], 'unknown-header': ['x'] } },
    });
    const found = headersShown.evidence.find((group) => group.title === 'Security headers that were found');
    expect(found.items).toHaveLength(1);
    expect(found.items[0].detail.length).toBeLessThanOrEqual(203);
    expect(found.items[0].detail).not.toContain('\u0000');
  });
});

// The scores on the status page.
describe('the score of a criterion', () => {
  test('a scored criterion shows "N of 5" and how the score was found', () => {
    const view = presentResult(row({ score: 4, details: { measured: true, scoring: { status: 'scored', basis: '95%' } } }));
    expect(view).toMatchObject({ score: 4, scoreText: '4 of 5', scoreNote: '95%' });
    const withContext = presentResult(row({ code: 'A13', score: 5, details: { scoring: { status: 'scored', basis: '120 ms (lab test, middle value of 3 runs)', context: 'For comparison, real visitors (last 28 days, Google): 650 ms.' } } }));
    expect(withContext.scoreNote).toBe('120 ms (lab test, middle value of 3 runs). For comparison, real visitors (last 28 days, Google): 650 ms.');
  });

  test('a score of 0 is shown as a score, not as "not scored"', () => {
    expect(presentResult(row({ score: 0, details: { scoring: { status: 'scored', basis: '0%' } } })).scoreText).toBe('0 of 5');
  });

  test('a criterion with nothing to check says "Not applicable" and why', () => {
    const view = presentResult(row({ score: null, details: { scoring: { status: 'not-applicable', reason: 'The page sets no cookies.' } } }));
    expect(view).toMatchObject({ score: null, scoreText: 'Not applicable', scoreNote: 'The page sets no cookies.' });
  });

  test('a criterion that could not be measured says "Not measured" and why', () => {
    const view = presentResult(row({ score: null, details: { scoring: { status: 'not-measured', reason: 'Lighthouse failed.' } } }));
    expect(view).toMatchObject({ scoreText: 'Not measured', scoreNote: 'Lighthouse failed.' });
  });

  test('an old result without scoring information says "Not scored"', () => {
    expect(presentResult(row({ score: null, details: null }))).toMatchObject({ score: null, scoreText: 'Not scored', scoreNote: '' });
  });

  test('a wrong score from the database is not shown', () => {
    expect(presentResult(row({ score: 9 })).scoreText).toBe('Not scored');
  });

  test('the text of the reason is cut and cleaned', () => {
    const view = presentResult(row({ score: null, details: { scoring: { status: 'not-measured', reason: `bad\u0000${'x'.repeat(600)}` } } }));
    expect(view.scoreNote).not.toContain('\u0000');
    expect(view.scoreNote.length).toBeLessThanOrEqual(303);
  });
});

describe('the summary of the scores', () => {
  const scoreRows = (scores) => scores.map((score, index) => ({ code: `A${index + 1}`, score }));

  test('overall score, rating and the four areas', () => {
    const summary = presentSummary(scoreRows([5, 5, 5, 5, 5, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2]));
    expect(summary).toMatchObject({ overallText: '3.50', overallRating: 'Good', hasScore: true });
    expect(summary.areas.map((area) => [area.dimension, area.scoreText, area.rating, area.scoredText])).toEqual([
      ['Accessibility', '5.00', 'Excellent', '5 of 5'],
      ['Usability', '4.00', 'Good', '5 of 5'],
      ['Performance', '3.00', 'Acceptable', '5 of 5'],
      ['Security', '2.00', 'Needs Improvement', '5 of 5'],
    ]);
  });

  test('criteria without a score are named, and an area with nothing scored says so', () => {
    const summary = presentSummary(scoreRows([5, 5, null, 5, 5, null, null, null, null, null, 3, 3, 3, 3, 3, 2, 2, 2, null, null]));
    expect(summary.areas[0]).toMatchObject({ scoreText: '5.00', scoredText: '4 of 5', notScored: ['A3'] });
    expect(summary.areas[1]).toMatchObject({ scoreText: 'Not scored', rating: '', scoredText: '0 of 5' });
    expect(summary.areas[3]).toMatchObject({ scoredText: '3 of 5', notScored: ['A19', 'A20'] });
    expect(summary.overallText).toBe('3.33');
  });

  test('no saved results means no score', () => {
    expect(presentSummary([])).toMatchObject({ overallText: 'Not scored', overallRating: '', hasScore: false });
    expect(presentSummary(undefined).areas).toHaveLength(4);
  });
});