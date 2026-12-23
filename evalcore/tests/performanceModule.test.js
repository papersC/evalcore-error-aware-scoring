// Tests for the Performance module (no Chrome and no real Lighthouse needed).
const { createPerformanceModule, buildResults, buildUnmeasuredResults, AUDITS_BY_CRITERION, CRITERIA, PERFORMANCE_TOTAL_TIMEOUT_MS } = require('../src/modules/performanceModule');
const { assertValidModule, assertValidResults } = require('../src/modules/moduleContract');
const { getModules, getPlaceholderModules } = require('../src/modules');
const { REPEAT } = require('../src/modules/lighthouseRepeat');
const { DEFAULT_AUDIT_IDS, TOTAL_TIMEOUT_MS } = require('../src/browser/lighthouseRunner');
const { INP_LAB } = require('../src/browser/inpLab');
const { MOBILE_LAYOUT } = require('../src/browser/mobileLayout');
const { parseArgs, formatResultsText, describeValue } = require('../src/browser/checkPerformance');
const { UserError } = require('../src/services/errors');

const audit = (id, extra = {}) => ({ id, title: id, scoreDisplayMode: 'numeric', score: 0.9, numericValue: 100, ...extra });

// A result of runLighthouse() with all the audits that we ask for.
const summary = (overrides = {}) => ({
  source: 'lighthouse',
  lighthouseVersion: '13.5.0',
  formFactor: 'mobile',
  throttling: 'simulate',
  requestedUrl: 'https://www.example.com/page',
  finalUrl: 'https://www.example.com/page',
  fetchTime: '2026-10-17T10:00:00.000Z',
  warnings: ['The page loaded too slowly to finish within the time limit. Results may be incomplete.'],
  timing: { totalMs: 8000, gatherMs: 7000, navigateMs: 3000, auditMs: 500, slowest: [{ name: 'lh:driver:navigate', ms: 3000 }] },
  audits: {
    ...Object.fromEntries(DEFAULT_AUDIT_IDS.map((id) => [id, audit(id)])),
    'largest-contentful-paint': audit('largest-contentful-paint', { numericValue: 2345.4 }),
    'cumulative-layout-shift': audit('cumulative-layout-shift', { numericValue: 0.04321 }),
    'total-byte-weight': audit('total-byte-weight', { numericValue: 1234567.4 }),
    'resource-summary': audit('resource-summary', {
      numericValue: undefined,
      details: { items: [
        { resourceType: 'total', requestCount: 30, transferSize: 1200000 },
        { resourceType: 'image', requestCount: 12, transferSize: 900000 },
        { resourceType: 'script', requestCount: 10, transferSize: 200000 },
        { resourceType: 'document', requestCount: 1, transferSize: 50000 },
      ] },
    }),
    'image-delivery-insight': audit('image-delivery-insight', { numericValue: undefined, details: { items: [{ wastedBytes: 300000 }, { wastedBytes: 100000 }], debugData: { wastedBytes: 450000 } } }),
    'image-size-responsive': audit('image-size-responsive', { numericValue: undefined, details: { items: [{}, {}] } }),
    'unsized-images': audit('unsized-images', { numericValue: undefined, details: { items: [{}] } }),
  },
  missing: [],
  ...overrides,
});

// A result of runInpLab() (the INP test with several runs).
const inpResult = (overrides = {}) => ({
  source: 'event-timing',
  formFactor: 'mobile',
  cpuSlowdown: 4,
  inpMs: 456,
  lowerBound: false,
  belowFloor: false,
  interactionCount: 10,
  delivered: 12,
  applicable: true,
  runCount: 3,
  runs: [
    { inpMs: 352, lowerBound: false, stopped: null },
    { inpMs: 456, lowerBound: false, stopped: null },
    { inpMs: 560, lowerBound: false, stopped: null },
  ],
  stopped: null,
  note: null,
  slowest: [{ kind: 'button', action: 'tap', tag: 'button', label: 'Open menu', durationMs: 456, inputDelayMs: 110, processingMs: 290, presentationMs: 56 }],
  blocked: { navigations: 4, writes: 20 },
  ...overrides,
});

// The real visitor data of Google (see src/services/cruxClient.js): found, and not available.
const fieldResult = (overrides = {}) => ({
  available: true,
  level: 'page',
  formFactor: 'PHONE',
  p75Ms: 109,
  good: 0.8123,
  needsImprovement: 0.1432,
  poor: 0.0445,
  periodFirst: '2026-09-12',
  periodLast: '2026-10-09',
  ...overrides,
});
const noField = { available: false, reason: 'no-key', message: 'No Google key is set (CRUX_API_KEY), so the real visitor data was not asked for.' };

// A result of runMobileLayout() (the mobile layout test): all five checks passed.
const layoutWidths = [320, 412, 768].map((width) => ({ width, layoutWidth: width, scrollWidth: width, overflowPx: 0, scrollsSideways: false, clipsSideways: false, culprits: [], truncated: false }));
const mobileResult = (overrides = {}) => ({
  source: 'mobile-layout',
  measured: true,
  stopped: null,
  note: null,
  hasContent: true,
  mainWidth: 412,
  viewport: { present: true, content: 'width=device-width, initial-scale=1', width: 'device-width', initialScale: 1, maximumScale: null, userScalable: null },
  widths: layoutWidths,
  tap: { found: 12, considered: 10, violations: 0, belowComfortable: 2, exempt: { inline: 1, browser: 1, spacing: 0 }, truncated: false, examples: [] },
  text: { characters: 4000, smallCharacters: 100, truncated: false },
  checks: {
    viewport: { passed: true, reason: null, content: 'width=device-width, initial-scale=1', width: 'device-width' },
    zoom: { passed: true, reason: null, userScalable: null, maximumScale: null },
    reflow: { passed: true, widthsWithSidewaysScrolling: [] },
    tap: { passed: true, applicable: true, minPx: 24 },
    text: { passed: true, applicable: true, smallShare: 0.025, minPx: 12, maxSmallShare: 0.4 },
  },
  passed: 5,
  total: 5,
  ...overrides,
});
// The same, with some checks not passed.
const mobileWith = (failedChecks) => {
  const base = mobileResult();
  for (const name of failedChecks) base.checks[name] = { ...base.checks[name], passed: false };
  return { ...base, passed: 5 - failedChecks.length };
};

// buildResults() with the mobile layout test already included (a test that has no mobile result calls buildResults() itself).
const build = (summaryValue, inpValue, lighthouseError, fieldValue, mobileValue = mobileResult()) => buildResults(summaryValue, inpValue, lighthouseError, fieldValue, mobileValue);

const without = (...ids) => {
  const all = summary();
  for (const id of ids) delete all.audits[id];
  return all;
};

const context = { scanId: 's1', startUrl: new URL('https://example.com/'), finalUrl: new URL('https://www.example.com/page') };
const fakeModule = (extra = {}) => createPerformanceModule({ withPage: async (url, work) => work({ page: {} }), lighthouse: async () => summary(), inp: async () => inpResult(), field: async () => noField, mobile: async () => mobileResult(), ...extra });

