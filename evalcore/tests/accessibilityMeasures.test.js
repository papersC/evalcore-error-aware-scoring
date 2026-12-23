// Tests for the measured values of the Accessibility criteria (no Chrome needed).
const { measureShare, percentFloor, MEASURES } = require('../src/modules/accessibilityMeasures');
const { buildResults } = require('../src/modules/accessibilityModule');

const counts = (passed, failed, needsReview = 0) => ({ passed, failed, needsReview });
const images = (c) => MEASURES.A1(c);

describe('percentFloor', () => {
  test.each([
    [1, 3, 33.33],
    [2, 3, 66.66], // not 66.67: a value is never rounded up
    [29, 30, 96.66],
    [9999, 10000, 99.99],
    [899, 1000, 89.9],
    [1, 1, 100],
    [0, 7, 0],
    [7, 10, 70],
  ])('%i of %i is %f', (part, whole, expected) => {
    expect(percentFloor(part, whole)).toBe(expected);
  });

  test('a value just below a limit stays below it', () => {
    // 8999 of 10000 is 89.99, so it must never be shown as 90.
    expect(percentFloor(89996, 100000)).toBe(89.99);
    expect(percentFloor(89996, 100000)).toBeLessThan(90);
  });
});

describe('A1: alternative text for images', () => {
  test('is the percentage of images that have a text alternative', () => {
    const result = images(counts(8, 2));
    expect(result.measuredValue).toBe(80);
    expect(result.measurement).toEqual({ unit: 'percent', applicable: true, total: 10, passed: 8, failed: 2, needsReview: 0 });
  });

  test('says how many images have no alternative text', () => {
    expect(images(counts(8, 2)).note).toBe('2 of 10 images have no alternative text.');
    expect(images(counts(1, 1)).note).toBe('1 of 2 images has no alternative text.');
    expect(images(counts(0, 1)).note).toBe('1 of 1 image has no alternative text.');
  });

  test('is 100 and has no note when every image has a text alternative', () => {
    const result = images(counts(12, 0));
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
  });

  test('is 0 when no image has a text alternative', () => {
    expect(images(counts(0, 5)).measuredValue).toBe(0);
  });

  test('has no value when the page has no images, and says why', () => {
    const result = images(counts(0, 0));
    expect(result.measuredValue).toBeUndefined();
    expect(result.measurement).toMatchObject({ applicable: false, total: 0 });
    expect(result.note).toBe('The page has no images, so there is nothing to describe.');
  });

  test('does not count images that axe-core could not decide, but keeps their number', () => {
    const result = images(counts(6, 2, 4));
    expect(result.measuredValue).toBe(75);
    expect(result.measurement.total).toBe(8);
    expect(result.measurement.needsReview).toBe(4);
  });

  test('only images that need a review give no value but keep the number', () => {
    const result = images(counts(0, 0, 3));
    expect(result.measuredValue).toBeUndefined();
    expect(result.measurement).toMatchObject({ applicable: false, needsReview: 3 });
  });
});

describe('measureShare', () => {
  const options = { noun: 'text element', problem: 'weak contrast', emptyNote: 'Nothing to test.' };

  test('uses its own words in the note', () => {
    expect(measureShare(counts(3, 1), options).note).toBe('1 of 4 text elements has weak contrast.');
  });

  test('uses a given plural', () => {
    expect(measureShare(counts(3, 2), { ...options, noun: 'box', nounPlural: 'boxes' }).note).toBe('2 of 5 boxes have weak contrast.');
  });

  test.each([
    ['a negative number', counts(-1, 0)],
    ['a decimal number', counts(1.5, 0)],
    ['text', counts('3', 0)],
    ['a missing number', { passed: 1, failed: 0 }],
  ])('refuses counts with %s', (label, wrong) => {
    expect(() => measureShare(wrong, options)).toThrow(/whole number/);
  });
});

describe('the Accessibility results with a measured value', () => {
  const rule = (id, nodeCount) => ({ id, impact: null, help: '', helpUrl: '', tags: [], nodeCount });
  const axe = (overrides = {}) => ({
    axeVersion: '4.13.0',
    violations: [rule('image-alt', 2)],
    incomplete: [],
    passes: [rule('image-alt', 10), rule('html-has-lang', 1)],
    inapplicable: [],
    ...overrides,
  });
  const byCode = (results) => Object.fromEntries(results.map((r) => [r.criterionCode, r]));

  test('A1 gets its percentage, its note and its measurement', () => {
    const a1 = byCode(buildResults(axe())).A1;
    expect(a1.measuredValue).toBe(83.33);
    expect(a1.note).toBe('2 of 12 images have no alternative text.');
    expect(a1.details.measurement).toMatchObject({ unit: 'percent', total: 12, passed: 10, failed: 2 });
  });

  test('A5 gets its percentage and its note', () => {
    const r = byCode(buildResults(axe({ violations: [rule('button-name', 1)], passes: [rule('label', 3)] })));
    expect(r.A5.measuredValue).toBe(75);
    expect(r.A5.note).toBe('1 of 4 interactive elements has a missing or unclear label.');
    expect(r.A5.details.measurement).toMatchObject({ unit: 'percent', total: 4, passed: 3, failed: 1 });
  });

  test('a page without buttons, links and fields gives A5 no value, but a note', () => {
    const a5 = byCode(buildResults(axe({ violations: [], passes: [] }))).A5;
    expect(a5.measuredValue).toBeUndefined();
    expect(a5.note).toBe('The page has no buttons, links or form fields to label.');
  });

  test('"form-field-multiple-labels" counts only when it fails, so a field is not counted twice', () => {
    // Three fields pass "label" and the same three pass "form-field-multiple-labels": still 3 elements.
    const passed = byCode(buildResults(axe({ violations: [], passes: [rule('label', 3), rule('form-field-multiple-labels', 3)] }))).A5;
    expect(passed.details.counts).toEqual({ failed: 0, needsReview: 0, passed: 3 });
    // A field with two labels that disagree is a failure.
    const failed = byCode(buildResults(axe({ violations: [rule('form-field-multiple-labels', 1)], passes: [rule('label', 2)] }))).A5;
    expect(failed.details.counts).toEqual({ failed: 1, needsReview: 0, passed: 2 });
    // "needs review" of this rule is not counted either.
    const review = byCode(buildResults(axe({ violations: [], incomplete: [rule('form-field-multiple-labels', 2)], passes: [rule('label', 2)] }))).A5;
    expect(review.details.counts.needsReview).toBe(0);
  });

  test('a page without images gives A1 no value, but a note', () => {
    const a1 = byCode(buildResults(axe({ violations: [], passes: [] }))).A1;
    expect(a1.measuredValue).toBeUndefined();
    expect(a1.note).toBe('The page has no images, so there is nothing to describe.');
    expect(a1.details.measurement.applicable).toBe(false);
  });

  test('all the rules of A1 are added together', () => {
    const a1 = byCode(
      buildResults(axe({ violations: [rule('image-alt', 1), rule('input-image-alt', 1), rule('svg-img-alt', 2)], passes: [rule('image-alt', 4), rule('role-img-alt', 2)] }))
    ).A1;
    expect(a1.details.measurement).toMatchObject({ total: 10, failed: 4, passed: 6 });
    expect(a1.measuredValue).toBe(60);
  });
});