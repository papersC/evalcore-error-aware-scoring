// Tests for the measured values of A11 (LCP), A12 (CLS) and A13 (INP, lab and real visitors). No Chrome and no Lighthouse needed.
const { measureLcp, measureCls, measureInpLab, measureInpField, measureMobileLayout, measureImages, LIST_LIMIT, MEASURES, UNMEASURED_NOTES, SLOW_NOTE, MIN_INTERACTIONS } = require('../src/modules/performanceMeasures');

const run = (overrides = {}) => ({ formFactor: 'mobile', throttling: 'simulate', warnings: [], ...overrides });
const lcp = (extra = {}) => ({ 'largest-contentful-paint': { id: 'largest-contentful-paint', scoreDisplayMode: 'numeric', score: 0.5, numericValue: 2345, ...extra } });
const cls = (extra = {}) => ({ 'cumulative-layout-shift': { id: 'cumulative-layout-shift', scoreDisplayMode: 'numeric', score: 1, numericValue: 0.05, ...extra } });

describe('measureLcp (A11)', () => {
  test('gives the time in seconds, exact to the millisecond', () => {
    expect(measureLcp(lcp({ numericValue: 2345 }), run()).measuredValue).toBe(2.345);
    expect(measureLcp(lcp({ numericValue: 1800 }), run()).measuredValue).toBe(1.8);
    expect(measureLcp(lcp({ numericValue: 12 }), run()).measuredValue).toBe(0.012);
    expect(measureLcp(lcp({ numericValue: 0 }), run()).measuredValue).toBe(0);
  });

  test('rounds to the nearest millisecond, and never moves a value across a limit of the rubric', () => {
    expect(measureLcp(lcp({ numericValue: 2499.6 }), run()).measuredValue).toBe(2.5);
    expect(measureLcp(lcp({ numericValue: 2499.4 }), run()).measuredValue).toBe(2.499);
    expect(measureLcp(lcp({ numericValue: 2500.4 }), run()).measuredValue).toBe(2.5);
    expect(measureLcp(lcp({ numericValue: 2501 }), run()).measuredValue).toBe(2.501);
  });

  test('keeps the unit, the exact milliseconds and the setting of the test', () => {
    expect(measureLcp(lcp(), run()).measurement).toEqual({
      unit: 'seconds', metric: 'largest-contentful-paint', applicable: true, valueMs: 2345, formFactor: 'mobile', throttling: 'simulate', lab: true,
    });
  });

  test('has no note for a normal run', () => {
    expect(measureLcp(lcp(), run()).note).toBeUndefined();
  });

  test('adds a note when Lighthouse says that the page loaded very slowly', () => {
    const warnings = ['The page loaded too slowly to finish within the time limit. Results may be incomplete.'];
    expect(measureLcp(lcp(), run({ warnings })).note).toBe(SLOW_NOTE);
    expect(measureLcp(lcp(), run({ warnings: ['Some other warning.'] })).note).toBeUndefined();
  });

  test('gives null when there is no usable number', () => {
    expect(measureLcp({}, run())).toBeNull();
    expect(measureLcp(lcp({ numericValue: undefined }), run())).toBeNull();
    expect(measureLcp(lcp({ numericValue: null }), run())).toBeNull();
    expect(measureLcp(lcp({ numericValue: NaN }), run())).toBeNull();
    expect(measureLcp(lcp({ numericValue: Infinity }), run())).toBeNull();
    expect(measureLcp(lcp({ numericValue: -5 }), run())).toBeNull();
    expect(measureLcp(lcp({ numericValue: '2345' }), run())).toBeNull();
    expect(measureLcp(lcp({ errorMessage: 'NO_LCP' }), run())).toBeNull();
    expect(measureLcp(lcp({ scoreDisplayMode: 'error' }), run())).toBeNull();
  });

  test('works with a run that has no information', () => {
    expect(measureLcp(lcp(), undefined).measurement).toMatchObject({ formFactor: '', throttling: '', lab: true });
    expect(measureLcp(lcp(), {}).note).toBeUndefined();
  });
});

