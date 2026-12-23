// The Accessibility module (criteria A1 to A5).
//
// It opens the page in the safe browser, runs axe-core, and returns one result for each
// criterion that axe-core can measure. A3 (keyboard use) comes from our own keyboard test.
// If the page cannot be tested, every criterion says "could not be measured".
// A result holds the evidence in "details". The measured value (a percentage) is added for
// each criterion: all five are done.
const { assertValidModule } = require('./moduleContract');
const { RULES_BY_CRITERION, FAILURE_ONLY_RULES } = require('./accessibilityRules');
const { MEASURES } = require('./accessibilityMeasures');
const { UserError } = require('../services/errors');

// The browser files are loaded only when they are needed, so tests that only
// list the modules do not load Puppeteer.
const defaultWithPage = (...args) => require('../browser/pageLoader').withSafePage(...args);
const defaultAxe = (...args) => require('../browser/axeRunner').runAxe(...args);
const defaultLanguage = (...args) => require('../browser/languageScan').scanLanguage(...args);
const defaultKeyboard = (...args) => require('../browser/keyboardTest').testKeyboard(...args);

const pick = (rules, ids) => rules.filter((rule) => ids.includes(rule.id));
const total = (rules) => rules.reduce((sum, rule) => sum + rule.nodeCount, 0);

// What A4 says about the text scan in its details.
function languageDetails(outcome) {
  if (outcome && outcome.scan) return { measured: true };
  return { measured: false, reason: (outcome && outcome.reason) || 'The language scan was not run.' };
}

// Builds the result of one criterion from the rules that belong to it.
function buildCriterionResult(code, axeResult, languageOutcome) {
  const ids = RULES_BY_CRITERION[code];
  const violations = pick(axeResult.violations, ids);
  const incomplete = pick(axeResult.incomplete, ids);
  const passes = pick(axeResult.passes, ids);
  // Elements that failed, elements axe-core could not decide, elements that passed.
  // The "failure only" rules count only when they fail (see accessibilityRules.js).
  const counted = (rules) => rules.filter((rule) => !FAILURE_ONLY_RULES.includes(rule.id));
  const counts = { failed: total(violations), needsReview: total(counted(incomplete)), passed: total(counted(passes)) };

  // The measured value (a percentage), if this criterion already has a measurement.
  const measure = MEASURES[code];
  const measured = measure ? measure(counts, { violations, languageScan: languageOutcome && languageOutcome.scan ? languageOutcome.scan : null }) : {};

  const result = {
    criterionCode: code,
    details: {
      source: 'axe-core',
      measured: true,
      axeVersion: axeResult.axeVersion,
      rules: [...ids],
      counts,
      ...(measured.measurement ? { measurement: measured.measurement } : {}),
      ...(code === 'A4' ? { languageScan: languageDetails(languageOutcome), evidence: measured.evidence || null } : {}),
      violations,
      incomplete,
      passes,
      inapplicable: axeResult.inapplicable.filter((id) => ids.includes(id)),
    },
  };
  if (measured.measuredValue !== undefined) result.measuredValue = measured.measuredValue;
  if (measured.note) result.note = measured.note;
  return result;
}

// A3 (keyboard use) is measured by our own test, not by axe-core.
// "outcome" is either { summary } (the result of the keyboard test) or { reason } (it could not run).
const KEYBOARD_SOURCE = 'keyboard-test';

function buildKeyboardResult(outcome) {
  if (!outcome || !outcome.summary) {
    const reason = (outcome && outcome.reason) || 'The keyboard test was not run.';
    return { criterionCode: 'A3', note: reason, details: { source: KEYBOARD_SOURCE, measured: false, reason } };
  }
  const { measuredValue, note, measurement, evidence } = outcome.summary;
  const result = {
    criterionCode: 'A3',
    details: { source: KEYBOARD_SOURCE, measured: true, measurement, evidence },
  };
  if (measuredValue !== undefined) result.measuredValue = measuredValue;
  if (note) result.note = note;
  return result;
}

// The results of all five criteria, in the order A1 to A5.
function buildResults(axeResult, keyboardOutcome, languageOutcome) {
  const byCode = {};
  for (const code of Object.keys(RULES_BY_CRITERION)) byCode[code] = buildCriterionResult(code, axeResult, languageOutcome);
  byCode.A3 = buildKeyboardResult(keyboardOutcome);
  return Object.keys(byCode).sort().map((code) => byCode[code]);
}

// When the page cannot be tested (it does not load, the server is busy, the test took too
// long), each criterion gets a result that says "could not be measured" and why.
// The scan continues, and the other modules are not affected.
function buildUnmeasuredResults(reason) {
  const codes = [...Object.keys(RULES_BY_CRITERION), 'A3'].sort();
  return codes.map((code) => ({
    criterionCode: code,
    note: reason,
    details: { source: code === 'A3' ? KEYBOARD_SOURCE : 'axe-core', measured: false, reason },
  }));
}

// withPage, axe, language and keyboard can be replaced, so the tests can run without Chrome.
function createAccessibilityModule({ withPage = defaultWithPage, axe = defaultAxe, language = defaultLanguage, keyboard = defaultKeyboard } = {}) {
  const mod = {
    name: 'Accessibility',
    dimension: 'Accessibility',
    criteria: ['A1', 'A2', 'A3', 'A4', 'A5'],
    async run(context) {
      let measured;
      try {
        measured = await withPage(context.finalUrl.href, async ({ page }) => {
          const axeResult = await axe(page);
          // The language scan only reads the page. If it fails, A4 is measured from axe-core alone.
          let languageOutcome;
          try {
            languageOutcome = { scan: await language(page) };
          } catch (err) {
            if (!(err instanceof UserError)) throw err;
            languageOutcome = { reason: err.message };
          }
          // The keyboard test changes the focus of the page, so it runs last.
          // If only the keyboard test fails, A1, A2, A4 and A5 keep their results.
          let keyboardOutcome;
          try {
            keyboardOutcome = { summary: await keyboard(page) };
          } catch (err) {
            if (!(err instanceof UserError)) throw err;
            keyboardOutcome = { reason: err.message };
          }
          return { axeResult, languageOutcome, keyboardOutcome };
        });
      } catch (err) {
        // A UserError has a message that is safe to show. Any other error is a real
        // problem of the program: it goes on to the orchestrator, which writes it to the log.
        if (err instanceof UserError) return buildUnmeasuredResults(err.message);
        throw err;
      }
      return buildResults(measured.axeResult, measured.keyboardOutcome, measured.languageOutcome);
    },
  };
  assertValidModule(mod);
  return mod;
}

module.exports = { createAccessibilityModule, buildResults, buildKeyboardResult, buildUnmeasuredResults };