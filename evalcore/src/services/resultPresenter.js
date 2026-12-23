// Turns the saved results of a scan (rows from scanRepository.getResults) into
// what the status page shows: the value with its unit, the note, and the evidence.
//
// The page shows text that comes from other websites (element names, html). This file only
// cuts it to a safe length and removes control characters. The page itself (EJS) escapes it,
// so it can never run as code.
const { summarize } = require('../scoring');
const { A17 } = require('../scoring/rubric');
const { findingFor } = require('../report/findings');
const { sanitizeText } = require('./sanitize');
const MAX_GROUPS = 12; // the most evidence groups for one criterion
const MAX_ITEMS = 10; // the most elements shown in one group

// Cleans a text from another website and cuts it to a maximum length (see sanitize.js).
function cut(value, max) {
  return sanitizeText(value, max);
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asList = (value) => (Array.isArray(value) ? value : []);

// The value as text: "66.66%" for a percentage, "2.345 s" for seconds, "456 ms" for milliseconds, "3.549 MB" for
// megabytes, "4 of 5 checks passed" for the mobile checks, or null if there is no value.
// The Performance values have their units too. The INP (A13) says where its value is from.
function formatValue(row) {
  if (row.measured_value === null || row.measured_value === undefined) return null;
  const number = Number(row.measured_value);
  if (!Number.isFinite(number)) return null;
  const details = isObject(row.details) ? row.details : {};
  const measurement = isObject(details.measurement) ? details.measurement : {};
  const unit = measurement.unit;
  if (unit === 'percent') return `${number}%`;
  if (unit === 'seconds') return `${number} s`;
  if (unit === 'megabytes') return `${number} MB`;
  if (unit === 'cookies') return Number.isInteger(measurement.total) ? `${number} of ${measurement.total} ${measurement.total === 1 ? 'cookie has' : 'cookies have'} all three protections` : `${number} cookies have all three protections`;
  if (unit === 'rubric') return details.source === 'privacy-policy' ? `${number} of 5 (privacy policy level)` : `${number} of 5 (AI assessment)`;
  if (unit === 'findings') return `${number} XSS or SQL injection ${number === 1 ? 'problem' : 'problems'} found`;
  // A17 counts the two extra headers too (Appendix A: 6 headers), so the value says "of 6", like the score.
  if (unit === 'checks' && details.source === 'headers' && A17.includeExtras && isObject(measurement.extras) && Number.isInteger(measurement.total)) {
    const extras = Object.values(measurement.extras).filter(isObject);
    const found = number + extras.filter((check) => check.passed === true).length;
    return `${found} of ${measurement.total + extras.length} security headers found`;
  }
  if (unit === 'checks') return Number.isInteger(measurement.total) ? `${number} of ${measurement.total} checks passed` : `${number} checks passed`;
  if (unit === 'milliseconds') {
    const bound = measurement.lowerBound === true ? ' or more' : measurement.upperBound === true ? ' or less' : '';
    let source = '';
    if (measurement.source === 'field') source = measurement.level === 'site' ? ' (real visitors, whole site)' : ' (real visitors)';
    else if (measurement.source === 'lab') source = Number.isInteger(measurement.runCount) && measurement.runCount > 1 ? ` (lab test, middle of ${measurement.runCount} runs)` : ' (lab test)';
    return `${number} ms${bound}${source}`;
  }
  return String(number);
}

// The target of an element can be a list inside a list (frames and shadow trees).
function flattenTarget(target) {
  const parts = [];
  const walk = (item) => {
    if (Array.isArray(item)) item.forEach(walk);
    else if (typeof item === 'string') parts.push(item);
  };
  walk(target);
  return parts.join(' ');
}

// An element described by our own scans: { tag, text, selector, html, ...}.
function describedItem(entry, detail) {
  if (!isObject(entry)) return null;
  const tag = cut(entry.tag, 30);
  const text = cut(entry.text, 80);
  return {
    label: tag ? `<${tag}>${text ? ` "${text}"` : ''}` : text,
    selector: cut(entry.selector, 300),
    html: cut(entry.html, 200),
    detail: detail ? cut(detail, 120) : '',
  };
}

// The elements of an axe-core rule: { target, html, summary }.
function axeItem(node) {
  if (!isObject(node)) return null;
  return {
    label: '',
    selector: cut(flattenTarget(node.target), 300),
    html: cut(node.html, 200),
    detail: cut(node.summary, 300),
  };
}

function group(title, items, count) {
  const shown = items.filter(Boolean).slice(0, MAX_ITEMS);
  if (shown.length === 0 && !count) return null;
  const total = Number.isInteger(count) ? count : shown.length;
  return { title: cut(title, 200), items: shown, more: Math.max(0, total - shown.length) };
}

const elementsWord = (count) => (count === 1 ? 'element' : 'elements');

// Groups from the rules of axe-core.
function axeGroups(details) {
  const groups = [];
  for (const rule of asList(details.violations)) {
    if (!isObject(rule)) continue;
    const count = Number.isInteger(rule.nodeCount) ? rule.nodeCount : asList(rule.nodes).length;
    const title = `${cut(rule.help, 150) || cut(rule.id, 60)} (${count} ${elementsWord(count)})`;
    groups.push(group(title, asList(rule.nodes).map(axeItem), count));
  }
  for (const rule of asList(details.incomplete)) {
    if (!isObject(rule)) continue;
    const count = Number.isInteger(rule.nodeCount) ? rule.nodeCount : asList(rule.nodes).length;
    const title = `Could not be checked automatically: ${cut(rule.help, 150) || cut(rule.id, 60)} (${count} ${elementsWord(count)})`;
    groups.push(group(title, asList(rule.nodes).map(axeItem), count));
  }
  return groups;
}

const UNREACHABLE_KIND = {
  'mouse-only': 'looks clickable, but cannot be reached with the keyboard',
  role: 'has a control role, but cannot be reached with the keyboard',
  tabbable: 'cannot be reached with the Tab key',
};

// Groups from the keyboard test (A3).
function keyboardGroups(evidence) {
  const groups = [];
  if (isObject(evidence.trap)) groups.push(group('Keyboard trap: the focus cannot leave this element', [describedItem(evidence.trap)]));
  groups.push(
    group('Not reachable with the Tab key', asList(evidence.unreachable).map((entry) => describedItem(entry, UNREACHABLE_KIND[entry && entry.kind] || '')))
  );
  groups.push(group('No visible focus indicator', asList(evidence.noFocusIndicator).map((entry) => describedItem(entry))));
  return groups;
}

// Groups from the text scan (A4).
function languageGroups(evidence) {
  return [
    group('Arabic text without an Arabic language (lang)', asList(evidence.arabicWithoutArabicLanguage).map((e) => describedItem(e, e && e.lang ? `lang="${cut(e.lang, 30)}"` : ''))),
    group('Arabic text not shown from right to left', asList(evidence.arabicNotRightToLeft).map((e) => describedItem(e, e && e.direction ? `direction: ${cut(e.direction, 20)}` : ''))),
    group('Latin text marked with an Arabic language', asList(evidence.latinMarkedArabic).map((e) => describedItem(e, e && e.lang ? `lang="${cut(e.lang, 30)}"` : ''))),
  ];
}

const sizeText = (item) => `${Number(item.widthPx) || 0} x ${Number(item.heightPx) || 0} px`;

// Groups from the mobile layout test (A14): the buttons and links that are too small, and the elements that are too wide.
function mobileGroups(details) {
  const layout = isObject(details.layout) ? details.layout : {};
  const groups = [];
  const tap = isObject(layout.tap) ? layout.tap : {};
  const examples = asList(tap.examples).filter(isObject);
  const violations = Number.isInteger(tap.violations) ? tap.violations : examples.length;
  groups.push(group('Buttons, links and fields smaller than 24 pixels', examples.map((item) => describedItem({ tag: item.tag, text: item.label }, sizeText(item))), violations));
  for (const width of asList(layout.widths).filter(isObject)) {
    if (!width.scrollsSideways) continue;
    const culprits = asList(width.culprits).filter(isObject);
    groups.push(group(`Too wide at ${Number(width.width) || 0} pixels (the visitor must scroll sideways)`, culprits.map((item) => describedItem({ tag: item.tag, text: item.label }, `${Number(item.widthPx) || 0} px wide, ${Number(item.beyondPx) || 0} px beyond the screen`)), culprits.length));
  }
  return groups;
}

const dateText = (iso) => (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso) ? iso.slice(0, 10) : '');

