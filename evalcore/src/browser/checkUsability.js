// runs the usability check (A6 to A10) on one real page, as a scan does, and prints the results.
//
//   npm run check:usability -- https://example.com
//   npm run check:usability -- https://example.com --no-ai              (only the pictures and facts; needs no key)
//   npm run check:usability -- https://example.com --save-shots shots   (also saves the 3 pictures in the folder "shots")
//   npm run check:usability -- https://example.com --runs 3 --json result.json
//
// WARNING: without --no-ai, the pictures of the page are SENT to the AI service set in the .env file. With the free Gemini plan,
// Google may use them to improve its products. Use only pages that you are happy to share, for example https://example.com.
const fs = require('fs');
const path = require('path');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');

// Reads the command line. Returns { input, noAi, runs, saveShots, jsonFile } or { error }.
function parseArgs(args) {
  const out = { input: null, noAi: false, runs: undefined, saveShots: null, jsonFile: null };
  const needs = (i, name) => (!args[i + 1] || args[i + 1].startsWith('--') ? `The option ${name} needs a value.` : null);
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--no-ai') out.noAi = true;
    else if (arg === '--json' || arg === '--save-shots' || arg === '--runs') {
      const problem = needs(i, arg);
      if (problem) return { error: problem };
      if (arg === '--json') out.jsonFile = args[i + 1];
      if (arg === '--save-shots') out.saveShots = args[i + 1];
      if (arg === '--runs') {
        if (!/^[1-5]$/.test(args[i + 1])) return { error: 'The option --runs needs a number from 1 to 5.' };
        out.runs = Number(args[i + 1]);
      }
      i += 1;
    } else if (arg.startsWith('--')) return { error: `Unknown option: ${arg}` };
    else if (out.input === null) out.input = arg;
    else return { error: 'Only one address can be checked at a time.' };
  }
  if (out.input === null) return { error: 'The address is missing.' };
  return out;
}

const yes = (value) => (value ? 'yes' : 'no');

// The facts as plain lines.
function formatCapture(captured) {
  if (!captured || captured.ok !== true) return `Pictures: not taken (${(captured && captured.message) || 'no reason given'})`;
  const f = captured.facts;
  const lines = ['Pictures taken:'];
  for (const image of captured.images) lines.push(`  ${image.label.padEnd(22)} ${Math.round(image.bytes / 1000)} KB (JPEG quality ${image.quality})`);
  lines.push('', 'Facts from the page code:');
  lines.push(`  Forms: ${f.forms.count}, fields ${f.forms.fields}, labelled ${f.forms.labelled}, required ${f.forms.required}, typed ${f.forms.typed}, submit buttons ${f.forms.submitButtons}`);
  lines.push(`  Sliders: ${f.sliders.count}, with pause control ${f.sliders.withPauseControl}, arrows ${f.sliders.withArrows}, dots ${f.sliders.withDots}`);
  lines.push(`  Navigation: ${f.navigation.navElements} menus, ${f.navigation.links} links, current page marked ${yes(f.navigation.currentMarked > 0)}, H1 headings ${f.navigation.h1}`);
  lines.push(`  Buttons: ${f.navigation.buttons} (${f.navigation.buttonsInFirstScreen} in the first screen, ${f.navigation.genericButtons} with a general text)`);
  lines.push(`  Page size: ${f.page.width} x ${f.page.height}${f.truncated ? ' (the full picture was cut)' : ''}`);
  return lines.join('\n');
}

// The results as plain lines.
function formatResults(results) {
  const lines = [];
  for (const result of results || []) {
    const details = result.details || {};
    if (details.measured === false) lines.push(`${result.criterionCode}: not measured (${result.note || details.reason || 'no reason given'})`);
    else if (details.applicable === false) lines.push(`${result.criterionCode}: not applicable (${result.note})`);
    else {
      const measurement = details.measurement || {};
      lines.push(`${result.criterionCode}: ${result.measuredValue} of 5 (AI rubric level, ${measurement.validRuns} of ${measurement.requestedRuns} runs, spread ${measurement.spread})`);
      if (details.reason) lines.push(`      Reason: ${details.reason}`);
      for (const text of details.evidence || []) lines.push(`      Seen: ${text}`);
      for (const text of details.flags || []) lines.push(`      CHECK THIS: ${text}`);
      if (result.note) lines.push(`      Note: ${result.note}`);
    }
  }
  if (results && results[0] && results[0].details && results[0].details.measurement) {
    const m = results[0].details.measurement;
    lines.push('', `Provider: ${m.provider}, model: ${m.model}, rubric: ${m.rubricVersion}${m.draftRubric ? ' (DRAFT, not approved yet)' : ''}`);
  }
  return lines.join('\n');
}

function saveShots(captured, folder) {
  fs.mkdirSync(folder, { recursive: true });
  const saved = [];
  for (const image of captured.images) {
    const file = path.join(folder, `${image.label}.jpg`);
    fs.writeFileSync(file, Buffer.from(image.data, 'base64'));
    saved.push(file);
  }
  return saved;
}

async function main() {
  require('dotenv').config({ quiet: true }); // the AI settings and key are read from the .env file
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: npm run check:usability -- https://example.com [--no-ai] [--runs 3] [--save-shots folder] [--json result.json]');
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
    const captured = await require('./usabilityCapture').captureUsability(finalUrl);
    console.log(formatCapture(captured));
    if (captured.ok && parsed.saveShots) console.log(`\nPictures saved in: ${saveShots(captured, parsed.saveShots).join(', ')}`);
    if (!parsed.noAi) {
      if (!captured.ok) {
        console.log('\nThe AI was not asked, because there are no pictures.');
      } else {
        console.log('\nAsking the AI (the pictures are sent to the AI service set in the .env file)...');
        const { createUsabilityModule } = require('../modules/usabilityModule');
        const mod = createUsabilityModule({ capture: async () => captured, runs: parsed.runs });
        const results = await mod.run({ scanId: 'manual-check', startUrl: format.url, finalUrl });
        console.log(`\n${formatResults(results)}`);
        if (parsed.jsonFile) {
          fs.writeFileSync(parsed.jsonFile, JSON.stringify(results, null, 2));
          console.log(`\nThe result was saved in ${parsed.jsonFile}`);
        }
      }
    }
    console.log(`\nWhole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs, formatCapture, formatResults, saveShots };
