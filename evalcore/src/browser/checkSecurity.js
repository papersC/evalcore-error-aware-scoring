// runs the Security module on a real website, as a scan does, and prints the results of A16 (HTTPS and
// certificate), A17 (security headers) and A19 (cookies).
// It needs no browser. It uses the same safety checks as a normal scan (address check, redirect check, safe connections).
//
//   node src/browser/checkSecurity.js https://example.com
//   node src/browser/checkSecurity.js https://example.com --json result.json
const fs = require('fs');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const { createSecurityModule } = require('../modules/securityModule');
const { daysText } = require('../services/resultPresenter');
const { CHECKS, EXTRA_CHECKS } = require('../modules/securityMeasures');
const headerMeasures = require('../modules/headerMeasures');

// Reads the command line. Returns { input, jsonFile } or { error }.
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

const MARKS = { pass: 'passed', fail: 'FAILED', unknown: 'not tested' };

// The result of A16 as plain lines.
function formatResultsText(results) {
  const a16 = (results || []).find((result) => result && result.criterionCode === 'A16');
  if (!a16) return 'No result for A16.';
  const details = a16.details || {};
  if (details.measured === false) return `A16 HTTPS and certificate: not measured (${a16.note || details.reason || 'no reason given'})`;
  const measurement = details.measurement || {};
  const lines = [`A16 HTTPS and certificate: ${a16.measuredValue} of ${measurement.total} checks passed`];
  if (a16.note) lines.push(`      Note: ${a16.note}`);
  lines.push('');
  for (const name of CHECKS) {
    const check = (measurement.checks || {})[name];
    if (!check) continue;
    const mark = check.inconclusive ? MARKS.unknown : check.passed ? MARKS.pass : MARKS.fail;
    lines.push(`  ${mark.padEnd(11)} ${check.title}`);
    if (check.reason) lines.push(`              ${check.reason}`);
    if (check.note) lines.push(`              ${check.note}`);
  }
  lines.push('');
  lines.push('Extra information (not counted in the value):');
  for (const name of EXTRA_CHECKS) {
    const check = (measurement.extras || {})[name];
    if (!check) continue;
    const mark = check.inconclusive ? MARKS.unknown : check.passed ? MARKS.pass : MARKS.fail;
    lines.push(`  ${mark.padEnd(11)} ${check.title}`);
    if (check.reason) lines.push(`              ${check.reason}`);
  }
  const certificate = details.certificate;
  if (certificate) {
    lines.push('');
    lines.push(`Certificate for: ${(certificate.subject || {}).commonName || '?'}`);
    lines.push(`Issued by: ${[(certificate.issuer || {}).commonName, (certificate.issuer || {}).organization].filter(Boolean).join(', ') || '?'}`);
    lines.push(`Valid until: ${String(certificate.validTo || '?').slice(0, 10)}${Number.isInteger(certificate.daysLeft) ? ` (${daysText(certificate.daysLeft)})` : ''}`);
    const key = certificate.key || {};
    lines.push(`Key: ${key.type ? String(key.type).toUpperCase() : '?'}${key.bits ? ` ${key.bits} bits` : ''}${key.curve ? ` ${key.curve}` : ''}, signature: ${(certificate.signature || {}).name || '?'}`);
    lines.push(`Certificates sent by the website: ${certificate.chainLength}`);
  }
  const tls = details.tls || {};
  if (tls.protocol) {
    lines.push(`Connection: ${tls.protocol}, ${tls.cipher}`);
    if (tls.legacy) lines.push(`Old versions: TLS 1.0 ${tls.legacy.tls10}, TLS 1.1 ${tls.legacy.tls11}`);
  }
  const redirect = details.redirect;
  if (redirect) lines.push(`Plain HTTP request: ${redirect.kind}${redirect.finalUrl ? ` -> ${redirect.finalUrl}` : ''}`);
  return lines.join('\n');
}

const mark = (check) => (check.inconclusive ? MARKS.unknown : check.passed ? MARKS.pass : MARKS.fail);

// The text of A17 (security headers).
function formatHeaders(result) {
  const details = result.details || {};
  if (details.measured === false) return `A17 Security headers: not measured (${result.note || details.reason || 'no reason given'})`;
  const measurement = details.measurement || {};
  const lines = [`A17 Security headers: ${result.measuredValue} of ${measurement.total} checks passed`, ''];
  for (const name of headerMeasures.CHECKS) {
    const check = (measurement.checks || {})[name];
    if (!check) continue;
    lines.push(`  ${mark(check).padEnd(11)} ${check.title}`);
    if (check.reason) lines.push(`              ${check.reason}`);
    for (const warning of check.warnings || []) lines.push(`              Weak: ${warning}`);
  }
  lines.push('', 'Extra information (not counted in the value):');
  for (const name of headerMeasures.EXTRA_CHECKS) {
    const check = (measurement.extras || {})[name];
    if (!check) continue;
    lines.push(`  ${mark(check).padEnd(11)} ${check.title}`);
    if (check.reason) lines.push(`              ${check.reason}`);
  }
  const found = Object.entries(details.headers || {});
  lines.push('', found.length === 0 ? 'No security headers were found.' : 'Security headers found:');
  for (const [name, values] of found) lines.push(`  ${name}: ${String(values.join(' | ')).slice(0, 110)}`);
  return lines.join('\n');
}

// The text of A19 (cookies).
function formatCookies(result) {
  const details = result.details || {};
  if (details.measured === false) return `A19 Cookie attributes: not measured (${result.note || details.reason || 'no reason given'})`;
  const measurement = details.measurement || {};
  if (details.applicable === false) return `A19 Cookie attributes: ${result.note}`;
  const lines = [`A19 Cookie attributes: ${result.measuredValue} of ${measurement.total} ${measurement.total === 1 ? 'cookie has' : 'cookies have'} all three protections (Secure, HttpOnly, SameSite Lax or Strict)`, ''];
  const yes = (value) => (value ? 'yes' : 'NO ');
  for (const cookie of measurement.cookies || []) {
    lines.push(`  ${String(cookie.name).padEnd(28)} Secure ${yes(cookie.secure)}  HttpOnly ${yes(cookie.httpOnly)}  SameSite ${cookie.sameSite || 'not set'}`);
  }
  return lines.join('\n');
}

// All the results of the Security module as text.
function formatAll(results) {
  const parts = [formatResultsText(results)];
  const a17 = (results || []).find((result) => result && result.criterionCode === 'A17');
  const a19 = (results || []).find((result) => result && result.criterionCode === 'A19');
  if (a17) parts.push(formatHeaders(a17));
  if (a19) parts.push(formatCookies(a19));
  return parts.join('\n\n');
}

async function main() {
  const parsed = parseArgs(process.argv.slice(2));
  if (parsed.error) {
    console.log(parsed.error);
    console.log('Use: node src/browser/checkSecurity.js https://example.com [--json result.json]');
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
    const results = await createSecurityModule({ zap: false, privacy: false }).run({ scanId: 'manual-check', startUrl: format.url, finalUrl });
    console.log(formatAll(results));
    console.log(`Whole check: ${((Date.now() - started) / 1000).toFixed(1)} s`);
    if (jsonFile) {
      fs.writeFileSync(jsonFile, JSON.stringify(results, null, 2));
      console.log(`The result was saved in ${jsonFile}`);
    }
  } catch (err) {
    console.log(err instanceof UserError ? `The check could not be done: ${err.message}` : `The check stopped with an error: ${err.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { parseArgs, formatResultsText, formatHeaders, formatCookies, formatAll };