// "41 days left", "1 day left", "expired 3 days ago", "expires today".
function daysText(days) {
  if (days > 0) return `${days} ${days === 1 ? 'day' : 'days'} left`;
  if (days === 0) return 'expires today';
  return `expired ${-days} ${days === -1 ? 'day' : 'days'} ago`;
}

// Groups from the HTTPS test (A16): the checks that failed, the checks that could not be tested, and the facts of the certificate.
function tlsGroups(details) {
  const measurement = isObject(details.measurement) ? details.measurement : {};
  const checks = isObject(measurement.checks) ? measurement.checks : {};
  const entries = Object.values(checks).filter(isObject);
  const item = (check) => ({ label: cut(check.title, 120), selector: '', html: '', detail: cut(check.reason, 300) });
  const groups = [
    group('HTTPS checks that failed', entries.filter((check) => check.passed !== true && check.inconclusive !== true).map(item)),
    group('HTTPS checks that could not be tested', entries.filter((check) => check.inconclusive === true).map(item)),
    // Measured but not counted in the value (encryption quality): shown only when there is a problem.
    group('Other findings (not counted in the value)', Object.values(isObject(measurement.extras) ? measurement.extras : {}).filter((check) => isObject(check) && check.passed !== true && check.inconclusive !== true && check.code !== 'no-https').map(item)),
  ];
  const certificate = isObject(details.certificate) ? details.certificate : null;
  const tlsInfo = isObject(details.tls) ? details.tls : {};
  const facts = [];
  const fact = (label, detail) => (detail ? facts.push({ label: cut(label, 60), selector: '', html: '', detail: cut(detail, 200) }) : null);
  if (certificate) {
    const subject = isObject(certificate.subject) ? certificate.subject : {};
    const issuer = isObject(certificate.issuer) ? certificate.issuer : {};
    fact('Issued to', subject.commonName);
    fact('Issued by', [issuer.commonName, issuer.organization].filter(Boolean).join(', '));
    const until = dateText(certificate.validTo);
    if (until) fact('Valid until', Number.isInteger(certificate.daysLeft) ? `${until} (${daysText(certificate.daysLeft)})` : until);
    const key = isObject(certificate.key) ? certificate.key : {};
    if (key.type) fact('Key', key.bits ? `${String(key.type).toUpperCase()} ${key.bits} bits` : `${String(key.type).toUpperCase()}${key.curve ? ` ${key.curve}` : ''}`);
    if (isObject(certificate.signature) && certificate.signature.name) fact('Signature', certificate.signature.name);
  }
  if (tlsInfo.protocol) fact('Connection', `${tlsInfo.protocol}${tlsInfo.cipher ? `, ${tlsInfo.cipher}` : ''}`);
  groups.push(group('Certificate and connection', facts));
  return groups;
}

const HEADER_NAMES = {
  'content-security-policy': 'Content-Security-Policy',
  'content-security-policy-report-only': 'Content-Security-Policy-Report-Only',
  'x-frame-options': 'X-Frame-Options',
  'strict-transport-security': 'Strict-Transport-Security',
  'x-content-type-options': 'X-Content-Type-Options',
  'referrer-policy': 'Referrer-Policy',
  'permissions-policy': 'Permissions-Policy',
};

// Groups from the header test (A17): the checks that failed (with the weak parts of a policy), the extra findings, and the
// headers that were found.
function headerGroups(details) {
  const measurement = isObject(details.measurement) ? details.measurement : {};
  const checks = Object.values(isObject(measurement.checks) ? measurement.checks : {}).filter(isObject);
  const extras = Object.values(isObject(measurement.extras) ? measurement.extras : {}).filter(isObject);
  const item = (check) => ({ label: cut(check.title, 120), selector: '', html: '', detail: cut(check.reason, 300) });
  const warnings = checks.flatMap((check) => asList(check.warnings).map((text) => ({ label: cut(check.title, 120), selector: '', html: '', detail: cut(text, 300) })));
  const found = isObject(details.headers) ? details.headers : {};
  const foundItems = Object.keys(HEADER_NAMES)
    .filter((name) => asList(found[name]).length > 0)
    .map((name) => ({ label: HEADER_NAMES[name], selector: '', html: '', detail: cut(asList(found[name]).filter((value) => typeof value === 'string').join(' | '), 200) }));
  // The extra headers (Referrer-Policy, Permissions-Policy) count in the score, so they are listed with the missing ones.
  const missing = A17.includeExtras ? checks.concat(extras) : checks;
  return [
    group('Security headers that are missing or wrong', missing.filter((check) => check.passed !== true).map(item)),
    group('Weak parts of the Content-Security-Policy (the check still counts as passed)', warnings),
    A17.includeExtras ? null : group('Other findings (not counted in the value)', extras.filter((check) => check.passed !== true).map(item)),
    group('Security headers that were found', foundItems),
  ];
}

