// Turns the answer of a ZAP scan (see zapScanner.js) into the result of criterion A18,
// "Protection against XSS and SQL injection" (OWASP A03). No network code: it only judges facts, so it is tested with made-up
// answers. A module only MEASURES: the score (0 to 5) is made later by the Scoring Engine.
//
// XSS and SQL injection can only be found by the ACTIVE scan (test attacks). So:
//   - active scan done:   the value is the number of XSS and SQL injection problems that were found (0 is a good result,
//                         if the scan could test something). The value is saved with the facts behind it.
//   - passive scan only:  there is NO value. The passive scan cannot find these two weaknesses, so A18 is "only partly
//                         measured". The other problems that the passive scan found are still saved and shown.
const RISKS = ['High', 'Medium', 'Low', 'Informational'];
const CWE_XSS = [79, 80, 81, 82, 83, 84, 85, 86, 87];
const CWE_SQL = [89, 564];
const NAME_XSS = /cross.?site scripting|\bxss\b/i;
const NAME_SQL = /sql injection/i;

const NOTES = {
  passive: 'Only the passive scan was run. It cannot find XSS or SQL injection, so this criterion is only partly measured.',
  activeSkipped: 'The active test was not done, so only the passive scan was run. This criterion is only partly measured.',
  incomplete: 'The active scan did not finish in time, so there may be more problems than the ones found.',
  lowCoverage: 'No links with parameters were found, so there was little that the test could attack.',
};

const kindOf = (alert) => {
  if (alert.confidence === 'False Positive') return null;
  if (CWE_XSS.includes(alert.cweId) || NAME_XSS.test(alert.name)) return 'xss';
  if (CWE_SQL.includes(alert.cweId) || NAME_SQL.test(alert.name)) return 'sql';
  return null;
};

// The alerts grouped by rule: [{ pluginId, name, risk, kind, count, examples }], the worst risk first.
function groupAlerts(alerts, limit = 30) {
  const groups = new Map();
  for (const alert of alerts) {
    if (alert.confidence === 'False Positive') continue;
    const key = `${alert.pluginId}|${alert.name}`;
    if (!groups.has(key)) groups.set(key, { pluginId: alert.pluginId, name: alert.name, risk: alert.risk, kind: kindOf(alert), count: 0, examples: [] });
    const group = groups.get(key);
    group.count += 1;
    if (group.examples.length < 3) group.examples.push(alert.param ? `${alert.url} (${alert.param})` : alert.url);
  }
  const rank = (risk) => (RISKS.includes(risk) ? RISKS.indexOf(risk) : RISKS.length);
  return [...groups.values()].sort((a, b) => rank(a.risk) - rank(b.risk) || b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}

// outcome: the answer of the scanner with ok true. Returns { measuredValue (or null), note, measurement, groups }.
function analyzeZap(outcome) {
  const alerts = Array.isArray(outcome.alerts) ? outcome.alerts : [];
  const byRisk = Object.fromEntries(RISKS.map((risk) => [risk, alerts.filter((alert) => alert.risk === risk && alert.confidence !== 'False Positive').length]));
  const active = outcome.active || {};
  const spider = outcome.spider || {};
  const base = {
    unit: 'findings',
    metric: 'injection-findings',
    applicable: true,
    zapVersion: outcome.zapVersion || null,
    urlsFound: spider.urls || 0,
    urlsWithParameters: spider.urlsWithParameters || 0,
    spiderComplete: spider.status === 'complete',
    alertsByRisk: byRisk,
  };
  const groups = groupAlerts(alerts);

  if (!active.ran) {
    const note = outcome.mode === 'active' ? NOTES.activeSkipped : NOTES.passive;
    return { measuredValue: null, note, measurement: { ...base, mode: 'passive', partial: true, activeSkipped: active.skipped || null }, groups };
  }

  // Count each problem once: the same rule on the same address and parameter is one problem.
  const seen = new Set();
  let xss = 0;
  let sql = 0;
  for (const alert of alerts) {
    const kind = kindOf(alert);
    if (!kind) continue;
    const key = `${alert.pluginId}|${alert.url}|${alert.param}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (kind === 'xss') xss += 1; else sql += 1;
  }
  const total = xss + sql;
  const coverage = base.urlsWithParameters === 0 ? 'low' : 'normal';
  const notes = [];
  if (active.complete !== true) notes.push(NOTES.incomplete);
  if (total === 0 && coverage === 'low') notes.push(NOTES.lowCoverage);
  return {
    measuredValue: total,
    note: notes.join(' '),
    measurement: { ...base, mode: 'active', partial: false, complete: active.complete === true, xss, sql, total, coverage },
    groups,
  };
}

module.exports = { analyzeZap, groupAlerts, kindOf, RISKS, NOTES, CWE_XSS, CWE_SQL };