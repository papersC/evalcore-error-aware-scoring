// runs the ZAP scan (criterion A18) on one website and prints what was found. ZAP must be running (see check:zap).
//
//   node src/browser/checkZapScan.js https://example.com
//   node src/browser/checkZapScan.js http://localhost:3001 --active --i-have-permission --allow-local
//
// By default the scan is PASSIVE: it only looks at normal traffic and sends no attacks. It can be used on any public website.
// The ACTIVE scan sends test attacks (XSS and SQL injection). It needs BOTH --active and --i-have-permission, and it must
// only be used on a website that is yours or where you have written permission. Never use it on any other website.
// --allow-local lets the tool scan an address on this computer (a practice website). It exists for this tool only. The web
// application never uses it.
const fs = require('fs');
const dns = require('dns');
const { validateUrlFormat } = require('../services/urlValidator');
const { UserError } = require('../services/errors');
const { createZapScanner } = require('../services/zapScanner');
const { analyzeZap } = require('../modules/zapMeasures');

function parseArgs(args) {
  const out = { input: null, jsonFile: null, active: false, permission: false, allowLocal: false };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--json') {
      if (!args[i + 1] || args[i + 1].startsWith('--')) return { error: 'The option --json needs a file name.' };
      out.jsonFile = args[i + 1];
      i += 1;
    } else if (arg === '--active') out.active = true;
    else if (arg === '--i-have-permission') out.permission = true;
    else if (arg === '--allow-local') out.allowLocal = true;
    else if (arg.startsWith('--')) return { error: `Unknown option: ${arg}` };
    else if (out.input === null) out.input = arg;
    else return { error: 'Only one address can be checked at a time.' };
  }
  if (out.input === null) return { error: 'The address is missing.' };
  if (out.active && !out.permission) return { error: 'The active scan sends test attacks. Add --i-have-permission only if the website is yours or you have written permission.' };
  if (out.permission && !out.active) return { error: '--i-have-permission is only used together with --active.' };
  return out;
}

function formatOutcome(outcome, analysis) {
  const m = analysis.measurement;
  const lines = [`ZAP ${outcome.zapVersion}, mode: ${outcome.mode}`];
  lines.push(`Pages found by the spider: ${m.urlsFound} (${m.urlsWithParameters} with parameters), spider ${m.spiderComplete ? 'finished' : 'stopped by the time limit'}`);
  lines.push(`Passive scan finished: ${outcome.spider.passiveComplete ? 'yes' : 'NO'}`);
  lines.push(`Active scan: ${outcome.active.ran ? (outcome.active.complete ? 'finished' : 'stopped by the time limit') : `not run${outcome.active.skipped ? ` (${outcome.active.skipped})` : ''}`}`);
  lines.push(analysis.measuredValue === null ? 'A18 value: none (only partly measured)' : `A18 value: ${analysis.measuredValue} XSS or SQL injection problems (XSS ${m.xss}, SQL ${m.sql})`);
  if (analysis.note) lines.push(`Note: ${analysis.note}`);
  lines.push('', `Problems by risk: ${Object.entries(m.alertsByRisk).map(([k, v]) => `${k} ${v}`).join(', ')}`);
  for (const g of analysis.groups.slice(0, 15)) lines.push(`  [${g.risk}] ${g.name} x${g.count}${g.kind ? ` (${g.kind.toUpperCase()})` : ''}`);
  const s = outcome.safety;
  lines.push('', `Safety: proxy API "${s.proxyApi}", requests through our proxy ${s.proxyRequests}, refused ${s.blocked.length}${s.limitHit ? `, limit hit: ${s.limitHit}` : ''}`);
  if (s.notApplied.length > 0) lines.push(`Settings that ZAP did not accept: ${s.notApplied.join(', ')}`);
  return lines.join('\n');
}

async function main() {
  require('dotenv').config({ quiet: true });
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.error(parsed.error);
    process.exitCode = 2;
    return;
  }
  let url;
  try {
    // --allow-local accepts any port, because a practice website runs on a port such as 3001.
    url = parsed.allowLocal ? new URL(parsed.input) : validateUrlFormat(parsed.input).url;
  } catch (err) {
    console.error(err instanceof UserError ? err.message : `Unexpected error: ${err.message}`);
    process.exitCode = 1;
    return;
  }
  const options = {};
  if (parsed.allowLocal) {
    // for this tool only: a practice website on this computer
    options.assertHost = async () => {};
    const port = Number(url.port) || (url.protocol === 'https:' ? 443 : 80);
    options.createProxy = (proxyOptions) => require('./safeProxy').createSafeProxy({ ...proxyOptions, isBlocked: () => false, lookup: dns.lookup, allowedPorts: [80, 443, port] });
    console.log('WARNING: --allow-local is on. Only use it for a practice website on this computer.');
  }
  const scanner = createZapScanner(options);
  console.log(`Scanning ${url.href} (${parsed.active ? 'ACTIVE, with permission' : 'passive'}). This can take several minutes.`);
  const outcome = await scanner.scan(url, { mode: parsed.active ? 'active' : 'passive' });
  if (!outcome.ok) {
    console.log(`The scan did not run: ${outcome.message}`);
    process.exitCode = 1;
    return;
  }
  const analysis = analyzeZap(outcome);
  console.log(formatOutcome(outcome, analysis));
  if (parsed.jsonFile) {
    fs.writeFileSync(parsed.jsonFile, JSON.stringify({ outcome, analysis }, null, 2));
    console.log(`\nSaved to ${parsed.jsonFile}`);
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`Unexpected error: ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = { parseArgs, formatOutcome };