const PROTECTION_LABELS = { secure: 'Secure', httpOnly: 'HttpOnly', sameSite: 'SameSite (Strict or Lax)' };

// Groups from the cookie test (A19): the cookies that miss a protection, and what each one misses.
function cookieGroups(details) {
  const measurement = isObject(details.measurement) ? details.measurement : {};
  const cookies = asList(measurement.cookies).filter(isObject);
  const weak = cookies.filter((cookie) => cookie.protected !== true);
  const items = weak.map((cookie) => ({
    label: cut(cookie.name, 90),
    selector: '',
    html: '',
    detail: cut(`Missing: ${asList(cookie.problems).map((name) => PROTECTION_LABELS[name] || cut(name, 20)).join(', ')}`, 200),
  }));
  return [group('Cookies that miss a protection', items, weak.length)];
}

// Groups from the ZAP scan (A18): the XSS and SQL injection problems first, then the other problems of the passive scan.
function zapGroups(details) {
  const groups = asList(details.groups).filter(isObject);
  const item = (entry) => ({
    label: cut(`${entry.name} (${entry.risk})`, 150),
    selector: '',
    html: '',
    detail: cut(`${Number.isInteger(entry.count) ? entry.count : 1} found. ${asList(entry.examples).filter((text) => typeof text === 'string').join(' | ')}`, 300),
  });
  const injection = groups.filter((entry) => entry.kind === 'xss' || entry.kind === 'sql');
  const other = groups.filter((entry) => entry.kind !== 'xss' && entry.kind !== 'sql');
  return [
    group('Injection problems found (XSS and SQL injection)', injection.map(item)),
    group('Other problems found by the passive scan', other.map(item)),
  ];
}

// Groups from the AI usability check (A6 to A10): what the AI saw, why it chose the level, the page facts it was given, and the
// cases where the facts and the score do not fit.
function usabilityGroups(details) {
  const textItem = (label, detail) => ({ label: cut(label, 150), selector: '', html: '', detail: cut(detail, 300) });
  const evidence = asList(details.evidence).filter((text) => typeof text === 'string').map((text) => textItem('Seen', text));
  const reason = typeof details.reason === 'string' && details.reason ? [textItem('Reason', details.reason)] : [];
  const facts = isObject(details.facts) ? Object.entries(details.facts).filter(([, value]) => typeof value === 'number' || typeof value === 'boolean').map(([name, value]) => textItem(name, String(value))) : [];
  const flags = asList(details.flags).filter((text) => typeof text === 'string').map((text) => textItem('Check this', text));
  return [
    group('What the AI saw and why', reason.concat(evidence)),
    group('Facts from the page code', facts),
    group('Facts and score do not fit together', flags),
  ];
}

