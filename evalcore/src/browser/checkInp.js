// measures the Interaction to Next Paint (INP) of a real website, through the safe browser,
// and prints what happened. It is used to look at real numbers before the INP is built into the scan.
//
// It uses the same safety checks as a normal scan (address check, redirect check, safe browser), and the
// interactions cannot change anything on the website (see inpMeasure.js).
//
//   node src/browser/checkInp.js https://example.com
//   node src/browser/checkInp.js https://example.com --desktop
//   node src/browser/checkInp.js https://example.com --json result.json
//   node src/browser/checkInp.js https://example.com --debug   (prints the time of each step of each element)
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { withSafePage } = require('./pageLoader');
const { measureInp, emulationFor, formatInpText } = require('./inpMeasure');

// Reads the command line. Returns { input, formFactor, jsonFile, debug } or { error }.
function parseArgs(args) {
  let input = null;
  let jsonFile = null;
  let formFactor = 'mobile';
  let debug = false;
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      jsonFile = args[i + 1];
      i += 1;
    } else if (args[i] === '--desktop') {
      formFactor = 'desktop';
    } else if (args[i] === '--debug') {
      debug = true;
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
  return { input, formFactor, jsonFile, debug };
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkInp.js https://example.com [--desktop] [--json result.json] [--debug]');
    process.exitCode = 1;
    return;
  }
  const { input, formFactor, jsonFile, debug } = parsed;
  const format = validateUrlFormat(input);
  if (!format.ok) {
    console.log(`The address is not accepted: ${format.error}`);
    process.exitCode = 1;
    return;
  }
  const emulation = emulationFor(formFactor);
  const started = Date.now();
  try {
    const finalUrl = await followRedirects(format.url);
    const result = await withSafePage(finalUrl, ({ page }) => measureInp(page, { formFactor, trace: debug ? (line) => console.log(`  [debug] ${line}`) : undefined }), {
      viewport: emulation.viewport,
      userAgent: emulation.userAgent,
      totalTimeoutMs: 120000,
    });
    console.log(formatInpText(result));
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify(result, null, 2));
      console.log(`The result was saved in ${jsonFile}`);
    }
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs };