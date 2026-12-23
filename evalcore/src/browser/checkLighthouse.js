// runs Lighthouse on a real website, through the safe browser, and prints the audits
// that we keep. It is used to look at the real numbers before the modules are built.
//
// It uses the same safety checks as a normal scan (address check, redirect check, safe browser).
//
//   node src/browser/checkLighthouse.js https://example.com
//   node src/browser/checkLighthouse.js https://example.com --desktop
//   node src/browser/checkLighthouse.js https://example.com --json result.json
//   node src/browser/checkLighthouse.js https://example.com --timeout 200   (another time limit for Lighthouse, in seconds)
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { withSafePage } = require('./pageLoader');
const { runLighthouse, formatSummaryText, LIMITS, SCAN_OVERHEAD_MS, TOTAL_TIMEOUT_MS } = require('./lighthouseRunner');

// Reads the command line. Returns { input, formFactor, jsonFile, timeoutSeconds } or { error }.
function parseArgs(args) {
  let input = null;
  let jsonFile = null;
  let formFactor = 'mobile';
  let timeoutSeconds = null;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      jsonFile = args[i + 1];
      i += 1;
    } else if (args[i] === '--timeout') {
      const seconds = Number(args[i + 1]);
      if (!Number.isInteger(seconds) || seconds < 10 || seconds > 300) return { error: 'The option --timeout needs a number of seconds (10 to 300).' };
      timeoutSeconds = seconds;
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
  return { input, formFactor, jsonFile, timeoutSeconds };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkLighthouse.js https://example.com [--desktop] [--timeout 200] [--json result.json]');
    process.exitCode = 1;
    return;
  }
  const { input, formFactor, jsonFile, timeoutSeconds } = parsed;

  const format = validateUrlFormat(input);
  if (!format.ok) {
    console.log(`The address is not accepted: ${format.error}`);
    process.exitCode = 1;
    return;
  }

  // The default limits, or another limit for the Lighthouse test. The whole scan gets the same extra time as by default.
  const limits = timeoutSeconds ? { timeoutMs: timeoutSeconds * 1000 } : undefined;
  const totalTimeoutMs = timeoutSeconds ? timeoutSeconds * 1000 + SCAN_OVERHEAD_MS : TOTAL_TIMEOUT_MS;

  const started = Date.now();
  let lighthouseStarted = null;
  let lighthouseSeconds = null;
  let rawError = null;
  const showTimes = () => {
    if (lighthouseSeconds !== null) console.log(`Lighthouse part: ${lighthouseSeconds} s (limit ${(limits ? limits.timeoutMs : LIMITS.timeoutMs) / 1000} s)`);
    console.log(`Time: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  };
  try {
    const finalUrl = await followRedirects(format.url);
    const summary = await withSafePage(
      finalUrl,
      async ({ page }) => {
        lighthouseStarted = Date.now();
        try {
          return await runLighthouse(page, finalUrl, { formFactor, limits, onRawError: (err) => (rawError = err) });
        } finally {
          lighthouseSeconds = ((Date.now() - lighthouseStarted) / 1000).toFixed(1);
        }
      },
      { totalTimeoutMs }
    );
    console.log(formatSummaryText(summary));
    console.log('');
    showTimes();
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify(summary, null, 2));
      console.log(`The result was saved in ${jsonFile}`);
    }
  } catch (err) {
    if (err instanceof UserError) {
      console.log(`The check could not be done: ${err.message}`);
    } else {
      console.log(`The check stopped with an error: ${err.message}`);
    }
    if (rawError) console.log(`Technical detail from Lighthouse: ${rawError.code || ''} ${String(rawError.message).slice(0, 200)}`.trim());
    showTimes();
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs };