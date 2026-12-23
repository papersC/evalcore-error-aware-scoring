// Turns the answer headers of the page (see headerProbe.js) into the result of criterion A17,
// "HTTP security headers (CSP, X-Frame-Options)" (OWASP A05). This file has no network code: it only judges facts, so it is
// tested with made-up headers. A module only MEASURES: the score (0 to 5) is made later by the Scoring Engine.
//
// The measured value is the number of COUNTED checks that passed. The criterion names CSP and X-Frame-Options; the security
// checks of the project say that HSTS belongs to A17, and "nosniff" is the other header every security guide asks for. So four are counted:
//   csp            a Content-Security-Policy that limits the scripts (it has "default-src" or "script-src")
//   frame          the page cannot be put in a frame of another website: X-Frame-Options DENY or SAMEORIGIN, or a CSP "frame-ancestors"
//   hsts           Strict-Transport-Security with a max-age of at least 6 months (it only works on HTTPS)
//   nosniff        X-Content-Type-Options: nosniff
// Two more are measured but only saved as extra information ("extras", not counted): referrer (Referrer-Policy) and
// permissions (Permissions-Policy). Browsers already have a safe default for the referrer, and the criterion does not name them.
// Weak parts of a CSP (for example 'unsafe-inline') are saved as "warnings" of the csp check. They do not change the value.

const CHECKS = ['csp', 'frame', 'hsts', 'nosniff'];
const EXTRA_CHECKS = ['referrer', 'permissions'];

const TITLES = {
  csp: 'A Content-Security-Policy limits where scripts can come from',
  frame: 'The page cannot be shown in a frame of another website',
  hsts: 'Strict-Transport-Security (HSTS) tells browsers to use only HTTPS',
  nosniff: 'X-Content-Type-Options is "nosniff"',
  referrer: 'A Referrer-Policy limits what is sent to other websites',
  permissions: 'A Permissions-Policy limits browser features',
};

const KNOWN_HEADERS = ['content-security-policy', 'content-security-policy-report-only', 'x-frame-options', 'strict-transport-security', 'x-content-type-options', 'referrer-policy', 'permissions-policy'];

const SETTINGS = {
  minHstsSeconds: 15768000, // 6 months
};

const pass = (extra = {}) => ({ passed: true, inconclusive: false, ...extra });
const fail = (reason, extra = {}) => ({ passed: false, inconclusive: false, reason, ...extra });

const first = (headers, name) => (headers && Array.isArray(headers[name]) && headers[name].length > 0 ? headers[name][0] : null);
const all = (headers, name) => (headers && Array.isArray(headers[name]) ? headers[name] : []);

// A policy as { directive: [sources] } (names in lower case; the first time a directive appears wins, as in browsers).
function parsePolicy(text) {
  const directives = {};
  for (const part of String(text).split(';')) {
    const tokens = part.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    const name = tokens[0].toLowerCase();
    if (!(name in directives)) directives[name] = tokens.slice(1);
  }
  return directives;
}

// The weak parts of one policy, in plain words.
function weaknesses(policy) {
  const scriptSources = policy['script-src'] || policy['default-src'] || [];
  const lower = scriptSources.map((source) => source.toLowerCase());
  const problems = [];
  const protectedInline = lower.some((source) => source.startsWith("'nonce-") || source.startsWith("'sha256-") || source.startsWith("'sha384-") || source.startsWith("'sha512-") || source === "'strict-dynamic'");
  if (lower.includes("'unsafe-inline'") && !protectedInline) problems.push("The policy allows inline scripts ('unsafe-inline').");
  if (lower.includes("'unsafe-eval'")) problems.push("The policy allows 'unsafe-eval'.");
  if (lower.some((source) => source === '*' || source === 'https:' || source === 'http:' || source === 'data:')) problems.push('The policy allows scripts from any website (a wildcard or a whole scheme).');
  return problems;
}

function checkCsp(headers) {
  const enforced = all(headers, 'content-security-policy').map(parsePolicy);
  if (enforced.length === 0) {
    if (all(headers, 'content-security-policy-report-only').length > 0) return fail('The website has only a Content-Security-Policy in report-only mode, which does not block anything.', { code: 'report-only' });
    return fail('The website sends no Content-Security-Policy.', { code: 'missing' });
  }
  const limiting = enforced.filter((policy) => 'default-src' in policy || 'script-src' in policy);
  if (limiting.length === 0) return fail('The Content-Security-Policy does not limit scripts (it has no default-src or script-src).', { code: 'no-script-limit' });
  const warnings = [...new Set(limiting.flatMap(weaknesses))];
  return pass(warnings.length > 0 ? { warnings } : {});
}

function checkFrame(headers) {
  const options = all(headers, 'x-frame-options').map((value) => value.trim().toLowerCase());
  if (options.length === 1 && (options[0] === 'deny' || options[0] === 'sameorigin')) return pass({ via: 'x-frame-options' });
  const ancestors = all(headers, 'content-security-policy').map(parsePolicy).filter((policy) => 'frame-ancestors' in policy);
  if (ancestors.some((policy) => policy['frame-ancestors'].length > 0 && !policy['frame-ancestors'].includes('*'))) return pass({ via: 'frame-ancestors' });
  if (options.length > 0) return fail(`The X-Frame-Options header has a value that browsers do not accept as protection ("${options.join(', ').slice(0, 60)}").`, { code: 'invalid-x-frame-options' });
  return fail('The website sends neither an X-Frame-Options header nor a CSP frame-ancestors rule, so another website can show it in a frame.', { code: 'missing' });
}

function checkHsts(headers, isHttps) {
  if (!isHttps) return fail('The page is not served over HTTPS, so HSTS cannot work.', { code: 'no-https' });
  const value = first(headers, 'strict-transport-security');
  if (value === null) return fail('The website sends no Strict-Transport-Security header.', { code: 'missing' });
  const match = /(?:^|;)\s*max-age\s*=\s*"?(\d+)"?/i.exec(value);
  if (!match) return fail('The Strict-Transport-Security header has no readable max-age.', { code: 'no-max-age' });
  const maxAge = Number(match[1]);
  const facts = { maxAgeSeconds: maxAge, includeSubDomains: /;\s*includeSubDomains\b/i.test(value), preload: /;\s*preload\b/i.test(value) };
  if (maxAge < SETTINGS.minHstsSeconds) {
    const days = Math.floor(maxAge / 86400);
    return fail(`HSTS is set for only ${days} ${days === 1 ? 'day' : 'days'} (at least 6 months are expected).`, { code: 'too-short', ...facts });
  }
  return pass(facts);
}

function checkNosniff(headers) {
  const value = first(headers, 'x-content-type-options');
  if (value === null) return fail('The website sends no X-Content-Type-Options header.', { code: 'missing' });
  if (value.split(',')[0].trim().toLowerCase() === 'nosniff') return pass();
  return fail('The X-Content-Type-Options header is not "nosniff".', { code: 'wrong-value' });
}

const WEAK_REFERRER = ['unsafe-url', 'no-referrer-when-downgrade', ''];
function checkReferrer(headers) {
  const value = first(headers, 'referrer-policy');
  if (value === null) return fail('The website sends no Referrer-Policy header (browsers then use "strict-origin-when-cross-origin").', { code: 'missing' });
  // Several values are allowed: a browser uses the last one it knows.
  const tokens = value.split(',').map((token) => token.trim().toLowerCase());
  const last = tokens[tokens.length - 1];
  if (WEAK_REFERRER.includes(last)) return fail(`The Referrer-Policy "${last || 'empty'}" sends the full address to other websites.`, { code: 'weak', value: last });
  return pass({ value: last });
}

function checkPermissions(headers) {
  return first(headers, 'permissions-policy') !== null ? pass() : fail('The website sends no Permissions-Policy header.', { code: 'missing' });
}

// The headers as facts for the person (cut texts).
function headerFacts(headers) {
  const facts = {};
  for (const name of KNOWN_HEADERS) {
    const values = headers && headers[name];
    if (Array.isArray(values) && values.length > 0) facts[name] = values.map((value) => String(value).slice(0, 300));
  }
  return facts;
}

// Input: { finalUrl (URL object), probe (the result of probeHeaders, kind "ok") }.
function analyzeHeaders({ finalUrl, probe }) {
  const headers = probe.headers || {};
  const isHttps = finalUrl.protocol === 'https:';
  const checks = {
    csp: checkCsp(headers),
    frame: checkFrame(headers),
    hsts: checkHsts(headers, isHttps),
    nosniff: checkNosniff(headers),
  };
  const extras = { referrer: checkReferrer(headers), permissions: checkPermissions(headers) };
  for (const name of CHECKS) checks[name].title = TITLES[name];
  for (const name of EXTRA_CHECKS) extras[name].title = TITLES[name];
  const passed = CHECKS.filter((name) => checks[name].passed).length;
  return {
    measuredValue: passed,
    measurement: { unit: 'checks', metric: 'security-headers', applicable: true, passed, total: CHECKS.length, checks, extras },
    headers: headerFacts(headers),
    status: probe.status,
  };
}

module.exports = { analyzeHeaders, parsePolicy, weaknesses, CHECKS, EXTRA_CHECKS, TITLES, SETTINGS };
