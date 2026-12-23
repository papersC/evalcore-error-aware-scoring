// Tests for the measurement of criterion A4 (no Chrome needed).
const { measureLanguage } = require('../src/modules/languageMeasure');
const { MEASURES } = require('../src/modules/accessibilityMeasures');

const counts = (failed, passed, needsReview = 0) => ({ failed, passed, needsReview });
const violation = (id, nodeCount = 1) => ({ id, nodeCount });
const section = (checked, failedCount, examples = []) => ({ checked, failed: failedCount, examples });

// A text scan as scanLanguage() returns it.
function scan({ arabic = {}, latin = {}, truncated = false } = {}) {
  return {
    truncated,
    arabic: {
      blocks: arabic.blocks || 0,
      language: arabic.language || section(0, 0),
      direction: arabic.direction || section(0, 0),
      languageExamples: arabic.languageExamples || [],
      directionExamples: arabic.directionExamples || [],
    },
    latin: {
      blocks: latin.blocks || 0,
      language: latin.language || section(0, 0),
      languageExamples: latin.languageExamples || [],
    },
  };
}

describe('only axe-core results (a page without Arabic text)', () => {
  test('a page with a valid language gives 100 and no note', () => {
    const r = measureLanguage({ counts: counts(0, 2), scan: scan() });
    expect(r.measuredValue).toBe(100);
    expect(r.note).toBeUndefined();
    expect(r.measurement).toMatchObject({ applicable: true, total: 2, passed: 2, failed: 0 });
  });

  test('a page without a lang attribute gives 0 and says so', () => {
    const r = measureLanguage({ counts: counts(1, 0), violations: [violation('html-has-lang')], scan: scan() });
    expect(r.measuredValue).toBe(0);
    expect(r.note).toBe('The page has no language attribute (lang).');
  });

  test('names each failed rule', () => {
    const r = measureLanguage({
      counts: counts(5, 1),
      violations: [violation('html-lang-valid'), violation('html-xml-lang-mismatch'), violation('valid-lang', 3)],
      scan: scan(),
    });
    expect(r.note).toBe('The language code of the page is not valid. The lang and xml:lang attributes of the page do not match. 3 elements have an invalid lang attribute.');
  });

  test('uses the singular for one element', () => {
    const r = measureLanguage({ counts: counts(1, 2), violations: [violation('valid-lang', 1)], scan: scan() });
    expect(r.note).toBe('1 element has an invalid lang attribute.');
    expect(r.measuredValue).toBe(66.66);
  });

  test('elements that need a review are not counted, but are named', () => {
    const r = measureLanguage({ counts: counts(0, 2, 2), scan: scan() });
    expect(r.measuredValue).toBe(100);
    expect(r.measurement.needsReview).toBe(2);
    expect(r.note).toBe('2 language elements could not be checked automatically.');
  });

  test('a page with nothing to check has no value and a note', () => {
    const r = measureLanguage({ counts: counts(0, 0), scan: scan() });
    expect(r.measuredValue).toBeUndefined();
    expect(r.measurement.applicable).toBe(false);
    expect(r.note).toBe('The page has no language settings to check.');
  });
});

