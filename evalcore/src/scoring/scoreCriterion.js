// Turns the result of ONE criterion (as a module returned it) into a score from 0 to 5.
// The answer is always one of three kinds:
//   { status: 'scored', score, basis }        the score (an integer from 0 to 5) and a short sentence about how it was found
//   { status: 'not-applicable', reason }      there was nothing to check (no form, no cookies ...): left out of the average
//   { status: 'not-measured', reason }        the check failed or is not built yet: left out of the average, never counted as 0
// The numbers are in rubric.js.
const { PERCENT_BANDS, COOKIE_BANDS, LOWER_BANDS, A16, A17 } = require('./rubric');
const { inpContext } = require('./inpContext');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const clamp = (score) => Math.max(0, Math.min(5, score));

// "context" is an optional extra sentence (A13: the comparison with real visitors). It never changes the score.
const scored = (score, basis, context) => (context ? { status: 'scored', score: clamp(Math.round(score)), basis, context } : { status: 'scored', score: clamp(Math.round(score)), basis });
const notApplicable = (reason) => ({ status: 'not-applicable', reason });
const notMeasured = (reason) => ({ status: 'not-measured', reason });

function higherBands(value, bands) {
  for (const band of bands) {
    if (band.atLeast !== undefined && value >= band.atLeast) return band.score;
    if (band.moreThan !== undefined && value > band.moreThan) return band.score;
  }
  return 0;
}

function lowerBands(value, bands) {
  for (const band of bands) if (value < band.below) return band.score;
  return 0;
}

// The scorers by criterion. Each gets (value, measurement, details) and returns a score with its basis, or a not-measured answer.
const percent = (value) => scored(higherBands(value, PERCENT_BANDS), `${value}%`);

