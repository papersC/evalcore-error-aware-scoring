// runs the real Accessibility module on a real website and prints the results.
// It is used for the manual comparison with the axe DevTools extension.
//
// It uses the same safety checks as a normal scan (address check, redirect check, safe browser).
//
//   node src/browser/checkAccessibility.js https://example.com
//   node src/browser/checkAccessibility.js https://example.com --json result.json
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { createAccessibilityModule } = require('../modules/accessibilityModule');
const { formatReport, parseArgs } = require('../modules/accessibilityReport');

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkAccessibility.js https://example.com [--json result.json]');
    process.exitCode = 1;
    return;
  }
  const { input, jsonFile } = parsed;

  const format = validateUrlFormat(input);
  if (!format.ok) {
    console.log(`The address is not accepted: ${format.error}`);
    process.exitCode = 1;
    return;
  }

  const started = Date.now();
  try {
    const finalUrl = await followRedirects(format.url);
    const results = await createAccessibilityModule().run({ scanId: 'manual-check', startUrl: format.url, finalUrl });
    const seconds = (Date.now() - started) / 1000;
    console.log(formatReport({ url: format.url.href, finalUrl: finalUrl.href, results, seconds }));
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify({ url: format.url.href, finalUrl: finalUrl.href, results }, null, 2));
      console.log(`\nThe full result was saved in ${jsonFile}`);
    }
  } catch (err) {
    if (err instanceof UserError) {
      console.log(`The check could not be done: ${err.message}`);
    } else {
      console.log(`The check stopped with an error: ${err.message}`);
    }
    process.exitCode = 1;
  }
}

main();