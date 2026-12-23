// Turns the counts of axe-core into the measured value of a criterion.
//
// A module only MEASURES. The score from 0 to 5 is given later by the Scoring Engine
// (Sprint 5), using the rubric of the project. So the value here is a plain percentage.

function assertCount(name, value) {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`The count "${name}" must be a whole number of 0 or more.`);
  }
}

// The percentage is cut to two decimals and never rounded up, so a value just below a
// limit of the rubric (for example 89.996) can never be shown as the limit (90).
// It uses whole numbers for the calculation, so there are no small calculation errors.
function percentFloor(part, whole) {
  return Math.floor((part * 10000) / whole) / 100;
}

// The share of tested elements that passed.
//   counts   { failed, needsReview, passed } from axe-core
//   noun     what the elements are, for the note: 'image' or 'text element'
//   problem  what is wrong with a failed element, for the note: 'no alternative text'
//
// Elements that axe-core could not decide ("needs review") are not counted as passed or
// failed. Their number is kept in the measurement and named in the note, so nothing is hidden.
// If there is nothing to test, there is no value: the criterion does not apply to the page.
function measureShare(counts, { noun, nounPlural = `${noun}s`, problem, emptyNote }) {
  assertCount('failed', counts.failed);
  assertCount('passed', counts.passed);
  assertCount('needsReview', counts.needsReview);

  const total = counts.passed + counts.failed;
  const measurement = {
    unit: 'percent',
    applicable: total > 0,
    total,
    passed: counts.passed,
    failed: counts.failed,
    needsReview: counts.needsReview,
  };

  // The sentence about the elements that could not be checked, if there are any.
  const reviewNote =
    counts.needsReview > 0
      ? `${counts.needsReview} ${counts.needsReview === 1 ? noun : nounPlural} could not be checked automatically.`
      : null;

  if (total === 0) return { measurement, note: reviewNote || emptyNote };

  const result = { measuredValue: percentFloor(counts.passed, total), measurement };
  const sentences = [];
  if (counts.failed > 0) {
    const name = total === 1 ? noun : nounPlural;
    const verb = counts.failed === 1 ? 'has' : 'have';
    sentences.push(`${counts.failed} of ${total} ${name} ${verb} ${problem}.`);
  }
  if (reviewNote) sentences.push(reviewNote);
  if (sentences.length > 0) result.note = sentences.join(' ');
  return result;
}

// One function for each criterion that has a measurement (A3 has its own test, see keyboardMeasure.js).
// The second argument holds more information from the module: the failed rules and the
// result of the text scan (only A4 uses it).
const MEASURES = {
  A1: (counts) =>
    measureShare(counts, {
      noun: 'image',
      problem: 'no alternative text',
      emptyNote: 'The page has no images, so there is nothing to describe.',
    }),
  // Text with enough contrast (min 4.5:1, or 3:1 for large text; axe-core applies the right limit).
  A2: (counts) =>
    measureShare(counts, {
      noun: 'text element',
      problem: 'too little contrast',
      emptyNote: 'The page has no visible text to check.',
    }),
  // Every button, link and form field needs a name that a screen reader can read.
  // The rules also fail a form field that has two labels that disagree, so the note says "unclear".
  A5: (counts) =>
    measureShare(counts, {
      noun: 'interactive element',
      problem: 'a missing or unclear label',
      emptyNote: 'The page has no buttons, links or form fields to label.',
    }),
};

module.exports = { measureShare, percentFloor, MEASURES };

// A4 needs measureLanguage, and measureLanguage needs percentFloor from this file.
// So A4 is added after the export, to avoid a circular import problem.
MEASURES.A4 = (counts, extra = {}) => require('./languageMeasure').measureLanguage({ counts, violations: extra.violations, scan: extra.languageScan });