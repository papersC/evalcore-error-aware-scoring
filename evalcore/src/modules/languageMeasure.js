// The measured value, the note and the evidence of criterion A4 (language attributes).
//
// A4 is measured from two sources:
//   1. axe-core: has the page a lang attribute, is it a real language, do lang and xml:lang
//      agree, and are the lang attributes of single elements valid.
//   2. the text scan (src/browser/languageScan.js): is Arabic text marked with an Arabic
//      language and shown from right to left, and is Latin text not marked as Arabic.
// Every check is one passed or one failed item. The value is passed / (passed + failed),
// as a percentage cut to two decimals, like A1 and A2.
//
// This file has no browser code, so it can be tested without Chrome.
const { percentFloor } = require('./accessibilityMeasures');
const { cleanLabel } = require('./keyboardMeasure');

const plural = (count, one, many) => (count === 1 ? one : many);

// What each axe-core rule says when it fails.
const RULE_SENTENCES = {
  'html-has-lang': () => 'The page has no language attribute (lang).',
  'html-lang-valid': () => 'The language code of the page is not valid.',
  'html-xml-lang-mismatch': () => 'The lang and xml:lang attributes of the page do not match.',
  'valid-lang': (count) => `${count} ${plural(count, 'element has', 'elements have')} an invalid lang attribute.`,
};

const checked = (section) => (section && Number.isInteger(section.checked) ? section.checked : 0);
const failed = (section) => (section && Number.isInteger(section.failed) ? Math.min(section.failed, checked(section)) : 0);

const exampleLabel = (item, extraName) => {
  const label = cleanLabel(item);
  const extra = item && typeof item[extraName] === 'string' ? item[extraName].slice(0, 40) : '';
  return extraName ? { ...label, [extraName]: extra } : label;
};

// counts       { failed, needsReview, passed } of the axe-core rules of A4
// violations   the failed axe-core rules of A4 (each has id and nodeCount)
// scan         the result of scanLanguage(), or null if the scan could not run
function measureLanguage({ counts, violations = [], scan }) {
  const hasScan = Boolean(scan && scan.arabic && scan.latin);
  const arabicLanguage = hasScan ? scan.arabic.language : null;
  const arabicDirection = hasScan ? scan.arabic.direction : null;
  const latinLanguage = hasScan ? scan.latin.language : null;

  const textChecked = checked(arabicLanguage) + checked(arabicDirection) + checked(latinLanguage);
  const textFailed = failed(arabicLanguage) + failed(arabicDirection) + failed(latinLanguage);
  const passed = counts.passed + (textChecked - textFailed);
  const failedTotal = counts.failed + textFailed;
  const total = passed + failedTotal;

  const measurement = {
    unit: 'percent',
    applicable: total > 0,
    total,
    passed,
    failed: failedTotal,
    needsReview: counts.needsReview,
    axe: { passed: counts.passed, failed: counts.failed, needsReview: counts.needsReview },
    text: {
      scanned: hasScan,
      truncated: hasScan ? Boolean(scan.truncated) : false,
      arabicBlocks: hasScan ? scan.arabic.blocks : 0,
      latinBlocks: hasScan ? scan.latin.blocks : 0,
      arabicLanguage: { checked: checked(arabicLanguage), failed: failed(arabicLanguage) },
      arabicDirection: { checked: checked(arabicDirection), failed: failed(arabicDirection) },
      latinLanguage: { checked: checked(latinLanguage), failed: failed(latinLanguage) },
    },
  };

  const evidence = {
    arabicWithoutArabicLanguage: hasScan ? scan.arabic.languageExamples.slice(0, 10).map((item) => exampleLabel(item, 'lang')) : [],
    arabicNotRightToLeft: hasScan ? scan.arabic.directionExamples.slice(0, 10).map((item) => exampleLabel(item, 'direction')) : [],
    latinMarkedArabic: hasScan ? scan.latin.languageExamples.slice(0, 10).map((item) => exampleLabel(item, 'lang')) : [],
  };

  const sentences = [];
  for (const rule of violations) {
    const make = RULE_SENTENCES[rule.id];
    if (make) sentences.push(make(rule.nodeCount));
  }
  if (hasScan) {
    const a = measurement.text;
    if (a.arabicLanguage.failed > 0) {
      sentences.push(
        `${a.arabicLanguage.failed} of ${a.arabicLanguage.checked} Arabic text ${plural(a.arabicLanguage.checked, 'block is', 'blocks are')} not marked with an Arabic language (lang).`
      );
    }
    if (a.arabicDirection.failed > 0) {
      sentences.push(
        `${a.arabicDirection.failed} of ${a.arabicDirection.checked} Arabic text ${plural(a.arabicDirection.checked, 'block is', 'blocks are')} not shown from right to left.`
      );
    }
    if (a.latinLanguage.failed > 0) {
      sentences.push(
        `${a.latinLanguage.failed} of ${a.latinLanguage.checked} Latin text ${plural(a.latinLanguage.checked, 'block is', 'blocks are')} marked with an Arabic language.`
      );
    }
    if (a.truncated) sentences.push('The page has a lot of text, so only the first part was checked.');
  } else {
    sentences.push('The check of the text language and direction could not run, so only the lang attributes were measured.');
  }
  if (counts.needsReview > 0) {
    sentences.push(`${counts.needsReview} language ${plural(counts.needsReview, 'element', 'elements')} could not be checked automatically.`);
  }

  if (total === 0) {
    return { measurement, evidence, note: sentences.length > 0 ? sentences.join(' ') : 'The page has no language settings to check.' };
  }
  const result = { measuredValue: percentFloor(passed, total), measurement, evidence };
  if (sentences.length > 0) result.note = sentences.join(' ');
  return result;
}

module.exports = { measureLanguage };