// Builds the report of a scan as plain data (the "model"). The HTML (and later the PDF) is made from it.
// The structure follows the final report of the EDSA evaluation: executive summary, results of each area, GAP analysis,
// recommendations, conclusion, references and the scoring model.
//
// Input: the scan (from scanRepository.getScanForUser) and the saved rows (from scanRepository.getResults).
// Nothing here writes to the database or opens the network. The texts that come from other websites are only cut here;
// renderHtml.js escapes everything it shows.
const { CRITERIA, DIMENSIONS, DANGER_LEVELS } = require('./criteriaInfo');
const { RECOMMENDATIONS, REFERENCES } = require('./recommendations');
const { RUBRIC_TABLES } = require('./rubricTables');
const { summarize } = require('../scoring');
const { RATINGS } = require('../scoring/rubric');
const { formatValue } = require('../services/resultPresenter');
const { sanitizeText } = require('../services/sanitize');
const { findingFor } = require('./findings');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const asList = (value) => (Array.isArray(value) ? value : []);

// Cleans a text from another website and cuts it to a maximum length (see sanitize.js).
function cut(value, max) {
  return sanitizeText(value, max);
}

const SEVERITIES = ['High', 'Medium', 'Low'];

// The severity of an issue combines two things:
//   1. the score of the criterion: 0 or 1 is High, 2 or 3 is Medium, 4 is Low;
//   2. how dangerous the problem can be in real life (the "danger" of the criterion, see criteriaInfo.js):
//      a severe danger (3) raises the severity by one level, a moderate danger (1) lowers it by one level, a serious danger (2) does not change it.
// The result is never above High or below Low.
function severityFor(score, danger = 2) {
  const base = score <= 1 ? 0 : score <= 3 ? 1 : 2; // index in SEVERITIES: 0 = High, 2 = Low
  const shift = danger >= 3 ? -1 : danger <= 1 ? 1 : 0;
  return SEVERITIES[Math.max(0, Math.min(2, base + shift))];
}

function formatDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dubai' }).format(date);
}

// What the table shows for one criterion.
function criterionView(info, row) {
  if (!row) {
    return { ...info, valueText: null, score: null, scoreText: 'Not scored', status: 'not-measured', finding: 'No result was recorded for this criterion.', basis: '' };
  }
  const details = isObject(row.details) ? row.details : {};
  const scoring = isObject(details.scoring) ? details.scoring : {};
  const score = Number.isInteger(row.score) && row.score >= 0 && row.score <= 5 ? row.score : null;
  const valueText = formatValue(row);
  const note = cut(row.note, 600);
  const reason = cut(scoring.reason || (details.measured === false ? details.reason : ''), 400);
  const basis = cut(scoring.basis, 200);
  const context = cut(scoring.context, 400);
  let status = 'scored';
  let scoreText = `${score} / 5`;
  if (score === null) {
    status = scoring.status === 'not-applicable' ? 'not-applicable' : 'not-measured';
    scoreText = status === 'not-applicable' ? 'Not applicable' : scoring.status === 'not-measured' ? 'Not measured' : 'Not scored';
  }
  // A clear sentence about the problem (see findings.js). The notes of the speed measurements are kept after it, because they say
  // how far the value can be trusted. When no sentence can be made, the note, the reason or the plain value is used.
  const measuredValue = row.measured_value === null || row.measured_value === undefined ? null : Number(row.measured_value);
  const sentence = findingFor({ code: info.code, score, value: Number.isFinite(measuredValue) ? measuredValue : null, details, note: row.note });
  const keepNote = ['A11', 'A12', 'A13', 'A15'].includes(info.code) && note ? note : '';
  const worst = isObject(details.worstPage) && typeof details.worstPage.url === 'string' && Number.isInteger(details.worstPage.score) ? details.worstPage : null;
  const pageCount = Number.isInteger(details.pageCount) ? details.pageCount : 1;
  const worstText = worst ? `The score is the average of ${pageCount} pages. The lowest score was ${worst.score} / 5, on ${cut(worst.url, 300)}.` : pageCount > 1 ? `The score is the average of ${pageCount} pages, which all scored the same.` : '';
  const finding = sentence
    ? [sentence, keepNote, context, worstText].filter(Boolean).join(' ')
    : [note || reason || (basis ? `${basis}.` : '') || (valueText ? `${valueText}.` : ''), context, worstText].filter(Boolean).join(' ');
  return { ...info, valueText, score, scoreText, status, finding, basis, worstPage: worst };
}

