// Turns the results of the Accessibility module into plain text, for the manual
// comparison with other tools (the axe DevTools extension and a manual keyboard test).
// It has no browser code, so it is tested without Chrome.
const { presentResults } = require('../services/resultPresenter');

const NAMES = {
  A1: 'Alternative text for images',
  A2: 'Colour contrast',
  A3: 'Keyboard navigation and focus',
  A4: 'Language attributes',
  A5: 'Labels of buttons, links and fields',
};

const pad = (text, width) => String(text).padEnd(width);
const AXE_CRITERIA = ['A1', 'A2', 'A4', 'A5'];

// The rows are shaped like the rows of the database, so the same presenter can be used.
function toRows(results) {
  return results.map((result) => ({
    code: result.criterionCode,
    name: NAMES[result.criterionCode] || result.criterionCode,
    measured_value: result.measuredValue === undefined ? null : result.measuredValue,
    note: result.note || null,
    details: result.details,
  }));
}

// The numbers that the axe DevTools extension also shows, for each rule that failed.
function axeCounts(result) {
  const details = result.details || {};
  const lines = [];
  for (const rule of details.violations || []) lines.push(`    failed: ${rule.id} = ${rule.nodeCount} ${rule.nodeCount === 1 ? 'element' : 'elements'}`);
  for (const rule of details.incomplete || []) lines.push(`    needs review: ${rule.id} = ${rule.nodeCount} ${rule.nodeCount === 1 ? 'element' : 'elements'}`);
  return lines;
}

function keyboardCounts(result) {
  const m = (result.details && result.details.measurement) || {};
  if (!result.details || result.details.measured === false || m.interactive === undefined) return [];
  return [
    `    interactive elements: ${m.interactive}, reached with Tab: ${m.reachable}, focus indicator checked: ${m.tested}, visible: ${m.focusVisible}`,
    `    keyboard trap: ${m.trap ? 'yes' : 'no'}, test stopped early: ${m.truncated ? 'yes' : 'no'}, Tab presses: ${m.presses}`,
    ...(m.elapsedMs ? [`    time of the keyboard test: ${(m.elapsedMs / 1000).toFixed(1)} s (finding the elements: ${((m.setupMs || 0) / 1000).toFixed(1)} s)${m.scattered ? ', tested ' + m.interactive + ' of ' + m.totalInteractive + ' elements' : ''}`] : []),
  ];
}

// The text scan of A4 (Arabic and Latin text blocks). axe-core does not see these.
function languageCounts(result) {
  const text = result.details && result.details.measurement && result.details.measurement.text;
  if (!text || text.scanned === false) return ['    text scan: not done'];
  return [
    `    text scan: Arabic blocks ${text.arabicBlocks} (wrong language ${text.arabicLanguage.failed}, not right to left ${text.arabicDirection.failed}), Latin blocks ${text.latinBlocks} (marked Arabic ${text.latinLanguage.failed})`,
  ];
}

// results   what createAccessibilityModule().run() returns
// options   { seconds, evidenceItems }
function formatReport({ url, finalUrl, results, seconds }, { evidenceItems = 3 } = {}) {
  const out = [];
  out.push(`Website:        ${url}`);
  if (finalUrl && finalUrl !== url) out.push(`Final address:  ${finalUrl}`);
  if (seconds !== undefined) out.push(`Time:           ${seconds.toFixed(1)} s`);
  out.push('');
  out.push(`${pad('Code', 6)}${pad('Criterion', 38)}${pad('Value', 10)}Note`);
  out.push('-'.repeat(100));

  const rows = toRows(results);
  for (const row of rows) {
    const value = row.measured_value === null ? 'n/a' : `${row.measured_value}%`;
    out.push(`${pad(row.code, 6)}${pad(row.name, 38)}${pad(value, 10)}${row.note || ''}`);
  }

  out.push('');
  out.push('Numbers for the comparison (the axe extension shows the same kind of counts; "failed" counts elements):');
  for (const result of results) {
    let lines = [];
    if (result.criterionCode === 'A3') lines = keyboardCounts(result);
    else if (AXE_CRITERIA.includes(result.criterionCode)) lines = axeCounts(result);
    if (result.criterionCode === 'A4' && result.details && result.details.measured !== false) lines = lines.concat(languageCounts(result));
    const counts = result.details && result.details.counts;
    const head = counts ? `  ${result.criterionCode}: failed ${counts.failed}, passed ${counts.passed}, needs review ${counts.needsReview}` : `  ${result.criterionCode}:`;
    out.push(head);
    out.push(...lines);
  }

  out.push('');
  out.push('Evidence (the first elements of each problem):');
  let any = false;
  for (const item of presentResults(rows)) {
    for (const group of item.evidence) {
      any = true;
      out.push(`  ${item.code} - ${group.title}`);
      for (const element of group.items.slice(0, evidenceItems)) {
        out.push(`      ${[element.label, element.selector, element.html].filter(Boolean).join('  ')}`);
      }
      const hidden = group.items.length - Math.min(group.items.length, evidenceItems) + group.more;
      if (hidden > 0) out.push(`      ... and ${hidden} more`);
    }
  }
  if (!any) out.push('  (no problems found)');
  return out.join('\n');
}

// Reads the command line: the address, and the optional "--json file".
// Returns { input, jsonFile } or { error }.
function parseArgs(args) {
  let input = null;
  let jsonFile = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      jsonFile = args[i + 1];
      i += 1;
    } else if (args[i].startsWith('--')) {
      return { error: `Unknown option: ${args[i]}` };
    } else if (input === null) {
      input = args[i];
    } else {
      return { error: 'Only one address can be checked at a time.' };
    }
  }
  if (input === null) return { error: 'The address is missing.' };
  return { input, jsonFile };
}

module.exports = { formatReport, toRows, parseArgs, NAMES };