const SCORERS = {
  A1: percent,
  A2: percent,
  A3: percent,
  A4: percent,
  A5: percent,
  A6: (value) => scored(value, `AI rubric level ${value}`),
  A7: (value) => scored(value, `AI rubric level ${value}`),
  A8: (value) => scored(value, `AI rubric level ${value}`),
  A9: (value) => scored(value, `AI rubric level ${value}`),
  A10: (value) => scored(value, `AI rubric level ${value}`),
  A11: (value) => {
    const ms = Math.round(value * 1000);
    return scored(lowerBands(ms, LOWER_BANDS.A11), `${value} s`);
  },
  A12: (value) => {
    const hundredths = Math.round(value * 100);
    return scored(lowerBands(hundredths, LOWER_BANDS.A12), `CLS ${hundredths / 100}`);
  },
  // A13: the score uses the lab value (the middle value of the runs). The value of real visitors only adds a comparison.
  A13: (value, measurement, details) => {
    const ms = Math.round(value);
    const runs = isNumber(measurement.runCount) && measurement.runCount > 1 ? `, middle value of ${measurement.runCount} runs` : '';
    const lab = measurement.source === 'lab';
    const comparison = lab ? inpContext(details) : null;
    return scored(lowerBands(ms, LOWER_BANDS.A13), lab ? `${ms} ms (lab test${runs})` : `${ms} ms (real visitors)`, comparison ? comparison.text : undefined);
  },
  A14: (value, measurement) => {
    const total = isNumber(measurement.total) && measurement.total > 0 ? measurement.total : 5;
    return scored((value / total) * 5, `${value} of ${total} mobile checks passed`);
  },
  A15: (value, measurement) => {
    // Bytes are better than the rounded MB.
    const bytes = isNumber(measurement.valueBytes) ? measurement.valueBytes : value * 1000000;
    const kib = Math.round(bytes / 1024);
    return scored(lowerBands(kib, LOWER_BANDS.A15), `${kib} KiB`);
  },
  A16: (value, measurement) => {
    const checks = isObject(measurement.checks) ? measurement.checks : {};
    const extras = isObject(measurement.extras) ? measurement.extras : {};
    if (measurement.gate === 'no-https') return scored(0, 'No HTTPS');
    if (measurement.gate === 'invalid-certificate') return scored(1, 'The certificate is not valid');
    if (isObject(checks.certificate) && checks.certificate.passed === false && checks.certificate.inconclusive !== true) return scored(1, 'The certificate is not valid');
    if (isObject(checks.https) && checks.https.passed === false && checks.https.inconclusive !== true) return scored(0, 'No HTTPS');
    // A check that could not be judged is not blamed on the website.
    const failedLate = A16.lateChecks.filter((name) => isObject(checks[name]) && checks[name].passed === false && checks[name].inconclusive !== true).length;
    if (failedLate >= 2) return scored(2, 'The expiry check and the redirect check both fail');
    if (failedLate === 1) return scored(3, 'One of the expiry check and the redirect check fails');
    const weak = A16.extraChecks.some((name) => isObject(extras[name]) && extras[name].passed === false && extras[name].inconclusive !== true);
    return weak ? scored(4, 'All checks pass, but an old TLS version or a weak key was found') : scored(5, 'All checks pass and TLS is strong');
  },
  A17: (value, measurement) => {
    const checks = isObject(measurement.checks) ? measurement.checks : null;
    let count = value;
    let total = isNumber(measurement.total) ? measurement.total : 4;
    if (checks && A17.includeExtras && isObject(measurement.extras)) {
      const extraPassed = A17.extras.filter((name) => isObject(measurement.extras[name]) && measurement.extras[name].passed === true).length;
      count = value + extraPassed;
      total += A17.extras.length;
    }
    const score = A17.scoreByCount[Math.max(0, Math.min(6, count))];
    return scored(score, `${count} of ${total} security headers found`);
  },
  // A18 is decided in scoreCriterion() below, before this line is used.
  A18: () => notMeasured('The passive scan cannot find XSS or SQL injection, so this criterion is not scored.'),
  A19: (value, measurement) => {
    const total = isNumber(measurement.total) ? measurement.total : 0;
    if (total <= 0) return notApplicable('The page sets no cookies.');
    const share = (value / total) * 100;
    return scored(higherBands(share, COOKIE_BANDS), `${value} of ${total} cookies have all three protections`);
  },
  A20: (value) => scored(value, `privacy policy level ${value}`),
};

// Input: one result { criterionCode, measuredValue, details, note }. Output: see the top of the file.
function scoreCriterion(result) {
  if (!isObject(result) || typeof result.criterionCode !== 'string') return notMeasured('No result.');
  const code = result.criterionCode;
  const scorer = SCORERS[code];
  if (!scorer) return notMeasured('This criterion has no scoring rule.');
  const details = isObject(result.details) ? result.details : {};
  const measurement = isObject(details.measurement) ? details.measurement : {};

  if (details.measured === false) return notMeasured(details.reason || result.note || 'The check could not be made.');

  // Nothing to check. A page with no slider gets 5 (Appendix A: "No auto-advancing sliders exist").
  if (details.applicable === false || measurement.applicable === false) {
    if (code === 'A9') return scored(5, 'The page has no auto-advancing slider');
    return notApplicable(result.note || 'There was nothing to check on this page.');
  }

  // A18: the passive scan cannot find XSS or SQL injection, so only a finished active scan can give a score.
  if (code === 'A18') {
    if (measurement.mode !== 'active' || measurement.partial !== false || !isNumber(result.measuredValue)) {
      return notMeasured('The passive scan cannot find XSS or SQL injection, so this criterion is not scored.');
    }
    return result.measuredValue > 0
      ? scored(0, `${result.measuredValue} XSS or SQL injection problems found`)
      : scored(5, 'No XSS or SQL injection problem found');
  }

  const value = result.measuredValue === null ? undefined : Number(result.measuredValue);
  if (!isNumber(value)) return notMeasured(result.note || 'There is no measured value.');
  return scorer(value, measurement, details);
}

module.exports = { scoreCriterion, higherBands, lowerBands };