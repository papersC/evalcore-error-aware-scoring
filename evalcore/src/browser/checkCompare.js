// runs our Performance module once and asks Google PageSpeed Insights for the same page, then shows the
// values next to each other.
//
//   node src/browser/checkCompare.js https://example.com [--desktop] [--json compare.json]

require('dotenv').config({ quiet: true });
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { createPerformanceModule } = require('../modules/performanceModule');
const { fetchPsi } = require('../services/psiClient');
const { compare, formatComparison } = require('../services/psiComparison');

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

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkCompare.js https://example.com [--desktop] [--json compare.json]');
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
    // Both tests run at the same time, so they see the page at about the same moment.
    const [results, psi] = await Promise.all([
      createPerformanceModule({ formFactor }).run({ scanId: 'compare-check', startUrl: format.url, finalUrl }),
      fetchPsi(finalUrl.href, { formFactor }),
    ]);
    const rows = compare(results, psi);
    console.log(`Setting: ${formFactor}`);
    console.log(formatComparison(rows, psi));
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify({ rows, psi }, null, 2));
      console.log(`The result was saved in ${jsonFile}`);
    }
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs };
