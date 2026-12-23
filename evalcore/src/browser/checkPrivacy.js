// runs the privacy policy check (A20) on one real page, as a scan does, and prints the result.
//
//   npm run check:privacy -- https://example.com
//   npm run check:privacy -- https://example.com --no-ai        (only finds the policy pages; sends nothing to the AI; needs no key)
//   npm run check:privacy -- https://example.com --json result.json
//
// WARNING: without --no-ai, the TEXT of the privacy policy pages that are found is SENT to the AI service set in the .env file.
// (Policies are public texts. If no policy link is found, nothing is sent.)
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { KEYS, MINORS, KEY_SECTIONS, MINOR_SECTIONS } = require('../modules/privacyMeasures');

// Reads the command line. Returns { input, noAi, jsonFile } or { error }.
function parseArgs(args) {
  const out = { input: null, noAi: false, jsonFile: null };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--no-ai') out.noAi = true;
    else if (arg === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      out.jsonFile = args[i + 1];
      i += 1;
    } else if (arg.startsWith('--')) return { error: `Unknown option: ${arg}` };
    else if (out.input === null) out.input = arg;
    else return { error: 'Only one address can be checked at a time.' };
  }
  if (out.input === null) return { error: 'The address is missing.' };
  return out;
}

const LANGUAGE = { en: 'English', ar: 'Arabic', other: 'other language' };

// What the finder saw, as plain lines.
function formatFound(found) {
  if (!found || found.ok !== true) return `Policy search: failed (${(found && found.message) || 'no reason given'})`;
  const lines = [`Policy search: ${found.linkOnPage ? `a link was found${found.inFooter ? ' (in the footer)' : ' (not in the footer)'}` : 'no link to a privacy policy on the pasted page'}`];
  lines.push(`  Addresses looked at: ${found.candidates}, pages opened: ${found.opened}, pages skipped: ${found.skipped}`);
  for (const policy of found.policies) lines.push(`  ${LANGUAGE[policy.language] || policy.language}: ${policy.url} (${policy.chars} characters${policy.truncated ? ', cut' : ''})`);
  return lines.join('\n');
}

// The result of A20 as plain lines.
function formatResult(result) {
  const details = (result && result.details) || {};
  if (details.measured === false) return `A20: not measured (${result.note || details.reason || 'no reason given'})`;
  const lines = [`A20: ${result.measuredValue} of 5 (privacy policy level)`];
  if (result.note) lines.push(`      Note: ${result.note}`);
  const languages = (details.measurement && details.measurement.languages) || {};
  for (const code of ['en', 'ar']) {
    const entry = languages[code];
    if (!entry) continue;
    lines.push('', `  ${LANGUAGE[code]} policy: ${entry.url}`);
    const REASON = { 'quote-not-found': 'the AI said yes, but its quote is not in the text', 'no-deletion-words': 'the quote does not talk about deleting or removing data', 'no-quote': 'the AI said yes but gave no quote' };
    const quoteLine = (section) => (section.present && section.quote ? [`                 quote: "${section.quote.slice(0, 120)}"`] : section.rejected ? [`                 changed to no: ${REASON[section.rejected] || section.rejected}`] : []);
    for (const name of KEYS) lines.push(`    ${entry.sections[name].present ? 'yes    ' : 'MISSING'} ${name}: ${KEY_SECTIONS[name]}`, ...quoteLine(entry.sections[name]));
    for (const name of MINORS) lines.push(`    ${entry.sections[name].present ? 'yes    ' : 'missing'} ${name}: ${MINOR_SECTIONS[name]} (minor)`, ...quoteLine(entry.sections[name]));
  }
  const m = details.measurement || {};
  if (m.provider) lines.push('', `Provider: ${m.provider}, model: ${m.model}, rules: ${m.rulesVersion}`);
  return lines.join('\n');
}

async function main() {
  require('dotenv').config({ quiet: true }); // the AI settings and key are read from the .env file
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: npm run check:privacy -- https://example.com [--no-ai] [--json result.json]');
    process.exitCode = 1;
    return;
  }
  const format = validateUrlFormat(parsed.input);
  if (!format.ok) {
    console.log(`The address is not accepted: ${format.error}`);
    process.exitCode = 1;
    return;
  }
  const started = Date.now();
  try {
    const finalUrl = await followRedirects(format.url);
    let result = null;
    if (parsed.noAi) {
      console.log(formatFound(await require('./policyReader').readPolicies(finalUrl)));
    } else {
      const { checkPrivacy } = require('../services/privacyChecker');
      const { analyzePrivacy } = require('../modules/privacyMeasures');
      const outcome = await checkPrivacy(finalUrl);
      console.log(formatFound(outcome.ok ? { ...outcome, policies: outcome.analyses } : outcome));
      result = analyzePrivacy(outcome);
      console.log(`\n${formatResult(result)}`);
    }
    if (parsed.jsonFile && result) {
      fs.writeFileSync(parsed.jsonFile, JSON.stringify(result, null, 2));
      console.log(`\nThe result was saved in ${parsed.jsonFile}`);
    }
    console.log(`\nWhole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs, formatFound, formatResult };