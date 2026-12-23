// runs the whole Performance module on a real website, as a scan does, and prints the five results.
// It is used to look at the real numbers (and the real time) before the module is built into a scan on the site.
//
// It uses the same safety checks as a normal scan (address check, redirect check, safe browser).
//
//   node src/browser/checkPerformance.js https://example.com
//   node src/browser/checkPerformance.js https://example.com --desktop
//   node src/browser/checkPerformance.js https://example.com --json result.json
require('dotenv').config({ quiet: true }); // the Google key (CRUX_API_KEY) is read from the .env file
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { createPerformanceModule } = require('../modules/performanceModule');
const { CHECKS, CHECK_NAMES } = require('./mobileLayout');
const { inpContext } = require('../scoring/inpContext');

const TITLES = {
  A11: 'Largest Contentful Paint',
  A12: 'Cumulative Layout Shift',
  A13: 'Interaction to Next Paint',
  A14: 'Mobile use',
  A15: 'Images and page size',
};

// Reads the command line. Returns { input, formFactor, jsonFile } or { error }.
function parseArgs(args) {
  let input = null;
  let jsonFile = null;
  let formFactor = 'mobile';
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      jsonFile = args[i + 1];
      i += 1;
    } else if (args[i] === '--desktop') {
      formFactor = 'desktop';
    } else if (args[i] === '--mobile') {
      formFactor = 'mobile';
    } else if (args[i].startsWith('--')) {
      return { error: `Unknown option: ${args[i]}` };
    } else if (input === null) {
      input = args[i];
    } else {
      return { error: 'Only one address can be checked at a time.' };
    }
  }
  if (input === null) return { error: 'The address is missing.' };
  return { input, formFactor, jsonFile };
}

// The value of one result, in words.
function describeValue(result) {
  const details = result.details || {};
  if (details.measured === false) return `not measured (${result.note || details.reason || 'no reason given'})`;
  if (typeof result.measuredValue !== 'number') return 'no value yet';
  const measurement = details.measurement || {};
  if (measurement.unit === 'checks') return `${result.measuredValue} of ${measurement.total} checks passed`;
  const unitNames = { milliseconds: 'ms', megabytes: 'MB' };
  const unit = measurement.unit === 'score' || !measurement.unit ? '' : ` ${unitNames[measurement.unit] || measurement.unit}`;
  const bound = measurement.lowerBound ? ' (or more)' : measurement.upperBound ? ' (or less)' : '';
  // A13 has two sources: say which one the value is from.
  let source = '';
  if (measurement.source === 'field') source = measurement.level === 'site' ? ' (real visitors, whole site)' : ' (real visitors, this page)';
  else if (measurement.source === 'lab') source = ' (lab test)';
  return `${result.measuredValue}${unit}${bound}${source}`;
}

// The values of every Lighthouse run behind A11, A12 and A15 (the middle value is the result), one line for each.
function describeRuns(results) {
  const names = { A11: 'seconds', A12: '', A15: 'MB' };
  const lines = [];
  for (const result of results) {
    const runs = result.details && result.details.measurement && result.details.measurement.runs;
    if (!runs || !Array.isArray(runs.values)) continue;
    const list = runs.values.map((value) => (value === null ? 'none' : value)).join(', ');
    const spread = typeof runs.spreadPercent === 'number' ? `, spread ${runs.spreadPercent}%` : '';
    const lostText = runs.insightsLostRuns > 0 ? `, ${runs.insightsLostRuns} run${runs.insightsLostRuns === 1 ? '' : 's'} could not build the Lighthouse insight audits` : '';
    const stop = runs.stopped === 'time' ? ', no more runs: not enough time left' : runs.stopped === 'failed' ? ', a later run failed and was ignored' : '';
    lines.push(`${result.criterionCode} Lighthouse runs${names[result.criterionCode] ? ` (${names[result.criterionCode]})` : ''}: ${list}  (${runs.count} run${runs.count === 1 ? '' : 's'}, the middle value is kept, run ${runs.chosenRun}${spread}${lostText}${stop})`);
  }
  return lines;
}