// The pages that were evaluated (a scan evaluates the submitted page and up to four more pages of the same website).
// Scans from before this change, or a scan that found no other page, have one page.
function pagesView(scan, address) {
  const saved = scan && isObject(scan.pages) ? scan.pages : {};
  const evaluated = asList(saved.evaluated).filter((page) => isObject(page) && typeof page.url === 'string').map((page) => {
    const scores = isObject(page.scores) ? page.scores : {};
    const entries = Object.entries(scores).map(([code, score]) => ({ code, score: Number.isInteger(score) ? score : null }));
    const areas = summarize(entries);
    const areaText = (name) => {
      const area = areas.areas.find((item) => item.dimension === name);
      return area && area.score !== null ? area.score.toFixed(2) : '-';
    };
    return {
      url: cut(page.url, 500),
      isMain: page.role === 'main',
      accessibility: areaText('Accessibility'),
      usability: areaText('Usability'),
      performance: areaText('Performance'),
      security: areaText('Security'),
      overallText: areas.overall === null ? '-' : areas.overall.toFixed(2),
    };
  });
  if (evaluated.length === 0) {
    // an older scan: only the submitted page
    evaluated.push({ url: address, isMain: true, accessibility: null, usability: null, performance: null, security: null, overallText: null });
  }
  const skipped = asList(saved.skipped).filter((page) => isObject(page) && typeof page.url === 'string').map((page) => ({ url: cut(page.url, 500), reason: cut(page.reason, 200) || 'The page could not be evaluated.' }));
  return { count: evaluated.length, multi: evaluated.length > 1, hasScores: evaluated.every((page) => page.overallText !== null), evaluated, skipped, note: cut(saved.note, 300) };
}

// The facts that the report adds as "additional observations" (not counted in a score).
function additionalObservations(rows) {
  const items = [];
  const byCode = Object.fromEntries(asList(rows).filter(isObject).map((row) => [row.code, row]));
  const detailsOf = (code) => (byCode[code] && isObject(byCode[code].details) ? byCode[code].details : {});

  const tls = isObject(detailsOf('A16').measurement) ? detailsOf('A16').measurement : {};
  for (const check of Object.values(isObject(tls.extras) ? tls.extras : {})) {
    if (isObject(check) && check.passed !== true && check.inconclusive !== true && check.title) {
      items.push({ title: cut(check.title, 150), text: cut(check.reason, 400) });
    }
  }
  const headers = isObject(detailsOf('A17').measurement) ? detailsOf('A17').measurement : {};
  for (const check of Object.values(isObject(headers.checks) ? headers.checks : {})) {
    for (const warning of asList(isObject(check) ? check.warnings : [])) {
      if (typeof warning === 'string') items.push({ title: 'Weak part of the Content-Security-Policy', text: cut(warning, 400) });
    }
  }
  for (const entry of asList(detailsOf('A18').groups).filter(isObject)) {
    if (entry.kind === 'xss' || entry.kind === 'sql') continue;
    const count = Number.isInteger(entry.count) ? entry.count : 1;
    items.push({ title: `${cut(entry.name, 120)} (${cut(entry.risk, 20)} risk)`, text: `Detected ${count} time${count === 1 ? '' : 's'} by the passive OWASP ZAP scan.` });
  }
  return items.slice(0, 15);
}