describe('the audit list', () => {
  test('covers the criteria A11 to A15, each once', () => {
    expect(CRITERIA).toEqual(['A11', 'A12', 'A13', 'A14', 'A15']);
    expect(Object.keys(AUDITS_BY_CRITERION)).toEqual(CRITERIA);
  });

  test('every audit that we ask Lighthouse for belongs to exactly one criterion, and no other audit is listed', () => {
    const listed = Object.values(AUDITS_BY_CRITERION).flat();
    expect(new Set(listed).size).toBe(listed.length);
    expect([...listed].sort()).toEqual([...DEFAULT_AUDIT_IDS].sort());
  });

  test('every criterion has at least one audit', () => {
    for (const code of CRITERIA) expect(AUDITS_BY_CRITERION[code].length).toBeGreaterThan(0);
  });
});

describe('buildResults', () => {
  const results = build(summary(), inpResult());
  const byCode = Object.fromEntries(results.map((r) => [r.criterionCode, r]));

  test('returns A11 to A15 in order', () => {
    expect(results.map((r) => r.criterionCode)).toEqual(['A11', 'A12', 'A13', 'A14', 'A15']);
  });

  test('every result says where it comes from and that it was measured (A13 from our INP test, A14 from our mobile layout test)', () => {
    const sources = { A11: 'lighthouse', A12: 'lighthouse', A13: 'event-timing', A14: 'mobile-layout', A15: 'lighthouse' };
    for (const result of results) expect(result.details).toMatchObject({ source: sources[result.criterionCode], measured: true });
  });

  test('every result keeps the audits of its own criterion, and only those', () => {
    for (const code of CRITERIA) expect(Object.keys(byCode[code].details.audits).sort()).toEqual([...AUDITS_BY_CRITERION[code]].sort());
    expect(byCode.A11.details.audits['largest-contentful-paint'].numericValue).toBe(2345.4);
    expect(byCode.A12.details.audits['largest-contentful-paint']).toBeUndefined();
  });

  test('every Lighthouse result keeps how and when the test was run, with the warnings and the timing', () => {
    for (const result of results.filter((r) => r.criterionCode !== 'A13' && r.criterionCode !== 'A14')) {
      expect(result.details.run).toMatchObject({ lighthouseVersion: '13.5.0', formFactor: 'mobile', throttling: 'simulate', finalUrl: 'https://www.example.com/page' });
      expect(result.details.run.warnings).toHaveLength(1);
      expect(result.details.run.timing.gatherMs).toBe(7000);
    }
  });

  test('A11 and A12 have a measured value, with its unit', () => {
    expect(byCode.A11.measuredValue).toBe(2.345);
    expect(byCode.A11.details.measurement).toMatchObject({ unit: 'seconds', metric: 'largest-contentful-paint', valueMs: 2345, formFactor: 'mobile', throttling: 'simulate', lab: true });
    expect(byCode.A12.measuredValue).toBe(0.0432);
    expect(byCode.A12.details.measurement).toMatchObject({ unit: 'score', metric: 'cumulative-layout-shift', lab: true });
  });

  test('A13 has the INP in milliseconds from our own test, with the runs and the slowest interactions', () => {
    expect(byCode.A13.measuredValue).toBe(456);
    expect(byCode.A13.details.measurement).toMatchObject({ unit: 'milliseconds', metric: 'inp', source: 'lab', lab: true, valueMs: 456, runCount: 3, runsMs: [352, 456, 560], reliable: true });
    expect(byCode.A13.details.inp).toMatchObject({ runCount: 3, stopped: null, interactionCount: 10, blocked: { navigations: 4, writes: 20 } });
    expect(byCode.A13.details.inp.runs).toHaveLength(3);
    expect(byCode.A13.details.inp.slowest[0].label).toBe('Open menu');
    expect(byCode.A13.note).toBeUndefined();
  });

  test('A13 keeps the Lighthouse lab values that come closest as background', () => {
    expect(Object.keys(byCode.A13.details.audits).sort()).toEqual([...AUDITS_BY_CRITERION.A13].sort());
    expect(byCode.A13.details.missing).toEqual([]);
  });

  test('A15 is the size of the page in megabytes, with the facts about the images next to it, and no result has a score', () => {
    expect(byCode.A15.measuredValue).toBe(1.235);
    expect(byCode.A15.details.measurement).toEqual({
      unit: 'megabytes', metric: 'total-byte-weight', applicable: true, valueBytes: 1234567, requests: 30,
      byType: { image: { requests: 12, bytes: 900000 }, script: { requests: 10, bytes: 200000 }, document: { requests: 1, bytes: 50000 } },
      images: {
        bytes: 900000, requests: 12, shareOfPage: 0.75, possibleSavingBytes: 450000, possibleSavingShareOfImages: 0.5,
        toImprove: { count: 2, atLeast: false }, lowResolution: { count: 2, atLeast: false }, withoutSize: { count: 1, atLeast: false },
      },
      formFactor: 'mobile', throttling: 'simulate', lab: true,
    });
    expect(byCode.A15.details).toMatchObject({ source: 'lighthouse', measured: true });
    expect(Object.keys(byCode.A15.details.audits).sort()).toEqual([...AUDITS_BY_CRITERION.A15].sort());
    for (const result of results) expect(result.score).toBeUndefined();
  });

  test('A14 is the number of mobile checks that passed, with the unit, the checks and the counts behind them', () => {
    expect(byCode.A14.measuredValue).toBe(5);
    expect(byCode.A14.details.measurement).toEqual({
      unit: 'checks', metric: 'mobile-layout', source: 'lab', applicable: true, lab: true, formFactor: 'mobile', passed: 5, total: 5, widths: [320, 412, 768],
      checks: { viewport: true, zoom: true, reflow: true, tap: true, text: true },
    });
    expect(byCode.A14.details.layout).toMatchObject({ mainWidth: 412, tap: { considered: 10, violations: 0 }, text: { characters: 4000 } });
    expect(byCode.A14.details.layout.widths).toHaveLength(3);
    expect(byCode.A14.note).toBeUndefined();
  });

  test('A14 keeps the Lighthouse viewport audit as background', () => {
    expect(Object.keys(byCode.A14.details.audits)).toEqual(['viewport-insight']);
    expect(byCode.A14.details.missing).toEqual([]);
  });

  test('the slow-page warning of Lighthouse becomes a note on A11, A12 and A15 only', () => {
    expect(byCode.A11.note).toBe('Lighthouse reported that the page loaded very slowly, so this value may be incomplete.');
    expect(byCode.A12.note).toBe(byCode.A11.note);
    expect(byCode.A15.note).toBe(byCode.A11.note);
    for (const code of ['A13', 'A14']) expect(byCode[code].note).toBeUndefined();
    const quiet = Object.fromEntries(build(summary({ warnings: [] }), inpResult()).map((r) => [r.criterionCode, r]));
    expect(quiet.A11.note).toBeUndefined();
  });

  test('the results are valid for the orchestrator and can be saved as JSON', () => {
    const mod = fakeModule();
    expect(() => assertValidResults(mod, results)).not.toThrow();
    expect(JSON.parse(JSON.stringify(results))).toEqual(results);
  });

  test('a missing audit is listed for its own criterion only, and the criterion is still measured', () => {
    const partial = Object.fromEntries(build(without('long-tasks'), inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A13.details).toMatchObject({ measured: true, missing: ['long-tasks'], failedAudits: [] });
    expect(partial.A11.details.missing).toEqual([]);
    expect(partial.A15.details.measured).toBe(true);
  });

  test('an audit that Lighthouse could not run is listed as failed, and the criterion is still measured', () => {
    const broken = summary();
    broken.audits['viewport-insight'] = audit('viewport-insight', { score: null, scoreDisplayMode: 'error', errorMessage: 'broken' });
    broken.audits['unsized-images'] = audit('unsized-images', { score: null, scoreDisplayMode: 'error', errorMessage: 'broken' });
    const partial = Object.fromEntries(build(broken, inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A15.details).toMatchObject({ measured: true, failedAudits: ['unsized-images'] });
    // A14 has its own value from the mobile layout test, so a broken Lighthouse audit is only listed.
    expect(partial.A14.details).toMatchObject({ measured: true, failedAudits: ['viewport-insight'] });
  });

  test('a criterion without any usable audit says "could not be measured", and the other criteria keep their results', () => {
    const partial = Object.fromEntries(build(without(...AUDITS_BY_CRITERION.A15), inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A15.details).toMatchObject({ source: 'lighthouse', measured: false });
    expect(partial.A15.note).toBe('The size of the page and its images could not be measured.');
    expect(partial.A15.details.reason).toBe(partial.A15.note);
    for (const code of ['A11', 'A12', 'A13', 'A14']) expect(partial[code].details.measured).toBe(true);
  });

  test('A14 does not depend on the Lighthouse audit: without it, it still has its value', () => {
    const partial = Object.fromEntries(build(without('viewport-insight'), inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A14.measuredValue).toBe(5);
    expect(partial.A14.details).toMatchObject({ measured: true, missing: ['viewport-insight'] });
  });

  test('A13 does not depend on the Lighthouse audits: without any of them, it still has the INP', () => {
    const partial = Object.fromEntries(build(without('total-blocking-time', 'interactive', 'long-tasks'), inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A13.measuredValue).toBe(456);
    expect(partial.A13.details).toMatchObject({ measured: true, missing: ['total-blocking-time', 'interactive', 'long-tasks'] });
  });

  test('A12 without its main audit says so, even if its other audits are there', () => {
    const partial = Object.fromEntries(build(without('cumulative-layout-shift'), inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A12.measuredValue).toBeUndefined();
    expect(partial.A12.note).toBe('The Cumulative Layout Shift could not be measured on this page.');
    expect(partial.A12.details).toMatchObject({ measured: false, reason: partial.A12.note, missing: ['cumulative-layout-shift'] });
    expect(partial.A11.measuredValue).toBe(2.345);
  });

  test('A11 whose main audit failed is not measured, and A12 keeps its value', () => {
    const broken = summary();
    broken.audits['largest-contentful-paint'] = audit('largest-contentful-paint', { score: null, scoreDisplayMode: 'error', errorMessage: 'NO_LCP', numericValue: undefined });
    const partial = Object.fromEntries(build(broken, inpResult()).map((r) => [r.criterionCode, r]));
    expect(partial.A11.measuredValue).toBeUndefined();
    expect(partial.A11.note).toBe('The Largest Contentful Paint could not be measured on this page.');
    expect(partial.A11.details).toMatchObject({ measured: false, failedAudits: ['largest-contentful-paint'] });
    expect(partial.A12.measuredValue).toBe(0.0432);
    expect(() => assertValidResults(fakeModule(), Object.values(partial))).not.toThrow();
  });

  test('a frozen page gives A13 as "or more", with the note', () => {
    const frozen = Object.fromEntries(build(summary(), inpResult({ inpMs: 5000, lowerBound: true, stopped: 'hung', runCount: 1, runs: [{ inpMs: 5000, lowerBound: true, stopped: 'hung' }] })).map((r) => [r.criterionCode, r]));
    expect(frozen.A13.measuredValue).toBe(5000);
    expect(frozen.A13.details.measurement.lowerBound).toBe(true);
    expect(frozen.A13.details.inp.stopped).toBe('hung');
    expect(frozen.A13.note).toBe('The page did not show the next picture within 5000 ms after a tap, so the INP is 5000 ms or more.');
  });

  test('an INP that rests on very little is kept, with the note', () => {
    const little = build(summary(), inpResult({ interactionCount: 1 }))[2];
    expect(little.measuredValue).toBe(456);
    expect(little.details.measurement.reliable).toBe(false);
    expect(little.note).toContain('Only 1 interaction');
  });

  test('an INP test that could not measure gives "could not be measured" for A13 only, with its reason', () => {
    const stalled = inpResult({ inpMs: null, stopped: 'stalled', note: 'The page was too busy for the tool to get an element ready, so the INP could not be measured.', runCount: 1, runs: [{ inpMs: null, stopped: 'stalled' }] });
    const partial = Object.fromEntries(build(summary(), stalled).map((r) => [r.criterionCode, r]));
    expect(partial.A13.measuredValue).toBeUndefined();
    expect(partial.A13.note).toBe(stalled.note);
    expect(partial.A13.details).toMatchObject({ source: 'event-timing', measured: false, reason: stalled.note, applicable: true });
    expect(partial.A13.details.inp.stopped).toBe('stalled');
    for (const code of ['A11', 'A12', 'A14', 'A15']) expect(partial[code].details.measured).toBe(true);
  });

  test('a page with nothing to use is marked "not applicable", so the Scoring Engine can decide what that means', () => {
    const none = inpResult({ inpMs: null, applicable: false, runCount: 1, runs: [{ inpMs: null, stopped: null }], note: 'The page has no buttons, links or fields that can be used safely, so the INP could not be measured.' });
    const result = build(summary(), none)[2];
    expect(result.details).toMatchObject({ measured: false, applicable: false });
    expect(result.measuredValue).toBeUndefined();
  });

  test('an INP test that did not run gives "could not be measured" for A13', () => {
    const result = build(summary(), null)[2];
    expect(result.note).toBe('The INP test did not run.');
    expect(result.details).toMatchObject({ source: 'event-timing', measured: false, applicable: true });
    expect(result.details.inp).toBeUndefined();
  });

  test('without Lighthouse, A11, A12 and A15 say why, and A13 and A14 still have their own values', () => {
    const results = build(null, inpResult(), 'The performance test took too long and was stopped.');
    const byCodeNo = Object.fromEntries(results.map((r) => [r.criterionCode, r]));
    expect(byCodeNo.A14.measuredValue).toBe(5);
    expect(byCodeNo.A14.details.audits).toBeUndefined();
    for (const code of ['A11', 'A12', 'A15']) {
      expect(byCodeNo[code].note).toBe('The performance test took too long and was stopped.');
      expect(byCodeNo[code].details).toEqual({ source: 'lighthouse', measured: false, reason: 'The performance test took too long and was stopped.' });
    }
    expect(byCodeNo.A13.measuredValue).toBe(456);
    expect(byCodeNo.A13.details.audits).toBeUndefined();
    expect(() => assertValidResults(fakeModule(), results)).not.toThrow();
  });

  test('a summary without warnings, timing or audits does not break the module', () => {
    const bare = buildResults({ source: 'lighthouse' }, null);
    expect(bare.map((r) => r.details.measured)).toEqual([false, false, false, false, false]);
    const some = buildResults({ audits: { 'total-byte-weight': audit('total-byte-weight') } }, null);
    expect(some[4].details.measured).toBe(true);
    expect(some[4].details.run).toMatchObject({ warnings: [], timing: null, lighthouseVersion: '' });
  });
});

describe('A14 with the mobile layout test', () => {
  const a14 = (mobile, lighthouse = summary()) => build(lighthouse, inpResult(), null, noField, mobile)[3];

  test('names the checks that did not pass in the note, and the value is the number that passed', () => {
    const result = a14(mobileWith(['tap', 'text']));
    expect(result.measuredValue).toBe(3);
    expect(result.note).toBe('Not passed: size of buttons and links, size of the text.');
    expect(result.details.measurement).toMatchObject({ passed: 3, total: 5, checks: { viewport: true, zoom: true, reflow: true, tap: false, text: false } });
  });

  test('0 checks passed is a real value', () => {
    const result = a14(mobileWith(['viewport', 'zoom', 'reflow', 'tap', 'text']));
    expect(result.measuredValue).toBe(0);
    expect(result.details.measured).toBe(true);
    expect(result.note).toBe('Not passed: viewport setting, zooming allowed, no sideways scrolling, size of buttons and links, size of the text.');
  });

  test('a test that measured nothing gives "could not be measured" for A14 only, with its reason', () => {
    const failed = { source: 'mobile-layout', measured: false, stopped: 'error', note: 'The page could not be loaded again for the mobile layout test.' };
    const results = build(summary(), inpResult(), null, noField, failed);
    expect(results[3].measuredValue).toBeUndefined();
    expect(results[3].note).toBe(failed.note);
    expect(results[3].details).toMatchObject({ source: 'mobile-layout', measured: false, reason: failed.note, applicable: true });
    expect(Object.keys(results[3].details.audits)).toEqual(['viewport-insight']);
    for (const index of [0, 1, 2, 4]) expect(results[index].details.measured).toBe(true);
  });

  test('a page without content is marked "not applicable"', () => {
    const empty = { source: 'mobile-layout', measured: false, stopped: null, applicable: false, note: 'The page did not show any content, so its mobile layout could not be measured.' };
    expect(a14(empty).details).toMatchObject({ measured: false, applicable: false });
  });

  test('a test that did not run says so', () => {
    const result = buildResults(summary(), inpResult(), null, noField, null)[3];
    expect(result.note).toBe('The mobile layout test did not run.');
    expect(result.details).toMatchObject({ source: 'mobile-layout', measured: false, applicable: true });
  });

  test('works without Lighthouse', () => {
    const result = a14(mobileResult(), null);
    expect(result.measuredValue).toBe(5);
    expect(result.details.audits).toBeUndefined();
  });

  test('a result that is not valid is not used', () => {
    for (const bad of [{ measured: true }, { measured: true, checks: null }, { measured: false }, null]) {
      expect(a14(bad).measuredValue).toBeUndefined();
    }
  });

  test('the results are valid for the orchestrator and can be saved as JSON and stay small', () => {
    const results = build(summary(), inpResult(), null, noField, mobileWith(['reflow']));
    expect(() => assertValidResults(fakeModule(), results)).not.toThrow();
    expect(JSON.parse(JSON.stringify(results))).toEqual(results);
  });

  test('the other criteria do not change because of A14', () => {
    const a = build(summary(), inpResult(), null, noField, mobileResult());
    const b = build(summary(), inpResult(), null, noField, mobileWith(['tap']));
    for (const index of [0, 1, 2, 4]) expect(a[index]).toEqual(b[index]);
  });
});

describe('A13 with the real visitor data (the lab value is the measured value, the real value is kept for comparison)', () => {
  const a13 = (field, inp = inpResult(), lighthouse = summary()) => build(lighthouse, inp, null, field)[2];

  test('the lab value is the measured value, and the real visitor value is kept next to it', () => {
    const result = a13(fieldResult());
    expect(result.measuredValue).toBe(456);
    expect(result.note).toBeUndefined();
    expect(result.details).toMatchObject({ source: 'event-timing', measured: true });
    expect(result.details.measurement).toMatchObject({ unit: 'milliseconds', metric: 'inp', source: 'lab', lab: true, valueMs: 456, runCount: 3, runsMs: [352, 456, 560], reliable: true });
    expect(result.details.realVisitors).toMatchObject({ unit: 'milliseconds', metric: 'inp', source: 'field', lab: false, valueMs: 109, percentile: 75, level: 'page', formFactor: 'mobile', reliable: true, periodFirst: '2026-09-12', periodLast: '2026-10-09', note: null });
    expect(result.details.field).toEqual({ available: true, level: 'page', formFactor: 'PHONE', p75Ms: 109, good: 0.8123, needsImprovement: 0.1432, poor: 0.0445, periodFirst: '2026-09-12', periodLast: '2026-10-09' });
    expect(result.details.inp).toMatchObject({ runCount: 3, interactionCount: 10 });
    expect(result.details.lab).toBeUndefined();
    expect(Object.keys(result.details.audits).sort()).toEqual([...AUDITS_BY_CRITERION.A13].sort());
  });

  test('a fix shows at the next scan: the value follows the lab test even when the real data still shows the old state', () => {
    const afterFix = inpResult({ inpMs: 120, runs: [{ inpMs: 110, lowerBound: false, stopped: null }, { inpMs: 120, lowerBound: false, stopped: null }, { inpMs: 130, lowerBound: false, stopped: null }] });
    const result = a13(fieldResult({ p75Ms: 650 }), afterFix);
    expect(result.measuredValue).toBe(120);
    expect(result.details.realVisitors.valueMs).toBe(650);
  });

  test('data of the whole site is kept too, with its note, and does not change the value', () => {
    const result = a13(fieldResult({ level: 'site' }));
    expect(result.measuredValue).toBe(456);
    expect(result.details.realVisitors.level).toBe('site');
    expect(result.details.realVisitors.note).toBe('This is the INP of real visitors of the whole site, because Google has no data for this exact page.');
    expect(result.note).toBeUndefined();
  });

  test('the desktop data says desktop', () => {
    expect(a13(fieldResult({ formFactor: 'DESKTOP' })).details.realVisitors.formFactor).toBe('desktop');
  });

  test('without real visitor data, the lab value is the measured value, and the reason is kept', () => {
    const result = a13(noField);
    expect(result.measuredValue).toBe(456);
    expect(result.details).toMatchObject({ source: 'event-timing', measured: true });
    expect(result.details.measurement).toMatchObject({ source: 'lab', lab: true, valueMs: 456 });
    expect(result.details.field).toEqual({ available: false, reason: 'no-key', message: noField.message });
    expect(result.details.realVisitors).toBeUndefined();
    expect(result.details.lab).toBeUndefined();
  });

  test('a frozen lab page is still the value ("or more"), and the real value stays visible', () => {
    const frozen = inpResult({ inpMs: 5000, lowerBound: true, stopped: 'hung', runCount: 1, runs: [{ inpMs: 5000, lowerBound: true, stopped: 'hung' }] });
    const result = a13(fieldResult(), frozen);
    expect(result.measuredValue).toBe(5000);
    expect(result.details.measurement).toMatchObject({ source: 'lab', valueMs: 5000, lowerBound: true });
    expect(result.details.realVisitors.valueMs).toBe(109);
    expect(result.note).toContain('5000 ms or more');
  });

  test('only when the lab test measured nothing, the real value is the fallback, and the lab reason is kept', () => {
    const none = inpResult({ inpMs: null, applicable: false, note: 'The page has no buttons, links or fields that can be used safely, so the INP could not be measured.' });
    const result = a13(fieldResult(), none);
    expect(result.measuredValue).toBe(109);
    expect(result.details).toMatchObject({ source: 'crux', measured: true });
    expect(result.details.measurement).toMatchObject({ source: 'field', valueMs: 109 });
    expect(result.details.lab).toEqual({ measured: false, applicable: false, reason: none.note });
    const didNotRun = a13(fieldResult(), null);
    expect(didNotRun.measuredValue).toBe(109);
    expect(didNotRun.details.lab).toEqual({ measured: false, applicable: true, reason: 'The INP test did not run.' });
    expect(didNotRun.details.inp).toBeUndefined();
  });

  test('the lab value works without Lighthouse too', () => {
    const result = a13(fieldResult(), inpResult(), null);
    expect(result.measuredValue).toBe(456);
    expect(result.details.audits).toBeUndefined();
  });

  test('when both the lab test and the real data are missing, A13 says why for both', () => {
    const none = inpResult({ inpMs: null, stopped: 'stalled', note: 'The INP test did not finish in time.' });
    const result = a13({ available: false, reason: 'no-data', message: 'Google has no real visitor data for the INP of this page or site (too few visitors).' }, none);
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('The INP test did not finish in time.');
    expect(result.details).toMatchObject({ measured: false, field: { available: false, reason: 'no-data' } });
  });

  test('a real value that is not a usable number is ignored, and the lab value is used', () => {
    for (const bad of [fieldResult({ p75Ms: null }), fieldResult({ p75Ms: -1 }), fieldResult({ p75Ms: NaN }), { available: true }, { available: false }]) {
      expect(a13(bad).measuredValue).toBe(456);
    }
  });

  test('only fixed fields of the real data are kept (nothing else that a caller adds)', () => {
    const result = a13(fieldResult({ secret: 'x', url: 'https://x.example/?token=1' }));
    expect(JSON.stringify(result)).not.toContain('token');
    expect(JSON.stringify(result)).not.toContain('"secret"');
  });

  test('of a reason for "not available", only the reason and the fixed text are kept', () => {
    const result = a13({ ...noField, status: 500, url: 'https://x.example/?token=1', secret: 'x' });
    expect(result.details.field).toEqual({ available: false, reason: 'no-key', message: noField.message });
    expect(JSON.stringify(result)).not.toContain('token');
  });

  test('the results are valid for the orchestrator and can be saved as JSON', () => {
    const results = build(summary(), inpResult(), null, fieldResult());
    expect(() => assertValidResults(fakeModule(), results)).not.toThrow();
    expect(JSON.parse(JSON.stringify(results))).toEqual(results);
  });

  test('A11, A12, A14 and A15 do not change because of the real data', () => {
    const withField = build(summary(), inpResult(), null, fieldResult());
    const without = build(summary(), inpResult(), null, noField);
    for (const index of [0, 1, 3, 4]) expect(withField[index]).toEqual(without[index]);
  });
});

describe('buildUnmeasuredResults', () => {
  test('gives all five criteria the reason', () => {
    const results = buildUnmeasuredResults('We could not load this page for the performance test.');
    expect(results.map((r) => r.criterionCode)).toEqual(['A11', 'A12', 'A13', 'A14', 'A15']);
    for (const result of results) {
      expect(result.note).toBe('We could not load this page for the performance test.');
      const source = { A13: 'event-timing', A14: 'mobile-layout' }[result.criterionCode] || 'lighthouse';
      expect(result.details).toEqual({ source, measured: false, reason: 'We could not load this page for the performance test.' });
      expect(result.measuredValue).toBeUndefined();
    }
    expect(() => assertValidResults(fakeModule(), results)).not.toThrow();
  });
});

describe('the module', () => {
  test('follows the rules of a module', () => {
    const mod = fakeModule();
    expect(() => assertValidModule(mod)).not.toThrow();
    expect(mod).toMatchObject({ name: 'Performance', dimension: 'Performance', criteria: ['A11', 'A12', 'A13', 'A14', 'A15'] });
    expect(mod.placeholder).toBeUndefined();
  });

  test('opens the final address with the longer time limit, runs Lighthouse first and the INP test second, on the same page', async () => {
    const calls = [];
    const page = { fake: 'page' };
    const mod = createPerformanceModule({
      withPage: async (url, work, options) => {
        calls.push({ name: 'open', url, options });
        return work({ page });
      },
      lighthouse: async (givenPage, url, options) => {
        calls.push({ name: 'lighthouse', page: givenPage, url, options });
        return summary();
      },
      mobile: async (givenPage, url, options) => {
        calls.push({ name: 'mobile', page: givenPage, url, options });
        return mobileResult();
      },
      inp: async (givenPage, url, options) => {
        calls.push({ name: 'inp', page: givenPage, url, options });
        return inpResult();
      },
      field: async () => noField,
    });
    const results = await mod.run(context);
    expect(calls.map((c) => c.name)).toEqual(['open', 'lighthouse', 'lighthouse', 'lighthouse', 'mobile', 'inp']);
    expect(calls[0].url).toBe('https://www.example.com/page');
    expect(calls[0].options).toEqual({ totalTimeoutMs: PERFORMANCE_TOTAL_TIMEOUT_MS });
    expect(calls[1].page).toBe(page);
    expect(calls[1].url).toBe('https://www.example.com/page');
    expect(calls[1].options).toEqual({ formFactor: 'mobile' });
    // the extra Lighthouse runs: same page, same setting, and a time limit that cannot be longer than what is left of the budget
    for (const extra of [calls[2], calls[3]]) {
      expect(extra.page).toBe(page);
      expect(extra.url).toBe('https://www.example.com/page');
      expect(extra.options.formFactor).toBe('mobile');
      expect(extra.options.limits.timeoutMs).toBeLessThanOrEqual(REPEAT.extraBudgetMs);
    }
    expect(calls[4].page).toBe(page);
    expect(calls[4].url).toBe('https://www.example.com/page');
    expect(calls[4].options).toEqual({});
    expect(calls[5].page).toBe(page);
    expect(calls[5].url).toBe('https://www.example.com/page');
    expect(calls[5].options).toEqual({ formFactor: 'mobile' });
    expect(results).toHaveLength(5);
    expect(results[2].measuredValue).toBe(456);
    expect(results[3].measuredValue).toBe(5);
    expect(() => assertValidResults(mod, results)).not.toThrow();
  });

  test('the time limit of the scan is the Lighthouse scan plus the extra Lighthouse runs plus the mobile layout test plus the INP test', () => {
    expect(PERFORMANCE_TOTAL_TIMEOUT_MS).toBe(TOTAL_TIMEOUT_MS + REPEAT.extraBudgetMs + MOBILE_LAYOUT.phaseMs + INP_LAB.phaseMs);
  });

  test('the mobile layout test uses a phone screen also in the desktop setting, because A14 is about the phone', async () => {
    let seen;
    await createPerformanceModule({
      withPage: async (u, work) => work({ page: {} }),
      lighthouse: async () => summary(),
      mobile: async (page, url, options) => ((seen = options), mobileResult()),
      inp: async () => inpResult(),
      field: async () => noField,
      formFactor: 'desktop',
    }).run(context);
    expect(seen).toEqual({});
  });

  test('a failed mobile layout test does not take the other results away, and still lets the INP test run', async () => {
    let inpCalls = 0;
    const mod = fakeModule({
      mobile: async () => ({ source: 'mobile-layout', measured: false, stopped: 'stalled', note: 'The mobile layout test did not finish in time.' }),
      inp: async () => {
        inpCalls += 1;
        return inpResult();
      },
    });
    const results = await mod.run(context);
    expect(inpCalls).toBe(1);
    expect(results[3].details).toMatchObject({ measured: false, reason: 'The mobile layout test did not finish in time.' });
    expect(results[0].measuredValue).toBe(2.345);
    expect(results[2].measuredValue).toBe(456);
  });

  test('a mobile layout test is also run when the Lighthouse test fails', async () => {
    const mod = fakeModule({
      lighthouse: async () => {
        throw new UserError('The performance test took too long and was stopped.');
      },
    });
    const results = await mod.run(context);
    expect(results[3].measuredValue).toBe(5);
    expect(results[3].details.audits).toBeUndefined();
  });

  test('a mistake of the program in the mobile layout test goes on to the orchestrator too', async () => {
    const mod = fakeModule({
      mobile: async () => {
        throw new Error('a mistake in the mobile layout test');
      },
    });
    await expect(mod.run(context)).rejects.toThrow('a mistake in the mobile layout test');
  });

  test('can use the desktop setting, for Lighthouse and for the INP test', async () => {
    let seen;
    let seenInp;
    await fakeModule({ lighthouse: async (page, url, options) => ((seen = options), summary()), inp: async (page, url, options) => ((seenInp = options), inpResult()) }).run(context);
    expect(seen.formFactor).toBe('mobile');
    expect(seenInp.formFactor).toBe('mobile');
    await createPerformanceModule({
      withPage: async (u, work) => work({ page: {} }),
      lighthouse: async (page, url, options) => ((seen = options), summary()),
      inp: async (page, url, options) => ((seenInp = options), inpResult()),
      field: async () => noField,
      formFactor: 'desktop',
    }).run(context);
    expect(seen.formFactor).toBe('desktop');
    expect(seenInp.formFactor).toBe('desktop');
  });

  test('a page that cannot be opened gives "could not be measured" for all five criteria', async () => {
    const mod = fakeModule({
      withPage: async () => {
        throw new UserError('This address is not allowed.');
      },
    });
    const results = await mod.run(context);
    expect(results.map((r) => r.note)).toEqual(Array(5).fill('This address is not allowed.'));
    expect(results.every((r) => r.details.measured === false)).toBe(true);
  });

  test('a Lighthouse test that fails gives "could not be measured" with the safe message, and the INP test still runs', async () => {
    const mod = fakeModule({
      lighthouse: async () => {
        throw new UserError('The performance test took too long and was stopped.');
      },
    });
    const results = await mod.run(context);
    expect(results).toHaveLength(5);
    for (const index of [0, 1, 4]) expect(results[index].note).toBe('The performance test took too long and was stopped.');
    expect(results[2].measuredValue).toBe(456);
    expect(results[3].measuredValue).toBe(5);
    expect(() => assertValidResults(mod, results)).not.toThrow();
  });

  test('if both tests fail, every criterion says why', async () => {
    const mod = fakeModule({
      lighthouse: async () => {
        throw new UserError('The page did not show any content, so its speed could not be measured.');
      },
      mobile: async () => ({ source: 'mobile-layout', measured: false, stopped: null, applicable: false, note: 'The page did not show any content, so its mobile layout could not be measured.' }),
      inp: async () => inpResult({ inpMs: null, applicable: false, note: 'The page has no buttons, links or fields that can be used safely, so the INP could not be measured.' }),
    });
    const results = await mod.run(context);
    expect(results.every((r) => r.details.measured === false)).toBe(true);
    expect(results[3].note).toBe('The page did not show any content, so its mobile layout could not be measured.');
    expect(results[0].note).toBe('The page did not show any content, so its speed could not be measured.');
    expect(results[2].note).toBe('The page has no buttons, links or fields that can be used safely, so the INP could not be measured.');
  });

  test('the INP test is also run when the Lighthouse test fails, and a failed INP test does not take the Lighthouse results away', async () => {
    let inpCalls = 0;
    const mod = fakeModule({
      inp: async () => {
        inpCalls += 1;
        return inpResult({ inpMs: null, stopped: 'stalled', note: 'The INP test did not finish in time.' });
      },
    });
    const results = await mod.run(context);
    expect(inpCalls).toBe(1);
    expect(results[0].measuredValue).toBe(2.345);
    expect(results[2].details.measured).toBe(false);
  });

  test('an error that is not a UserError goes on to the orchestrator', async () => {
    const mod = fakeModule({
      lighthouse: async () => {
        throw new Error('a mistake of the program');
      },
    });
    await expect(mod.run(context)).rejects.toThrow('a mistake of the program');
  });

  test('a mistake of the program in the INP test goes on to the orchestrator too', async () => {
    const mod = fakeModule({
      inp: async () => {
        throw new Error('a mistake in the INP test');
      },
    });
    await expect(mod.run(context)).rejects.toThrow('a mistake in the INP test');
  });
});

describe('the module with the real visitor data', () => {
  test('asks for the real data of the final address, with the setting, at the same time as the browser tests', async () => {
    const calls = [];
    const mod = fakeModule({
      field: async (url, options) => {
        calls.push({ name: 'field', url, options });
        return fieldResult();
      },
      withPage: async (url, work) => {
        calls.push({ name: 'open' });
        return work({ page: {} });
      },
    });
    const results = await mod.run(context);
    expect(calls.map((c) => c.name).sort()).toEqual(['field', 'open']);
    const asked = calls.find((c) => c.name === 'field');
    expect(asked.url).toBe('https://www.example.com/page');
    expect(asked.options).toEqual({ formFactor: 'mobile' });
    expect(results[2].measuredValue).toBe(456);
    expect(results[2].details.realVisitors.valueMs).toBe(109);
  });

  test('the real data call does not wait for the browser part, and the browser part does not wait for it', async () => {
    // The real data answers only after the browser has opened the page: if the module waited for the real data before
    // opening the page, this test would never end.
    let browserOpened;
    const opened = new Promise((resolve) => (browserOpened = resolve));
    const results = await fakeModule({
      field: async () => {
        await opened;
        return fieldResult();
      },
      withPage: async (url, work) => {
        browserOpened();
        return work({ page: {} });
      },
    }).run(context);
    expect(results[2].details.realVisitors.valueMs).toBe(109);
  });

  test('the desktop setting is passed on to the real data', async () => {
    let seen;
    await fakeModule({ field: async (url, options) => ((seen = options), noField), formFactor: 'desktop' }).run(context);
    expect(seen).toEqual({ formFactor: 'desktop' });
  });

  test('a slow answer of Google does not hide the lab results, and the module waits for it', async () => {
    const mod = fakeModule({ field: () => new Promise((resolve) => setTimeout(() => resolve(fieldResult()), 50)) });
    const results = await mod.run(context);
    expect(results[2].details.realVisitors.valueMs).toBe(109);
    expect(results[2].measuredValue).toBe(456);
    expect(results[0].measuredValue).toBe(2.345);
  });

  test('a mistake or an empty answer of the real data code gives "not available", and the lab results are kept', async () => {
    for (const field of [
      async () => {
        throw new Error('a mistake in the field code');
      },
      () => {
        throw new Error('a mistake before a promise');
      },
      async () => null,
      async () => undefined,
    ]) {
      const results = await fakeModule({ field }).run(context);
      expect(results[2].measuredValue).toBe(456);
      expect(results[2].details.field).toMatchObject({ available: false, reason: 'error' });
      expect(results[0].measuredValue).toBe(2.345);
    }
  });

  test('a page that cannot be opened still gives "could not be measured" for all five criteria, and the real data call does not break anything', async () => {
    const mod = fakeModule({
      field: async () => fieldResult(),
      withPage: async () => {
        throw new UserError('This address is not allowed.');
      },
    });
    const results = await mod.run(context);
    expect(results.map((r) => r.note)).toEqual(Array(5).fill('This address is not allowed.'));
  });

  test('a mistake of the program in a browser test still goes on to the orchestrator, and a late real data answer does not crash the program', async () => {
    const mod = fakeModule({
      field: () => new Promise((resolve) => setTimeout(() => resolve(fieldResult()), 20)),
      lighthouse: async () => {
        throw new Error('a mistake of the program');
      },
    });
    await expect(mod.run(context)).rejects.toThrow('a mistake of the program');
    await new Promise((resolve) => setTimeout(resolve, 60));
  });
});

describe('the manual check (checkPerformance)', () => {
  const results = build(summary(), inpResult());

  test('reads the address and the options', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', formFactor: 'mobile', jsonFile: null });
    expect(parseArgs(['https://example.com', '--desktop', '--json', 'a.json'])).toEqual({ input: 'https://example.com', formFactor: 'desktop', jsonFile: 'a.json' });
    expect(parseArgs([]).error).toBe('The address is missing.');
    expect(parseArgs(['a.com', 'b.com']).error).toBe('Only one address can be checked at a time.');
    expect(parseArgs(['a.com', '--nope']).error).toBe('Unknown option: --nope');
    expect(parseArgs(['a.com', '--json']).error).toBe('The option --json needs a file name.');
  });

  test('writes the value of each criterion with its unit', () => {
    const text = formatResultsText(results);
    expect(text).toMatch(/A11 +Largest Contentful Paint +2\.345 seconds/);
    expect(text).toContain('0.0432');
    expect(text).toMatch(/A13 +Interaction to Next Paint +456 ms/);
    expect(text).toMatch(/A14 +Mobile use +5 of 5 checks passed/);
    expect(text).toMatch(/A15 +Images and page size +1\.235 MB/);
  });

  test('writes the page size and the facts about the images', () => {
    const text = formatResultsText(results);
    expect(text).toContain('Page size: 1.235 MB in 30 requests');
    expect(text).toContain('Images: 0.9 MB in 12 requests (75% of the page)');
    expect(text).toContain('Possible saving with better images: 0.45 MB (50% of the image size), images to improve: 2');
    expect(text).toContain('Images with a low resolution: 2, images without a width and height: 1');
  });

  test('writes "at least" for a list that was cut, and "?" for a fact that is unknown', () => {
    const cut = buildResults(summary({ audits: { ...summary().audits, 'unsized-images': audit('unsized-images', { details: { items: Array.from({ length: 10 }, () => ({})) } }), 'image-delivery-insight': audit('image-delivery-insight', { errorMessage: 'x' }) } }), inpResult(), null, null, mobileResult());
    const text = formatResultsText(cut);
    expect(text).toContain('images without a width and height: at least 10');
    expect(text).toContain('Possible saving with better images: ? (?');
    expect(text).toContain('images to improve: ?');
  });

  test('writes the five mobile checks, with the numbers behind them', () => {
    const text = formatResultsText(results);
    expect(text).toMatch(/viewport setting +passed +the page uses the width of the screen/);
    expect(text).toMatch(/zooming allowed +passed +visitors can zoom/);
    expect(text).toMatch(/no sideways scrolling +passed +widths 320, 412, 768/);
    expect(text).toMatch(/size of buttons and links +passed +0 of 10 buttons, links and fields are smaller than 24 px \(2 are smaller than 44 px\)/);
    expect(text).toMatch(/size of the text +passed +2\.5% of the text is smaller than 12 px/);
  });

  test('writes what is wrong: the reasons, the small targets and the elements that are too wide', () => {
    const bad = mobileResult({
      viewport: { present: false, content: null, width: null, initialScale: null, maximumScale: null, userScalable: null },
      widths: [
        { width: 320, layoutWidth: 320, scrollWidth: 900, overflowPx: 580, scrollsSideways: true, clipsSideways: false, culprits: [{ tag: 'table', label: 'Prices', widthPx: 900, beyondPx: 580 }], truncated: false },
        { width: 412, layoutWidth: 412, scrollWidth: 412, overflowPx: 0, scrollsSideways: false, clipsSideways: false, culprits: [], truncated: false },
        { width: 768, layoutWidth: 768, scrollWidth: 900, overflowPx: 132, scrollsSideways: false, clipsSideways: true, culprits: [], truncated: false },
      ],
      tap: { found: 5, considered: 5, violations: 2, belowComfortable: 4, exempt: { inline: 0, browser: 0, spacing: 0 }, truncated: false, examples: [{ tag: 'button', label: 'x', widthPx: 20, heightPx: 18.5 }] },
    });
    bad.checks.viewport = { passed: false, reason: 'missing', content: null, width: null };
    bad.checks.zoom = { passed: false, reason: 'user-scalable-no', userScalable: false, maximumScale: null };
    bad.checks.reflow = { passed: false, widthsWithSidewaysScrolling: [320] };
    bad.checks.tap = { passed: false, applicable: true, minPx: 24 };
    const text = formatResultsText(build(summary(), inpResult(), null, noField, bad));
    expect(text).toMatch(/viewport setting +NOT passed +there is no viewport tag/);
    expect(text).toMatch(/zooming allowed +NOT passed +zooming is switched off/);
    expect(text).toContain('widths 320 (sideways scrolling, 580 px too wide), 412, 768 (content cut off, not scrollable)');
    expect(text).toMatch(/size of buttons and links +NOT passed +2 of 5 buttons, links and fields are smaller than 24 px \(4 are smaller than 44 px\)/);
    expect(text).toContain('too small: button "x" 20 x 18.5 px');
    expect(text).toContain('too wide at 320 px: table "Prices" 900 px wide, 580 px beyond the screen');
  });

  test('says when there is nothing to look at, and when the test did not measure', () => {
    const quiet = mobileResult();
    quiet.checks.tap.applicable = false;
    quiet.checks.text.applicable = false;
    expect(formatResultsText(build(summary(), inpResult(), null, noField, quiet))).toContain('no buttons, links or fields to look at');
    expect(formatResultsText(build(summary(), inpResult(), null, noField, quiet))).toContain('no text to look at');
    const none = formatResultsText(build(summary(), inpResult(), null, noField, { measured: false, note: 'The mobile layout test did not finish in time.' }));
    expect(none).toMatch(/A14 +Mobile use +not measured \(The mobile layout test did not finish in time\.\)/);
    expect(none).not.toContain('viewport setting');
  });

  test('writes the runs of the INP test, how reliable it is, and the slowest interactions', () => {
    const text = formatResultsText(results);
    expect(text).toContain('INP runs (ms): 352, 456, 560  (3 runs, the middle value is kept)');
    expect(text).toContain('INP interactions measured: 10, reliable: yes');
    expect(text).toContain('button "Open menu"  (waiting 110 + handlers 290 + drawing 56)');
    expect(text).toContain('INP stopped for safety: 4 page changes, 20 requests that write data');
  });

  test('marks a frozen page with "or more" and a failed run with "none"', () => {
    const frozen = build(summary(), inpResult({ inpMs: 5000, lowerBound: true, stopped: 'hung', runCount: 2, runs: [{ inpMs: 400, lowerBound: false }, { inpMs: 5000, lowerBound: true }, { inpMs: null }] }));
    const text = formatResultsText(frozen);
    expect(text).toContain('5000 ms (or more)');
    expect(text).toContain('INP runs (ms): 400, 5000+, none');
    expect(text).toContain('INP test stopped early: hung');
  });

  test('writes the reason when a criterion was not measured', () => {
    const text = formatResultsText(build(null, null, 'The performance test took too long and was stopped.'));
    expect(text).toMatch(/A11 +Largest Contentful Paint +not measured \(The performance test took too long and was stopped\.\)/);
    expect(text).toMatch(/A13 +Interaction to Next Paint +not measured \(The INP test did not run\.\)/);
    expect(describeValue({ criterionCode: 'A12', measuredValue: 0.1, details: { measured: true, measurement: { unit: 'score' } } })).toBe('0.1');
  });
  test('says which source the value of A13 is from, and writes both numbers', () => {
    const both = formatResultsText(build(summary(), inpResult(), null, fieldResult()));
    expect(both).toMatch(/A13 +Interaction to Next Paint +456 ms \(lab test\)/);
    expect(both).toContain('Real visitors (Chrome UX Report, 2026-09-12 to 2026-10-09): INP 109 ms for this page, good 81.2% / needs improvement 14.3% / poor 4.5%');
    expect(both).toContain('Lab test: INP 456 ms');
    expect(both).toContain('INP interactions measured: 10, reliable: yes');
    const site = formatResultsText(build(summary(), inpResult(), null, fieldResult({ level: 'site' })));
    expect(site).toMatch(/456 ms \(lab test\)/);
    expect(site).toContain('for the whole site');
  });

  test('writes the comparison of the lab value with the real visitors, and says when they differ', () => {
    const differs = formatResultsText(build(summary(), inpResult(), null, fieldResult()));
    expect(differs).toContain('For comparison, real visitors (last 28 days, Google): 109 ms. This falls in a different score band than the lab test.');
    const same = formatResultsText(build(summary(), inpResult(), null, fieldResult({ p75Ms: 430 })));
    expect(same).toContain('This falls in the same score band as the lab test.');
  });

  test('without real visitor data, the value is the lab value, and the reason is written', () => {
    const text = formatResultsText(build(summary(), inpResult(), null, noField));
    expect(text).toMatch(/A13 +Interaction to Next Paint +456 ms \(lab test\)/);
    expect(text).toContain('Real visitors (Chrome UX Report): not available (No Google key is set (CRUX_API_KEY), so the real visitor data was not asked for.)');
    expect(text).not.toContain('For comparison');
  });

  test('a frozen lab page is written as "or more" in the lab line', () => {
    const frozen = inpResult({ inpMs: 5000, lowerBound: true, stopped: 'hung', runCount: 1, runs: [{ inpMs: 5000, lowerBound: true }] });
    expect(formatResultsText(build(summary(), frozen, null, fieldResult()))).toContain('Lab test: INP 5000 ms (or more)');
  });

  test('when the lab test measured nothing but real data exists, the real value is used and both lines are written', () => {
    const none = inpResult({ inpMs: null, applicable: false, note: 'The page has no buttons, links or fields that can be used safely, so the INP could not be measured.' });
    const text = formatResultsText(build(summary(), none, null, fieldResult()));
    expect(text).toMatch(/109 ms \(real visitors, this page\)/);
    expect(text).toContain('Lab test: not measured (The page has no buttons');
    expect(text).not.toContain('INP interactions measured');
  });
});

describe('the module list', () => {
  test('has the real Accessibility, Usability, Performance and Security modules', () => {
    const modules = getModules();
    expect(modules.map((m) => m.name)).toEqual(['Accessibility', 'Usability', 'Performance', 'Security']);
    expect(modules.map((m) => m.placeholder === true)).toEqual([false, false, false, false]);
    expect(modules.flatMap((m) => m.criteria)).toHaveLength(20);
  });

  test('can use another Performance module (for tests)', () => {
    const fake = fakeModule();
    expect(getModules({ performance: fake })[2]).toBe(fake);
  });

  test('the placeholder list still has a Performance placeholder, for the tests of the orchestrator', () => {
    expect(getPlaceholderModules()[2]).toMatchObject({ name: 'Performance', placeholder: true });
  });
});

describe('A14 when the page could not be loaded for the mobile layout test', () => {
  const failedLoad = (cause) => ({ source: 'mobile-layout', measured: false, stopped: 'error', note: 'The page could not be loaded again for the mobile layout test.', ...(cause ? { cause } : {}) });
  const a14Of = (mobile) => buildResults(null, null, 'x', null, mobile).find((r) => r.criterionCode === 'A14');

  test('the safe cause "timeout" or "error" is kept in the details', () => {
    for (const cause of ['timeout', 'error']) expect(a14Of(failedLoad(cause)).details.cause).toBe(cause);
  });

  test('any other cause is dropped, and no cause stays absent', () => {
    expect(a14Of(failedLoad('<script>')).details).not.toHaveProperty('cause');
    expect(a14Of(failedLoad()).details).not.toHaveProperty('cause');
  });
});