const percent = (fraction) => (typeof fraction === 'number' ? `${Math.round(fraction * 1000) / 10}%` : '?');

// The real visitor data and the lab value of A13, in two lines.
function describeSources(a13) {
  const details = a13.details || {};
  const lines = [];
  if (details.field) {
    const field = details.field;
    if (field.available) {
      const period = field.periodFirst && field.periodLast ? `, ${field.periodFirst} to ${field.periodLast}` : '';
      lines.push(`Real visitors (Chrome UX Report${period}): INP ${field.p75Ms} ms for ${field.level === 'site' ? 'the whole site' : 'this page'}, good ${percent(field.good)} / needs improvement ${percent(field.needsImprovement)} / poor ${percent(field.poor)}`);
    } else {
      lines.push(`Real visitors (Chrome UX Report): not available (${field.message})`);
    }
  }
  // The lab value is the measured value (and the score). When the real visitor value is the fallback, the lab line says why the lab test has no value.
  const lab = details.lab || (details.measurement && details.measurement.source === 'lab' ? details.measurement : null);
  if (lab) {
    lines.push(lab.measured === false ? `Lab test: not measured (${lab.reason})` : `Lab test: INP ${lab.valueMs} ms${lab.lowerBound ? ' (or more)' : ''}`);
  }
  const comparison = inpContext(details);
  if (comparison) lines.push(comparison.text);
  return lines;
}

const megabytes = (bytes) => (typeof bytes === 'number' ? `${Math.round(bytes / 1000) / 1000} MB` : '?');
const countText = (item) => (item ? `${item.atLeast ? 'at least ' : ''}${item.count}` : '?');

// The page size and the facts about the images (A15), in a few lines.
function describeImages(a15) {
  const measurement = a15 && a15.details && a15.details.measurement;
  if (!measurement || !measurement.images) return [];
  const images = measurement.images;
  const lines = [''];
  lines.push(`Page size: ${megabytes(measurement.valueBytes)} in ${measurement.requests === null ? '?' : measurement.requests} requests`);
  lines.push(`Images: ${megabytes(images.bytes)} in ${images.requests === null ? '?' : images.requests} requests (${percent(images.shareOfPage)} of the page)`);
  lines.push(`Possible saving with better images: ${megabytes(images.possibleSavingBytes)} (${percent(images.possibleSavingShareOfImages)} of the image size), images to improve: ${countText(images.toImprove)}`);
  lines.push(`Images with a low resolution: ${countText(images.lowResolution)}, images without a width and height: ${countText(images.withoutSize)}`);
  return lines;
}

// The five mobile checks of A14, one line each, with the numbers behind them.
function describeMobile(a14) {
  const layout = a14 && a14.details && a14.details.layout;
  if (!layout && a14 && a14.details && a14.details.cause) return ['', `Mobile layout test: page load failed (${a14.details.cause})`];
  if (!layout) return [];
  const lines = [''];
  const mark = (name) => (layout.checks[name].passed ? 'passed' : 'NOT passed');
  const widthsText = layout.widths.map((item) => `${item.width}${item.scrollsSideways ? ' (sideways scrolling, ' + item.overflowPx + ' px too wide)' : item.clipsSideways && item.overflowPx > 1 ? ' (content cut off, not scrollable)' : ''}`).join(', ');
  const viewportReasons = { missing: 'there is no viewport tag', 'fixed-width': 'the viewport tag has a fixed width', 'wider-than-screen': 'the page is wider than the screen' };
  const zoomReasons = { 'user-scalable-no': 'zooming is switched off', 'maximum-scale-low': 'the zoom is limited' };
  const detail = {
    viewport: layout.checks.viewport.reason ? viewportReasons[layout.checks.viewport.reason] || layout.checks.viewport.reason : 'the page uses the width of the screen',
    zoom: layout.checks.zoom.reason ? zoomReasons[layout.checks.zoom.reason] || layout.checks.zoom.reason : 'visitors can zoom',
    reflow: `widths ${widthsText}`,
    tap: layout.checks.tap.applicable
      ? `${layout.tap.violations} of ${layout.tap.considered} buttons, links and fields are smaller than ${layout.checks.tap.minPx} px (${layout.tap.belowComfortable} are smaller than 44 px)`
      : 'no buttons, links or fields to look at',
    text: layout.checks.text.applicable ? `${Math.round(layout.checks.text.smallShare * 1000) / 10}% of the text is smaller than ${layout.checks.text.minPx} px` : 'no text to look at',
  };
  for (const name of CHECKS) lines.push(`  ${CHECK_NAMES[name].padEnd(27)} ${mark(name).padEnd(10)} ${detail[name]}`);
  for (const item of layout.tap.examples) lines.push(`    too small: ${item.tag} "${item.label}" ${item.widthPx} x ${item.heightPx} px`);
  for (const item of layout.widths.flatMap((entry) => entry.culprits.map((culprit) => ({ ...culprit, width: entry.width }))).slice(0, 5)) {
    lines.push(`    too wide at ${item.width} px: ${item.tag} "${item.label}" ${item.widthPx} px wide, ${item.beyondPx} px beyond the screen`);
  }
  return lines;
}

