// runs the whole Performance module several times on one website and shows how much the values change
// from one run to the next. It is used to decide how many runs a scan needs.
//
//   node src/browser/checkVariance.js https://example.com
//   node src/browser/checkVariance.js https://example.com --runs 8 [--desktop] [--json variance.json]
//
// Every run now makes up to three Lighthouse runs and takes about 2 to 6 minutes, so five runs take 10 to 30 minutes. The real visitor data of Google is not asked
// for: it does not change from run to run, and this check is about the lab values.
require('dotenv').config({ quiet: true });
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { createPerformanceModule } = require('../modules/performanceModule');
const { buildReport, formatReport, valuesOfRun, inpRunsText } = require('../services/variance');

const DEFAULT_RUNS = 5;
const MAX_RUNS = 10;

// Reads the command line. Returns { input, runs, formFactor, jsonFile } or { error }.
function parseArgs(args) {
  let input = null;
  let jsonFile = null;
  let formFactor = 'mobile';
  let runs = DEFAULT_RUNS;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      jsonFile = args[i + 1];
      i += 1;
    } else if (args[i] === '--runs') {
      const value = args[i + 1];
      if (!/^\d+$/.test(value || '') || Number(value) < 2 || Number(value) > MAX_RUNS) return { error: `The option --runs needs a whole number from 2 to ${MAX_RUNS}.` };
      runs = Number(value);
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
  return { input, runs, formFactor, jsonFile };
}

const NO_FIELD = async () => ({ available: false, reason: 'no-key', message: 'Not asked for in this check.' });

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkVariance.js https://example.com [--runs 5] [--desktop] [--json variance.json]');
    process.exitCode = 1;
    return;
  }
  const { input, runs, formFactor, jsonFile } = parsed;
  const format = validateUrlFormat(input);
  if (!format.ok) {
    console.log(`The address is not accepted: ${format.error}`);
    process.exitCode = 1;
    return;
  }
  const started = Date.now();
  const all = [];
  try {
    const finalUrl = await followRedirects(format.url);
    for (let i = 1; i <= runs; i += 1) {
      const runStarted = Date.now();
      const results = await createPerformanceModule({ formFactor, field: NO_FIELD }).run({ scanId: 'variance-check', startUrl: format.url, finalUrl });
      all.push(results);
      const v = valuesOfRun(results);
      console.log(`Run ${i} of ${runs} (${((Date.now() - runStarted) / 1000).toFixed(1)} s): A11 ${v.A11 ?? '-'} s, A12 ${v.A12 ?? '-'}, A13 ${v.A13 ?? '-'} ms, A14 ${v.A14 ?? '-'} of 5, A15 ${v.A15 ?? '-'} MB${inpRunsText(results) ? ` (INP runs: ${inpRunsText(results)})` : ''}`);
    }
    console.log('');
    console.log(`Setting: ${formFactor}`);
    console.log(formatReport(buildReport(all)));
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify({ runs: all.length, report: buildReport(all) }, null, 2));
      console.log(`The result was saved in ${jsonFile}`);
    }
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    if (all.length >= 2) {
      console.log('');
      console.log(`The ${all.length} runs that were finished:`);
      console.log(formatReport(buildReport(all)));
    }
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs, DEFAULT_RUNS, MAX_RUNS };