describe('measureCls (A12)', () => {
  test('keeps four decimals', () => {
    expect(measureCls(cls({ numericValue: 0.0432123 }), run()).measuredValue).toBe(0.0432);
    expect(measureCls(cls({ numericValue: 0.00436 }), run()).measuredValue).toBe(0.0044);
    expect(measureCls(cls({ numericValue: 0.25 }), run()).measuredValue).toBe(0.25);
    expect(measureCls(cls({ numericValue: 1.5 }), run()).measuredValue).toBe(1.5);
  });

  test('0 is a real value: nothing moved', () => {
    const result = measureCls(cls({ numericValue: 0 }), run());
    expect(result.measuredValue).toBe(0);
    expect(result.note).toBeUndefined();
  });

  test('a value just above a limit of the rubric stays above it', () => {
    expect(measureCls(cls({ numericValue: 0.10004 }), run()).measuredValue).toBe(0.1);
    expect(measureCls(cls({ numericValue: 0.1001 }), run()).measuredValue).toBe(0.1001);
  });

  test('has the unit "score" and the setting of the test', () => {
    expect(measureCls(cls(), run()).measurement).toEqual({
      unit: 'score', metric: 'cumulative-layout-shift', applicable: true, formFactor: 'mobile', throttling: 'simulate', lab: true,
    });
  });

  test('adds the slow-page note, and gives null without a usable number', () => {
    expect(measureCls(cls(), run({ warnings: ['The page loaded too slowly.'] })).note).toBe(SLOW_NOTE);
    expect(measureCls({}, run())).toBeNull();
    expect(measureCls(cls({ numericValue: undefined }), run())).toBeNull();
    expect(measureCls(cls({ scoreDisplayMode: 'error', errorMessage: 'x' }), run())).toBeNull();
    expect(measureCls(cls({ numericValue: -0.1 }), run())).toBeNull();
  });
});

// The result of the INP test (see src/browser/inpLab.js) with the parts that measureInpLab reads.
const inp = (extra = {}) => ({
  formFactor: 'mobile', cpuSlowdown: 4, inpMs: 456, lowerBound: false, belowFloor: false, interactionCount: 10, delivered: 12, applicable: true,
  runCount: 3, runs: [{ inpMs: 352 }, { inpMs: 456 }, { inpMs: 560 }], ...extra,
});