// Groups from the privacy policy check (A20): the policies that were found, and the sections that are missing in each.
const SECTION_LABELS = { collection: 'data collected', use: 'how data is used', sharing: 'sharing with others', rights: 'the right to delete data', contact: 'contact for privacy', retention: 'how long data is kept', security: 'data protection measures', cookies: 'cookies and tracking', changes: 'changes to the policy' };
function privacyGroups(details) {
  const measurement = isObject(details.measurement) ? details.measurement : {};
  const stored = isObject(measurement.languages) ? measurement.languages : {};
  // The database may keep the keys in another order: English first, then Arabic.
  const languages = Object.fromEntries(['en', 'ar'].filter((code) => code in stored).map((code) => [code, stored[code]]));
  const names = { en: 'English', ar: 'Arabic' };
  const found = Object.entries(languages).filter(([, entry]) => isObject(entry)).map(([code, entry]) => ({ label: cut(`${names[code] || code} policy`, 90), selector: '', html: '', detail: cut(entry.url, 300) }));
  const labelOf = (name) => SECTION_LABELS[name] || cut(name, 40);
  const lacking = (field, title) => group(title, Object.entries(languages).filter(([, entry]) => isObject(entry)).flatMap(([code, entry]) => asList(entry[field]).map((name) => ({ label: cut(`${names[code] || code}: ${labelOf(name)}`, 150), selector: '', html: '', detail: '' }))));
  return [
    group('Privacy policies found', found),
    lacking('keyMissing', 'Important sections that are missing'),
    lacking('minorMissing', 'Minor sections that are missing'),
  ];
}

function evidenceGroups(row) {
  const details = row.details;
  if (!isObject(details) || details.measured === false) return [];
  const evidence = isObject(details.evidence) ? details.evidence : {};
  let groups = [];
  if (details.source === 'mobile-layout') groups = mobileGroups(details);
  else if (details.source === 'tls') groups = tlsGroups(details);
  else if (details.source === 'headers') groups = headerGroups(details);
  else if (details.source === 'cookies') groups = cookieGroups(details);
  else if (details.source === 'zap') groups = zapGroups(details);
  else if (details.source === 'privacy-policy') groups = privacyGroups(details);
  else if (details.source === 'ai-usability') groups = details.applicable === false ? [] : usabilityGroups(details);
  else if (details.source === 'keyboard-test') groups = keyboardGroups(evidence);
  else {
    groups = axeGroups(details);
    if (row.code === 'A4') groups = groups.concat(languageGroups(evidence));
  }
  return groups.filter(Boolean).slice(0, MAX_GROUPS);
}

// The score of one criterion as text. A criterion without a score says why (not applicable, not measured).
const NOT_SCORED_LABELS = { 'not-applicable': 'Not applicable', 'not-measured': 'Not measured' };
function scoreView(row) {
  const details = isObject(row.details) ? row.details : {};
  const scoring = isObject(details.scoring) ? details.scoring : {};
  if (Number.isInteger(row.score) && row.score >= 0 && row.score <= 5) {
    const worst = isObject(details.worstPage) && typeof details.worstPage.url === 'string' && Number.isInteger(details.worstPage.score) ? ` Lowest: ${details.worstPage.score} of 5 on ${details.worstPage.url}.` : '';
    return { score: row.score, scoreText: `${row.score} of 5`, scoreNote: cut(`${scoring.basis || ''}${scoring.context ? `. ${scoring.context}` : ''}${worst}`, 700) };
  }
  return { score: null, scoreText: NOT_SCORED_LABELS[scoring.status] || 'Not scored', scoreNote: cut(scoring.reason, 300) };
}

// The pages that the scan evaluated, for the status page. A scan from before pages were saved has one page (the submitted one).
function presentPages(scan) {
  const saved = scan && isObject(scan.pages) ? scan.pages : {};
  const evaluated = (Array.isArray(saved.evaluated) ? saved.evaluated : [])
    .filter((page) => isObject(page) && typeof page.url === 'string')
    .map((page) => ({ url: cut(page.url, 500), isMain: page.role === 'main', overallText: typeof page.overall === 'number' ? `${page.overall.toFixed(2)} out of 5` : null }));
  const skipped = (Array.isArray(saved.skipped) ? saved.skipped : [])
    .filter((page) => isObject(page) && typeof page.url === 'string')
    .map((page) => ({ url: cut(page.url, 500), reason: cut(page.reason, 200) || 'The page could not be evaluated.' }));
  return { count: evaluated.length, multi: evaluated.length > 1, evaluated, skipped, note: cut(saved.note, 300) };
}

// The notes of these speed measurements say how far the value can be trusted, so they are kept after the finding (like in the report).
const KEEP_NOTE = ['A11', 'A12', 'A13', 'A15'];

// "AI rubric level 3" is an internal label. It is not shown: the finding explains the result in a sentence.
const INTERNAL_BASIS = /^AI rubric level \d/;

// One row of the table.
function presentResult(row) {
  const valueText = formatValue(row);
  const groups = evidenceGroups(row);
  const details = isObject(row.details) ? row.details : {};
  const reason = details.measured === false ? cut(details.reason, 300) : '';
  const view = scoreView(row);
  if (INTERNAL_BASIS.test(view.scoreNote)) view.scoreNote = '';
  // The same clear sentence as in the report (see report/findings.js). When there is one, the raw note is only kept where it adds
  // information about the trust in the value.
  const measured = row.measured_value === null || row.measured_value === undefined ? null : Number(row.measured_value);
  const finding = cut(findingFor({ code: row.code, score: view.score, value: Number.isFinite(measured) ? measured : null, details, note: row.note }), 700);
  const note = cut(row.note || reason, 800);
  return {
    code: cut(row.code, 10),
    name: cut(row.name, 120),
    valueText,
    ...view,
    finding,
    note: finding && !KEEP_NOTE.includes(row.code) ? '' : note,
    evidence: groups,
    evidenceCount: groups.reduce((sum, item) => sum + item.items.length + item.more, 0),
  };
}

// The four area scores, the overall score and the rating, from the saved rows (code and score).
// "3 of 5 criteria scored" is shown for every area, so a person sees how much the score is based on.
function presentSummary(rows) {
  // All 20 criteria count. One that has no saved result (for example because its module failed) is "not scored" too.
  const saved = asList(rows).filter(isObject);
  const entries = [];
  for (let number = 1; number <= 20; number += 1) {
    const found = saved.find((row) => row.code === `A${number}`);
    entries.push({ code: `A${number}`, score: found && Number.isInteger(found.score) && found.score >= 0 && found.score <= 5 ? found.score : null });
  }
  const summary = summarize(entries);
  const text = (score) => (score === null ? 'Not scored' : score.toFixed(2));
  return {
    overallText: text(summary.overall),
    overallRating: summary.rating || '',
    hasScore: summary.overall !== null,
    areas: summary.areas.map((area) => ({
      dimension: area.dimension,
      scoreText: text(area.score),
      rating: area.rating || '',
      scoredText: `${area.scored} of ${area.total}`,
      notScored: area.notScored,
    })),
  };
}

function presentResults(rows) {
  return asList(rows).filter(isObject).map(presentResult);
}

module.exports = { daysText, presentSummary, presentResults, presentResult, presentPages, formatValue, flattenTarget, MAX_GROUPS, MAX_ITEMS };