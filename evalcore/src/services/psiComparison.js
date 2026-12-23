// Puts the values of our Performance module next to the values of Google PageSpeed Insights (see psiClient.js).
// No browser and no network here.

const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const round = (value, digits) => Math.round(value * 10 ** digits) / 10 ** digits;

// The values of our module that PageSpeed Insights also has.
function ourValues(results) {
  const byCode = Object.fromEntries((Array.isArray(results) ? results : []).filter((r) => r && r.criterionCode).map((r) => [r.criterionCode, r]));
  const value = (code) => (byCode[code] && (byCode[code].details || {}).measured !== false && isNumber(byCode[code].measuredValue) ? byCode[code].measuredValue : null);
  const a13 = byCode.A13 && byCode.A13.details ? byCode.A13.details : {};
  const fieldMeasurement = a13.measurement && a13.measurement.source === 'field' ? a13.measurement : null;
  return { lcpSeconds: value('A11'), cls: value('A12'), totalMegabytes: value('A15'), fieldInpMs: fieldMeasurement && isNumber(fieldMeasurement.valueMs) ? fieldMeasurement.valueMs : null };
}

const ROWS = [
  { key: 'lcpSeconds', label: 'A11 Largest Contentful Paint', unit: 's', digits: 3 },
  { key: 'cls', label: 'A12 Cumulative Layout Shift', unit: '', digits: 4 },
  { key: 'totalMegabytes', label: 'A15 Page size', unit: 'MB', digits: 3 },
  { key: 'fieldInpMs', label: 'A13 INP of real visitors', unit: 'ms', digits: 0 },
];

// One row for each value: ours, theirs, the difference, and the difference in percent of theirs.
function compare(results, psi) {
  const ours = ourValues(results);
  const theirs = psi && psi.available === true ? psi : {};
  return ROWS.map((row) => {
    const a = isNumber(ours[row.key]) ? ours[row.key] : null;
    const b = isNumber(theirs[row.key]) ? theirs[row.key] : null;
    const difference = a !== null && b !== null ? round(a - b, row.digits + 1) : null;
    const percent = difference !== null && b > 0 ? round((difference / b) * 100, 1) : null;
    return { key: row.key, label: row.label, unit: row.unit, ours: a, psi: b, difference, differencePercent: percent };
  });
}

const cell = (value, unit) => (value === null ? '-' : `${value}${unit ? ` ${unit}` : ''}`);

function formatComparison(rows, psi) {
  const lines = [];
  lines.push(`${'Value'.padEnd(32)}${'EvalCore'.padStart(14)}${'PageSpeed'.padStart(14)}${'difference'.padStart(14)}${'in %'.padStart(9)}`);
  for (const row of rows) {
    const difference = row.difference === null ? '-' : `${row.difference > 0 ? '+' : ''}${row.difference}${row.unit ? ` ${row.unit}` : ''}`;
    const percent = row.differencePercent === null ? '-' : `${row.differencePercent > 0 ? '+' : ''}${row.differencePercent}%`;
    lines.push(`${row.label.padEnd(32)}${cell(row.ours, row.unit).padStart(14)}${cell(row.psi, row.unit).padStart(14)}${difference.padStart(14)}${percent.padStart(9)}`);
  }
  if (psi && psi.available === true) {
    lines.push('');
    lines.push(`PageSpeed Insights: Lighthouse ${psi.lighthouseVersion || '?'}, tested ${psi.fetchTime || '?'}${psi.fieldLevel === 'site' ? ', real visitors: whole site' : ''}`);
  } else {
    lines.push('');
    lines.push(`PageSpeed Insights: not available (${(psi && psi.message) || 'no answer'})`);
  }
  lines.push('Both are lab tests on different computers, so small differences are normal. Look at the size of the difference, and run the check more than once.');
  return lines.join('\n');
}

module.exports = { compare, formatComparison, ourValues, ROWS };
