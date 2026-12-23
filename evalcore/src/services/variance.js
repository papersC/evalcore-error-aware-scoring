// How much do the Performance values change from one test to the next?
//
// Lighthouse and our own tests run on a real computer, so the same page gives a little different values every time.
// This file turns the results of several runs into numbers that show it: the lowest, the middle and the highest value,
// and the spread between them. It is used by the manual check (src/browser/checkVariance.js). It has no browser and no network.

const CRITERIA = ['A11', 'A12', 'A13', 'A14', 'A15'];

const LABELS = {
  A11: { name: 'Largest Contentful Paint', unit: 's' },
  A12: { name: 'Cumulative Layout Shift', unit: '' },
  A13: { name: 'INP (lab test)', unit: 'ms' },
  A14: { name: 'Mobile checks passed', unit: 'of 5' },
  A15: { name: 'Page size', unit: 'MB' },
};

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);

// The numbers of one run. A13 is the LAB value of the INP test (the value of real visitors does not change from test to
// test, so it is not part of this). null means that the run gave no value for that criterion.
function valuesOfRun(results) {
  const values = Object.fromEntries(CRITERIA.map((code) => [code, null]));
  for (const result of Array.isArray(results) ? results : []) {
    if (!result || !CRITERIA.includes(result.criterionCode)) continue;
    const details = result.details || {};
    if (result.criterionCode === 'A13') {
      // The lab value is the measured value when there is no data of real visitors, and is kept in details.lab otherwise.
      const lab = details.measurement && details.measurement.source === 'lab' ? details.measurement : details.lab;
      values.A13 = lab && lab.measured !== false && isNumber(lab.valueMs) ? lab.valueMs : null;
    } else if (isNumber(result.measuredValue) && details.measured !== false) {
      values[result.criterionCode] = result.measuredValue;
    }
  }
  return values;
}

// The middle value. With an even number of values, the mean of the two in the middle.
function median(sorted) {
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

// One criterion over all runs. "spreadPercent" is (highest - lowest) / middle value.
function summarize(values) {
  const used = (Array.isArray(values) ? values : []).filter(isNumber);
  if (used.length === 0) return { runs: Array.isArray(values) ? values.length : 0, used: 0, min: null, median: null, max: null, spread: null, spreadPercent: null, values: Array.isArray(values) ? values.map((v) => (isNumber(v) ? v : null)) : [] };
  const sorted = [...used].sort((a, b) => a - b);
  const middle = median(sorted);
  const min = sorted[0];
  const max = sorted[sorted.length - 1];
  return {
    runs: values.length,
    used: used.length,
    min,
    median: round(middle, 4),
    max,
    spread: round(max - min, 4),
    spreadPercent: middle > 0 ? round(((max - min) / middle) * 100, 1) : null,
    values: values.map((v) => (isNumber(v) ? v : null)),
  };
}

// The report of all runs: one summary for each criterion.
function buildReport(runsResults) {
  const runs = (Array.isArray(runsResults) ? runsResults : []).map(valuesOfRun);
  const criteria = {};
  for (const code of CRITERIA) criteria[code] = summarize(runs.map((run) => run[code]));
  return { runs: runs.length, criteria };
}

const text = (value, digits = 3) => (value === null ? '-' : String(round(value, digits)));

// Plain lines for the command line.
function formatReport(report) {
  const lines = [`Runs: ${report.runs}`, ''];
  lines.push(`${'Criterion'.padEnd(26)}${'lowest'.padStart(9)}${'middle'.padStart(9)}${'highest'.padStart(9)}${'spread'.padStart(10)}  values`);
  for (const code of CRITERIA) {
    const item = report.criteria[code];
    const label = LABELS[code];
    const spread = item.spreadPercent === null ? '-' : `${item.spreadPercent}%`;
    const missing = item.used < item.runs ? `  (${item.runs - item.used} run${item.runs - item.used === 1 ? '' : 's'} without a value)` : '';
    lines.push(`${`${code} ${label.name}`.padEnd(26)}${text(item.min).padStart(9)}${text(item.median).padStart(9)}${text(item.max).padStart(9)}${spread.padStart(10)}  ${item.values.map((v) => text(v)).join(', ')}${label.unit ? ` ${label.unit}` : ''}${missing}`);
  }
  lines.push('');
  lines.push('The spread is (highest - lowest) / middle value. A large spread means that one run is not a safe value.');
  return lines.join('\n');
}

// The values of the single INP runs of one scan, for example "352, 3192, 340", or "" when there were none. They show why the
// middle value of the lab test is what it is.
function inpRunsText(results) {
  const a13 = Array.isArray(results) ? results.find((r) => r && r.criterionCode === 'A13') : null;
  const runs = a13 && a13.details && a13.details.inp && Array.isArray(a13.details.inp.runs) ? a13.details.inp.runs : [];
  return runs.map((run) => (run && typeof run.inpMs === 'number' ? `${run.inpMs}${run.lowerBound ? '+' : ''}` : 'none')).join(', ');
}

module.exports = {
  inpRunsText, valuesOfRun, summarize, buildReport, formatReport, median, CRITERIA, LABELS };