// A few plain lines for the command line.
function formatResultsText(results) {
  const lines = [];
  for (const result of results) {
    lines.push(`${result.criterionCode}  ${(TITLES[result.criterionCode] || '').padEnd(27)} ${describeValue(result)}`);
    if (result.note && (result.details || {}).measured !== false) lines.push(`      Note: ${result.note}`);
  }
  const a14 = results.find((result) => result.criterionCode === 'A14');
  lines.push(...describeMobile(a14));
  lines.push(...describeImages(results.find((result) => result.criterionCode === 'A15')));
  const runLines = describeRuns(results);
  if (runLines.length > 0) {
    lines.push('');
    lines.push(...runLines);
  }
  const a13 = results.find((result) => result.criterionCode === 'A13');
  const inp = a13 && a13.details && a13.details.inp;
  const sources = a13 ? describeSources(a13) : [];
  if (sources.length > 0) {
    lines.push('');
    lines.push(...sources);
  }
  if (inp) {
    if (sources.length === 0) lines.push('');
    const runs = inp.runs.map((run) => (run.inpMs === null ? 'none' : `${run.inpMs}${run.lowerBound ? '+' : ''}`)).join(', ');
    lines.push(`INP runs (ms): ${runs}  (${inp.runCount} run${inp.runCount === 1 ? '' : 's'}, the middle value is kept)`);
    // "reliable" belongs to the lab test (the value of real visitors comes from Google and is always based on many visitors).
    const labInfo = a13.details.measurement && a13.details.measurement.source === 'lab' ? a13.details.measurement : a13.details.lab;
    if (labInfo && labInfo.measured !== false) lines.push(`INP interactions measured: ${inp.interactionCount}, reliable: ${labInfo.reliable ? 'yes' : 'no'}`);
    if (inp.stopped) lines.push(`INP test stopped early: ${inp.stopped}`);
    for (const item of inp.slowest) {
      lines.push(`  ${String(item.durationMs).padStart(5)} ms  ${item.action.padEnd(5)} ${item.tag} "${item.label}"  (waiting ${item.inputDelayMs} + handlers ${item.processingMs} + drawing ${item.presentationMs})`);
    }
    lines.push(`INP stopped for safety: ${inp.blocked.navigations} page changes, ${inp.blocked.writes} requests that write data`);
  }
  return lines.join('\n');
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkPerformance.js https://example.com [--desktop] [--json result.json]');
    process.exitCode = 1;
    return;
  }
  const { input, formFactor, jsonFile } = parsed;
  const format = validateUrlFormat(input);
  if (!format.ok) {
    console.log(`The address is not accepted: ${format.error}`);
    process.exitCode = 1;
    return;
  }
  const started = Date.now();
  try {
    const finalUrl = await followRedirects(format.url);
    const mod = createPerformanceModule({ formFactor });
    const results = await mod.run({ scanId: 'manual-check', startUrl: format.url, finalUrl });
    console.log(`Setting: ${formFactor}`);
    console.log(formatResultsText(results));
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify(results, null, 2));
      console.log(`The result was saved in ${jsonFile}`);
    }
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs, formatResultsText, describeValue, describeRuns };
