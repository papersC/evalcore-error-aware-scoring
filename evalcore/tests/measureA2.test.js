// Tests for the A2 measurement (colour contrast), without Chrome.
const { MEASURES, measureShare } = require('../src/modules/accessibilityMeasures');
const { buildResults } = require('../src/modules/accessibilityModule');

const counts = (passed, failed, needsReview = 0) => ({ passed, failed, needsReview });
const contrast = (c) => MEASURES.A2(c);

describe('A2: colour contrast', () => {
  test('is the percentage of text elements with enough contrast', () => {
    const result = contrast(counts(9, 3));
    expect(result.measuredValue).toBe(75);
    expect(result.measurement).toEqual({ unit: 'percent', applicable: true, total: 12, passed: 9, failed: 3, needsReview: 0 });
  });

  test('says how many text elements have too little contrast', () => {
    expect(contrast(counts(9, 3)).note).toBe('3 of 12 text elements have too little contrast.');
    expect(contrast(counts(1, 1)).note).toBe('1 of 2 text elements has too little contrast.');
    expect(contrast(counts(0, 1)).note).toBe('1 of 1 text element has too little contrast.');
  });

  test('is 100 and has no note when all text is readable', () => {
    const result = contrast(counts(20, 0));
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
  });

  test('is cut, not rounded up: 200 of 300 is 66.66', () => {
    expect(contrast(counts(200, 100)).measuredValue).toBe(66.66);
  });

  test('has no value on a page without visible text, and says why', () => {
    const result = contrast(counts(0, 0));
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('The page has no visible text to check.');
    expect(result.measurement.applicable).toBe(false);
  });

  test('names the text that axe-core could not check, and does not count it', () => {
    const result = contrast(counts(9, 1, 5));
    expect(result.measuredValue).toBe(90);
    expect(result.measurement).toMatchObject({ total: 10, needsReview: 5 });
    expect(result.note).toBe('1 of 10 text elements has too little contrast. 5 text elements could not be checked automatically.');
  });

  test('says it in the singular for one element', () => {
    expect(contrast(counts(4, 0, 1)).note).toBe('1 text element could not be checked automatically.');
  });

  test('a page where all text could not be checked has no value, and the note says so', () => {
    const result = contrast(counts(0, 0, 3));
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('3 text elements could not be checked automatically.');
    expect(result.measurement).toMatchObject({ applicable: false, needsReview: 3 });
  });
});

describe('the note for needs-review elements in other criteria', () => {
  test('A1 mentions images that could not be checked', () => {
    expect(MEASURES.A1(counts(6, 2, 4)).note).toBe('2 of 8 images have no alternative text. 4 images could not be checked automatically.');
  });

  test('a generic share uses its own words', () => {
    const options = { noun: 'box', nounPlural: 'boxes', problem: 'a problem', emptyNote: 'None.' };
    expect(measureShare(counts(1, 0, 2), options).note).toBe('2 boxes could not be checked automatically.');
  });
});

describe('the Accessibility results with A2', () => {
  const rule = (id, nodeCount) => ({ id, impact: null, help: '', helpUrl: '', tags: [], nodeCount });
  const axe = (overrides = {}) => ({
    axeVersion: '4.13.0',
    violations: [rule('color-contrast', 3)],
    incomplete: [rule('color-contrast', 2)],
    passes: [rule('color-contrast', 9), rule('image-alt', 1)],
    inapplicable: [],
    ...overrides,
  });
  const byCode = (results) => Object.fromEntries(results.map((r) => [r.criterionCode, r]));

  test('A2 gets its percentage and its note', () => {
    const a2 = byCode(buildResults(axe())).A2;
    expect(a2.measuredValue).toBe(75);
    expect(a2.note).toBe('3 of 12 text elements have too little contrast. 2 text elements could not be checked automatically.');
    expect(a2.details.counts).toEqual({ failed: 3, needsReview: 2, passed: 9 });
  });

  test('A2 does not use the rules of other criteria', () => {
    const a2 = byCode(buildResults(axe({ violations: [rule('color-contrast', 3), rule('image-alt', 50)] }))).A2;
    expect(a2.details.measurement.failed).toBe(3);
  });

  test('a page without text gives A2 no value', () => {
    const a2 = byCode(buildResults(axe({ violations: [], incomplete: [], passes: [] }))).A2;
    expect(a2.measuredValue).toBeUndefined();
    expect(a2.note).toBe('The page has no visible text to check.');
  });
});