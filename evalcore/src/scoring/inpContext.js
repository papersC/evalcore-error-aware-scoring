// Compares the INP of our lab test (the score) with the INP of real visitors from Google (shown for comparison).
// The real visitor value covers the last 28 days, so right after a fix it still shows the old state. When the two fall in
// different score bands, the text says so. The score itself never uses the real value (see scoreCriterion.js).
const { LOWER_BANDS } = require('./rubric');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function bandScore(ms) {
  for (const band of LOWER_BANDS.A13) if (ms < band.below) return band.score;
  return 0;
}

// Input: the details of an A13 result. Output: null (nothing to compare) or { labMs, realMs, labScore, realScore, differs, text }.
function inpContext(details) {
  if (!isObject(details) || !isObject(details.measurement) || details.measurement.source !== 'lab') return null;
  const real = details.realVisitors;
  if (!isObject(real) || typeof real.valueMs !== 'number' || !Number.isFinite(real.valueMs)) return null;
  const labMs = Math.round(details.measurement.valueMs);
  const realMs = Math.round(real.valueMs);
  const labScore = bandScore(labMs);
  const realScore = bandScore(realMs);
  const differs = labScore !== realScore;
  const where = real.level === 'site' ? 'real visitors of the whole site' : 'real visitors';
  const text = `For comparison, ${where} (last 28 days, Google): ${realMs} ms. ` + (differs
    ? 'This falls in a different score band than the lab test. The real visitor data covers 28 days and may not include recent changes to the page.'
    : 'This falls in the same score band as the lab test.');
  return { labMs, realMs, labScore, realScore, differs, text };
}

module.exports = { inpContext };