describe('measureInpLab (A13)', () => {
  test('gives the milliseconds, with the unit, the setting and the runs', () => {
    const result = measureInpLab(inp());
    expect(result.measuredValue).toBe(456);
    expect(result.measurement).toEqual({
      unit: 'milliseconds', metric: 'inp', source: 'lab', applicable: true, lab: true, formFactor: 'mobile', cpuSlowdown: 4, valueMs: 456,
      lowerBound: false, upperBound: false, runCount: 3, runsMs: [352, 456, 560], interactionCount: 10, reliable: true, minInteractions: 3,
    });
    expect(result.note).toBeUndefined();
  });

  test('keeps whole milliseconds', () => {
    expect(measureInpLab(inp({ inpMs: 455.6 })).measuredValue).toBe(456);
    expect(measureInpLab(inp({ inpMs: 0 })).measuredValue).toBe(0);
  });

  test('gives null when there is no usable number', () => {
    for (const value of [null, undefined, NaN, Infinity, -1, '456']) expect(measureInpLab(inp({ inpMs: value }))).toBeNull();
    expect(measureInpLab(null)).toBeNull();
    expect(measureInpLab(undefined)).toBeNull();
    expect(measureInpLab({})).toBeNull();
  });

  test('a frozen page is "or more", and the note says so', () => {
    const result = measureInpLab(inp({ inpMs: 5000, lowerBound: true, interactionCount: 3 }));
    expect(result.measurement.lowerBound).toBe(true);
    expect(result.note).toBe('The page did not show the next picture within 5000 ms after a tap, so the INP is 5000 ms or more.');
  });

  test('a page that answered everything faster than 16 ms is "or less", and the note says so', () => {
    const result = measureInpLab(inp({ inpMs: 16, belowFloor: true, interactionCount: 0, delivered: 6 }));
    expect(result.measurement).toMatchObject({ upperBound: true, reliable: true });
    expect(result.note).toBe('All interactions were answered in less than 16 ms.');
  });

  test('a value that rests on fewer than three interactions is kept, but marked as not reliable', () => {
    expect(MIN_INTERACTIONS).toBe(3);
    const one = measureInpLab(inp({ interactionCount: 1 }));
    expect(one.measuredValue).toBe(456);
    expect(one.measurement.reliable).toBe(false);
    expect(one.note).toBe('Only 1 interaction could be measured, so this value rests on very little.');
    expect(measureInpLab(inp({ interactionCount: 2 })).note).toBe('Only 2 interactions could be measured, so this value rests on very little.');
    expect(measureInpLab(inp({ interactionCount: 3 })).measurement.reliable).toBe(true);
  });

  test('for a "faster than 16 ms" page, the events that reached the page are the evidence', () => {
    expect(measureInpLab(inp({ inpMs: 16, belowFloor: true, interactionCount: 0, delivered: 2 })).measurement.reliable).toBe(false);
    expect(measureInpLab(inp({ inpMs: 16, belowFloor: true, interactionCount: 0, delivered: 3 })).measurement.reliable).toBe(true);
  });

  test('works with a result that has no list of runs', () => {
    const result = measureInpLab(inp({ runs: undefined }));
    expect(result.measurement).toMatchObject({ runCount: 1, runsMs: [] });
  });

  test('can be saved as JSON', () => {
    const result = measureInpLab(inp());
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});

describe('measureInpField (A13, real visitors)', () => {
  const field = (extra = {}) => ({ available: true, level: 'page', formFactor: 'PHONE', p75Ms: 109, good: 0.81, needsImprovement: 0.14, poor: 0.05, periodFirst: '2026-09-12', periodLast: '2026-10-09', ...extra });

  test('gives the milliseconds, the level, the shares, the 28 days and the setting', () => {
    const result = measureInpField(field());
    expect(result.measuredValue).toBe(109);
    expect(result.measurement).toEqual({
      unit: 'milliseconds', metric: 'inp', source: 'field', applicable: true, lab: false, formFactor: 'mobile', valueMs: 109, percentile: 75,
      level: 'page', good: 0.81, needsImprovement: 0.14, poor: 0.05, periodFirst: '2026-09-12', periodLast: '2026-10-09', reliable: true,
    });
    expect(result.note).toBeUndefined();
  });

  test('data of the whole site has a note, and the desktop data is written as desktop', () => {
    const site = measureInpField(field({ level: 'site', formFactor: 'DESKTOP' }));
    expect(site.measurement).toMatchObject({ level: 'site', formFactor: 'desktop' });
    expect(site.note).toBe('This is the INP of real visitors of the whole site, because Google has no data for this exact page.');
  });

  test('0 is a real value, and a value is rounded to whole milliseconds', () => {
    expect(measureInpField(field({ p75Ms: 0 })).measuredValue).toBe(0);
    expect(measureInpField(field({ p75Ms: 199.6 })).measuredValue).toBe(200);
  });

  test('missing shares and dates become null', () => {
    expect(measureInpField(field({ good: undefined, needsImprovement: undefined, poor: undefined, periodFirst: undefined, periodLast: undefined })).measurement).toMatchObject({
      good: null, needsImprovement: null, poor: null, periodFirst: null, periodLast: null,
    });
  });

  test('gives null when there is no usable data', () => {
    for (const bad of [null, undefined, {}, { available: false }, field({ available: false }), field({ p75Ms: null }), field({ p75Ms: -1 }), field({ p75Ms: NaN }), field({ p75Ms: Infinity }), field({ p75Ms: '109' })]) {
      expect(measureInpField(bad)).toBeNull();
    }
  });

  test('can be saved as JSON', () => {
    const result = measureInpField(field());
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});

describe('measureMobileLayout (A14)', () => {
  const layout = (failed = [], extra = {}) => {
    const checks = Object.fromEntries(['viewport', 'zoom', 'reflow', 'tap', 'text'].map((name) => [name, { passed: !failed.includes(name) }]));
    return { measured: true, widths: [{ width: 320 }, { width: 412 }, { width: 768 }], checks, ...extra };
  };

  test('only a real "true" counts as passed (a text like "yes" does not)', () => {
    const odd = layout();
    odd.checks.viewport = { passed: 'yes' };
    odd.checks.zoom = { passed: 1 };
    const result = measureMobileLayout(odd);
    expect(result.measuredValue).toBe(3);
    expect(result.measurement.checks.viewport).toBe(false);
    expect(result.measurement.checks.zoom).toBe(false);
  });

  test('the value is the number of checks that passed', () => {
    for (let failed = 0; failed <= 5; failed += 1) {
      const names = ['viewport', 'zoom', 'reflow', 'tap', 'text'].slice(0, failed);
      expect(measureMobileLayout(layout(names)).measuredValue).toBe(5 - failed);
    }
  });

  test('keeps the unit, the widths, and which check passed', () => {
    const result = measureMobileLayout(layout(['reflow']));
    expect(result.measurement).toEqual({
      unit: 'checks', metric: 'mobile-layout', source: 'lab', applicable: true, lab: true, formFactor: 'mobile', passed: 4, total: 5, widths: [320, 412, 768],
      checks: { viewport: true, zoom: true, reflow: false, tap: true, text: true },
    });
  });

  test('has no note when everything passed, and names the checks that did not pass', () => {
    expect(measureMobileLayout(layout()).note).toBeUndefined();
    expect(measureMobileLayout(layout(['viewport'])).note).toBe('Not passed: viewport setting.');
    expect(measureMobileLayout(layout(['zoom', 'reflow'])).note).toBe('Not passed: zooming allowed, no sideways scrolling.');
  });

  test('a check that is missing counts as not passed', () => {
    const partial = layout();
    delete partial.checks.text;
    expect(measureMobileLayout(partial).measuredValue).toBe(4);
  });

  test('gives null when there is no usable result', () => {
    for (const bad of [null, undefined, {}, { measured: false, checks: {} }, { measured: true }, { measured: true, checks: 'x' }, { measured: 'yes', checks: {} }]) {
      expect(measureMobileLayout(bad)).toBeNull();
    }
  });

  test('works with a result that has no list of widths, and can be saved as JSON', () => {
    const result = measureMobileLayout(layout([], { widths: undefined }));
    expect(result.measurement.widths).toEqual([320, 412, 768]);
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});

describe('the tables', () => {
  test('A11, A12 and A15 have a measure in the table (A13 and A14 have their own functions), and A11 to A15 have a note for "not measured"', () => {
    expect(Object.keys(MEASURES)).toEqual(['A11', 'A12', 'A15']);
    expect(Object.keys(UNMEASURED_NOTES)).toEqual(['A11', 'A12', 'A13', 'A14', 'A15']);
    expect(UNMEASURED_NOTES.A15).toBe('The size of the page and its images could not be measured.');
    expect(UNMEASURED_NOTES.A13).toBe('The Interaction to Next Paint could not be measured on this page.');
    expect(UNMEASURED_NOTES.A14).toBe('The mobile layout could not be measured on this page.');
  });
});

describe('measureImages (A15)', () => {
  const audit = (id, extra = {}) => ({ id, scoreDisplayMode: 'metricSavings', score: 0.5, ...extra });
  const summaryItems = (extra = []) => [
    { resourceType: 'total', requestCount: 30, transferSize: 1000000 },
    { resourceType: 'image', requestCount: 12, transferSize: 600000 },
    { resourceType: 'script', requestCount: 10, transferSize: 300000 },
    ...extra,
  ];
  const audits = (overrides = {}) => ({
    'total-byte-weight': audit('total-byte-weight', { numericValue: 1234567 }),
    'resource-summary': audit('resource-summary', { details: { items: summaryItems() } }),
    'image-delivery-insight': audit('image-delivery-insight', { details: { items: [{ wastedBytes: 100 }, { wastedBytes: 200 }], debugData: { wastedBytes: 150000 } } }),
    'image-size-responsive': audit('image-size-responsive', { details: { items: [{}, {}, {}] } }),
    'unsized-images': audit('unsized-images', { details: { items: [{}] } }),
    ...overrides,
  });
  const measure = (overrides, runValue = run()) => measureImages(audits(overrides), runValue);

  test('the value is the size of the page in megabytes (1,000,000 bytes), exact to the kilobyte', () => {
    expect(measure().measuredValue).toBe(1.235);
    expect(measure({ 'total-byte-weight': audit('t', { numericValue: 2000000 }) }).measuredValue).toBe(2);
    expect(measure({ 'total-byte-weight': audit('t', { numericValue: 499 }) }).measuredValue).toBe(0);
    expect(measure({ 'total-byte-weight': audit('t', { numericValue: 500 }) }).measuredValue).toBe(0.001);
    expect(measure({ 'total-byte-weight': audit('t', { numericValue: 0 }) }).measuredValue).toBe(0);
    expect(measure().measurement).toMatchObject({ unit: 'megabytes', metric: 'total-byte-weight', applicable: true, valueBytes: 1234567, formFactor: 'mobile', throttling: 'simulate', lab: true });
  });

  test('keeps the requests and the size by type (only the known types)', () => {
    const result = measure({ 'resource-summary': audit('r', { details: { items: summaryItems([{ resourceType: 'font', requestCount: 2, transferSize: 5000 }, { resourceType: 'third-party', requestCount: 9, transferSize: 99 }, { resourceType: 'weird', requestCount: 1, transferSize: 1 }]) } }) });
    expect(result.measurement.requests).toBe(30);
    expect(result.measurement.byType).toEqual({ image: { requests: 12, bytes: 600000 }, script: { requests: 10, bytes: 300000 }, font: { requests: 2, bytes: 5000 } });
  });

  test('the facts about the images', () => {
    expect(measure().measurement.images).toEqual({
      bytes: 600000, requests: 12, shareOfPage: 0.6, possibleSavingBytes: 150000, possibleSavingShareOfImages: 0.25,
      toImprove: { count: 2, atLeast: false }, lowResolution: { count: 3, atLeast: false }, withoutSize: { count: 1, atLeast: false },
    });
  });

  test('the saving comes from the total of the audit; without it, from the items', () => {
    const noDebug = measure({ 'image-delivery-insight': audit('i', { details: { items: [{ wastedBytes: 100 }, { wastedBytes: 200.4 }, { wastedBytes: 'x' }, { wastedBytes: -5 }] } }) });
    expect(noDebug.measurement.images.possibleSavingBytes).toBe(300);
    const nonsense = measure({ 'image-delivery-insight': audit('i', { details: { items: [{ wastedBytes: 100 }], debugData: { wastedBytes: 'many' } } }) });
    expect(nonsense.measurement.images.possibleSavingBytes).toBe(100);
  });

  test('an audit that finds nothing to improve means 0, not "unknown"', () => {
    const none = measure({ 'image-delivery-insight': audit('i', { scoreDisplayMode: 'notApplicable' }), 'unsized-images': audit('u'), 'image-size-responsive': audit('s', { details: { items: [] } }) });
    expect(none.measurement.images).toMatchObject({ possibleSavingBytes: 0, possibleSavingShareOfImages: 0, toImprove: { count: 0, atLeast: false }, lowResolution: { count: 0, atLeast: false }, withoutSize: { count: 0, atLeast: false } });
  });

  test('a fact whose audit failed or is missing is null (unknown), and the value is still given', () => {
    const missing = audits();
    delete missing['image-delivery-insight'];
    delete missing['unsized-images'];
    missing['image-size-responsive'] = audit('s', { errorMessage: 'broken' });
    const result = measureImages(missing, run());
    expect(result.measuredValue).toBe(1.235);
    expect(result.measurement.images).toMatchObject({ possibleSavingBytes: null, possibleSavingShareOfImages: null, toImprove: null, lowResolution: null, withoutSize: null });
    const noSummary = measureImages({ 'total-byte-weight': audit('t', { numericValue: 5000 }) }, run());
    expect(noSummary.measurement).toMatchObject({ requests: null, byType: {} });
    expect(noSummary.measurement.images).toMatchObject({ bytes: null, requests: null, shareOfPage: null, possibleSavingShareOfImages: null });
    const errored = measure({ 'resource-summary': audit('r', { scoreDisplayMode: 'error', details: { items: summaryItems() } }) });
    expect(errored.measurement.images.bytes).toBeNull();
  });

  test('a list at the limit of the audit is "at least"', () => {
    const list = (n) => audit('x', { details: { items: Array.from({ length: n }, () => ({})) } });
    expect(LIST_LIMIT).toBe(10);
    expect(measure({ 'unsized-images': list(9) }).measurement.images.withoutSize).toEqual({ count: 9, atLeast: false });
    expect(measure({ 'unsized-images': list(10) }).measurement.images.withoutSize).toEqual({ count: 10, atLeast: true });
    expect(measure({ 'unsized-images': list(25) }).measurement.images.withoutSize).toEqual({ count: 25, atLeast: true });
  });

  test('shares are between 0 and 1, and a page without images or with a zero total has no share', () => {
    const odd = measure({ 'image-delivery-insight': audit('i', { details: { items: [], debugData: { wastedBytes: 900000 } } }) });
    expect(odd.measurement.images.possibleSavingShareOfImages).toBe(1);
    const noImages = measure({ 'resource-summary': audit('r', { details: { items: [{ resourceType: 'total', requestCount: 3, transferSize: 1000 }, { resourceType: 'image', requestCount: 0, transferSize: 0 }] } }) });
    expect(noImages.measurement.images).toMatchObject({ bytes: 0, shareOfPage: 0, possibleSavingShareOfImages: null });
    const zeroTotal = measure({ 'resource-summary': audit('r', { details: { items: [{ resourceType: 'total', requestCount: 0, transferSize: 0 }, { resourceType: 'image', requestCount: 0, transferSize: 0 }] } }) });
    expect(zeroTotal.measurement.images.shareOfPage).toBeNull();
  });

  test('without a usable total size there is no value', () => {
    for (const bad of [undefined, audit('t', { numericValue: -1 }), audit('t', { numericValue: NaN }), audit('t', { numericValue: 'big' }), audit('t', { numericValue: 5, errorMessage: 'x' }), audit('t', { numericValue: 5, scoreDisplayMode: 'error' }), audit('t')]) {
      expect(measureImages({ ...audits(), 'total-byte-weight': bad }, run())).toBeNull();
    }
    expect(measureImages({}, run())).toBeNull();
  });

  test('garbage in the lists is ignored, and no text of the website is kept', () => {
    const result = measure({
      'resource-summary': audit('r', { details: { items: [null, 'x', 5, { resourceType: 'total', requestCount: -3, transferSize: 'a' }, { resourceType: 'image', requestCount: 'n', transferSize: 700, url: 'http://evil.test/x' }] } }),
      'unsized-images': audit('u', { details: { items: [null, 'x', { url: 'http://evil.test/a' }] } }),
    });
    expect(result.measurement.requests).toBeNull();
    expect(result.measurement.images).toMatchObject({ bytes: 700, requests: null, withoutSize: { count: 1, atLeast: false } });
    expect(JSON.stringify(result)).not.toContain('evil');
  });

  test('the slow-page warning gives the note; a normal page has none', () => {
    expect(measure({}, run({ warnings: ['The page loaded too slowly to finish.'] })).note).toBe(SLOW_NOTE);
    expect(measure().note).toBeUndefined();
  });

  test('the result can be saved as JSON', () => {
    const result = measure();
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});