describe('Arabic and Latin text', () => {
  test('good Arabic text (language and direction right) adds only passed checks', () => {
    const r = measureLanguage({ counts: counts(0, 2), scan: scan({ arabic: { blocks: 4, language: section(4, 0), direction: section(4, 0) } }) });
    expect(r.measuredValue).toBe(100);
    expect(r.measurement).toMatchObject({ total: 10, passed: 10, failed: 0 });
    expect(r.measurement.text).toMatchObject({ scanned: true, arabicBlocks: 4 });
  });

  test('Arabic text with the wrong language and direction lowers the value', () => {
    const r = measureLanguage({ counts: counts(0, 2), scan: scan({ arabic: { blocks: 2, language: section(2, 2), direction: section(2, 1) } }) });
    // passed: 2 (axe) + 0 + 1 = 3 ; failed: 2 + 1 = 3
    expect(r.measuredValue).toBe(50);
    expect(r.note).toBe('2 of 2 Arabic text blocks are not marked with an Arabic language (lang). 1 of 2 Arabic text blocks are not shown from right to left.');
  });

  test('Latin text marked as Arabic fails', () => {
    const r = measureLanguage({ counts: counts(0, 2), scan: scan({ latin: { blocks: 1, language: section(1, 1) } }) });
    expect(r.note).toBe('1 of 1 Latin text block is marked with an Arabic language.');
    expect(r.measuredValue).toBe(66.66);
  });

  test('the value is cut to two decimals, never rounded up', () => {
    // 2 of 3 passed -> 66.666... -> 66.66 ; 1 of 3 -> 33.33
    expect(measureLanguage({ counts: counts(1, 2), scan: scan() }).measuredValue).toBe(66.66);
    expect(measureLanguage({ counts: counts(2, 1), scan: scan() }).measuredValue).toBe(33.33);
  });

  test('a truncated scan says so', () => {
    const r = measureLanguage({ counts: counts(0, 1), scan: scan({ truncated: true }) });
    expect(r.note).toBe('The page has a lot of text, so only the first part was checked.');
    expect(r.measurement.text.truncated).toBe(true);
  });

  test('a failed count can never be larger than the checked count', () => {
    const r = measureLanguage({ counts: counts(0, 1), scan: scan({ arabic: { language: { checked: 1, failed: 5 } } }) });
    expect(r.measurement.text.arabicLanguage).toEqual({ checked: 1, failed: 1 });
  });
});

describe('when the text scan could not run', () => {
  test('A4 is measured from axe-core alone and the note says so', () => {
    const r = measureLanguage({ counts: counts(0, 2), scan: null });
    expect(r.measuredValue).toBe(100);
    expect(r.measurement.text.scanned).toBe(false);
    expect(r.note).toBe('The check of the text language and direction could not run, so only the lang attributes were measured.');
  });
});

describe('evidence', () => {
  test('keeps a safe description of the examples', () => {
    const bad = { tag: 'P', text: 'x'.repeat(500), selector: 'p', html: '<p lang="en">\u0007</p>', lang: 'en' };
    const r = measureLanguage({ counts: counts(0, 1), scan: scan({ arabic: { blocks: 1, language: section(1, 1), direction: section(1, 0), languageExamples: [bad] } }) });
    const [example] = r.evidence.arabicWithoutArabicLanguage;
    expect(example.tag).toBe('p');
    expect(example.lang).toBe('en');
    expect(example.text.length).toBeLessThanOrEqual(83);
    expect(example.html).not.toContain('\u0007');
    expect(r.evidence.arabicNotRightToLeft).toEqual([]);
  });

  test('keeps at most ten examples of each kind', () => {
    const many = Array.from({ length: 25 }, () => ({ tag: 'p', text: 'x', selector: 'p', html: '<p>' }));
    const r = measureLanguage({ counts: counts(0, 1), scan: scan({ latin: { blocks: 25, language: section(25, 25), languageExamples: many } }) });
    expect(r.evidence.latinMarkedArabic).toHaveLength(10);
  });

  test('the result can be saved as JSON', () => {
    const r = measureLanguage({ counts: counts(1, 1), violations: [violation('html-has-lang')], scan: scan() });
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

describe('MEASURES.A4', () => {
  test('is connected to the language measurement', () => {
    const r = MEASURES.A4(counts(1, 1), { violations: [violation('html-has-lang')], languageScan: scan() });
    expect(r.measuredValue).toBe(50);
    expect(r.note).toBe('The page has no language attribute (lang).');
  });

  test('works without extra information', () => {
    const r = MEASURES.A4(counts(0, 1));
    expect(r.measuredValue).toBe(100);
    expect(r.measurement.text.scanned).toBe(false);
  });
});