function buildReport({ scan, rows, generatedAt = new Date() }) {
  const saved = asList(rows).filter(isObject);
  const views = CRITERIA.map((info) => criterionView(info, saved.find((row) => row.code === info.code)));

  // Scores
  const summary = summarize(views.map((view) => ({ code: view.code, score: view.score })));
  const text = (score) => (score === null ? 'Not scored' : `${score.toFixed(2)} / 5`);
  const areas = DIMENSIONS.map((dimension) => {
    const area = summary.areas.find((item) => item.dimension === dimension.name);
    return {
      dimension: dimension.name,
      standard: dimension.standard,
      criteria: 5,
      score: area.score,
      scoreText: text(area.score),
      rating: area.rating || 'Not rated',
      scored: area.scored,
      notScored: area.notScored,
    };
  });
  const scoredAreas = areas.filter((area) => area.score !== null);
  const strongest = scoredAreas.length > 0 ? scoredAreas.reduce((best, area) => (area.score > best.score ? area : best)) : null;
  const weakest = scoredAreas.length > 0 ? scoredAreas.reduce((worst, area) => (area.score < worst.score ? area : worst)) : null;

  // The tables of the four areas, and the key findings of each.
  const dimensions = DIMENSIONS.map((dimension, index) => {
    const criteria = views.filter((view) => view.dimension === dimension.name);
    return {
      name: dimension.name,
      standard: dimension.standard,
      intro: dimension.intro,
      tableNumber: index + 2,
      area: areas[index],
      criteria,
      strong: criteria.filter((view) => view.score === 5).map((view) => view.name),
      problems: criteria.filter((view) => view.score !== null && view.score < 5),
      notScored: criteria.filter((view) => view.score === null),
    };
  });

  // The GAP analysis: one issue for every criterion that did not get a 5. High first, then Medium, then Low.
  const issues = views
    .filter((view) => view.score !== null && view.score < 5)
    .map((view) => ({
      code: view.code,
      dimension: view.dimension,
      criterion: view.name,
      score: view.score,
      danger: view.danger,
      dangerName: DANGER_LEVELS[view.danger] ? DANGER_LEVELS[view.danger].name : 'Serious',
      severity: severityFor(view.score, view.danger),
      issue: cut(view.finding || view.valueText || view.basis || 'The criterion is not fully met.', 500),
    }))
    .sort((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity) || a.score - b.score || Number(a.code.slice(1)) - Number(b.code.slice(1)));
  const counts = { High: 0, Medium: 0, Low: 0, total: issues.length };
  for (const issue of issues) counts[issue.severity] += 1;

  // The recommendations follow the order of the issues.
  const recommendations = issues
    .filter((issue) => RECOMMENDATIONS[issue.code])
    .map((issue, index) => ({
      id: `R${index + 1}`,
      code: issue.code,
      severity: issue.severity,
      score: issue.score,
      title: RECOMMENDATIONS[issue.code].title,
      found: issue.issue,
      why: RECOMMENDATIONS[issue.code].why,
      steps: RECOMMENDATIONS[issue.code].steps,
    }));

  const referenceKeys = new Set(['cwv', 'nielsen', 'owasp', 'wcag']);
  for (const issue of issues) for (const key of (RECOMMENDATIONS[issue.code] || { references: [] }).references) referenceKeys.add(key);
  const references = [...referenceKeys].map((key) => REFERENCES[key]).sort((a, b) => a.localeCompare(b));

  const address = cut(scan && (scan.final_url || scan.url), 500);
  const submitted = cut(scan && scan.url, 500);
  const when = (scan && (scan.finished_at || scan.created_at)) || generatedAt;

  return {
    website: address,
    submittedUrl: submitted,
    redirected: Boolean(address && submitted && address !== submitted),
    pages: pagesView(scan, address),
    date: formatDate(when) || formatDate(generatedAt),
    generatedAt: generatedAt instanceof Date ? generatedAt.toISOString() : String(generatedAt),
    summary: {
      hasScore: summary.overall !== null,
      overall: summary.overall,
      overallText: text(summary.overall),
      rating: summary.rating || 'Not rated',
      areas,
      strongest,
      weakest,
      scoredCount: views.filter((view) => view.score !== null).length,
      criteriaCount: views.length,
    },
    ratings: RATINGS.slice().reverse().map((rating) => rating.label),
    dimensions,
    notScored: views.filter((view) => view.score === null),
    issues,
    counts,
    recommendations,
    additional: additionalObservations(saved),
    references,
    dangerLevels: [3, 2, 1].map((level) => ({ level, name: DANGER_LEVELS[level].name, meaning: DANGER_LEVELS[level].meaning, criteria: CRITERIA.filter((info) => info.danger === level).map((info) => info.code) })),
    appendix: RUBRIC_TABLES,
  };
}

module.exports = { buildReport, severityFor, formatDate, SEVERITIES };