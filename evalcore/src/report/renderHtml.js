// Turns the report model (reportModel.js) into one self-contained HTML page.
// Every dynamic text goes through esc(), because the texts come from other websites.
const esc = (value) =>
  String(value === null || value === undefined ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const STYLE = `
@page { size: A4; margin: 18mm 16mm; }
* { box-sizing: border-box; }
body { font-family: Arial, Helvetica, sans-serif; color: #1a1a1a; line-height: 1.5; font-size: 11pt; margin: 0; padding: 0 1rem; }
main { max-width: 52rem; margin: 0 auto; }
h1 { font-size: 24pt; margin: 0 0 .5rem; }
h2 { font-size: 16pt; margin: 2rem 0 .5rem; border-bottom: 2px solid #0b5cad; padding-bottom: .2rem; break-after: avoid; }
h3 { font-size: 13pt; margin: 1.25rem 0 .4rem; break-after: avoid; }
h4 { font-size: 11pt; margin: 1rem 0 .3rem; break-after: avoid; }
.cover { min-height: 40vh; padding-top: 3rem; break-after: page; }
.cover p { margin: .3rem 0; }
table { width: 100%; border-collapse: collapse; margin: .5rem 0 1rem; }
caption { text-align: left; font-weight: bold; margin-bottom: .3rem; }
th, td { border: 1px solid #5a6472; padding: .35rem .5rem; text-align: left; vertical-align: top; overflow-wrap: break-word; }
th { background: #e4e9f0; }
thead { display: table-header-group; }
tr { break-inside: avoid; }
.high { font-weight: bold; color: #9b1c1c; }
.medium { font-weight: bold; color: #92400e; }
.low { font-weight: bold; color: #14532d; }
.rec { break-inside: avoid; margin-bottom: 1rem; }
.note { color: #3d4652; font-size: 10pt; }
nav ol { padding-left: 2rem; }
section { break-inside: auto; }
@media print { body { padding: 0; } h2 { break-before: auto; } }
`;

const list = (items) => (items.length === 0 ? '' : `<ul>${items.map((item) => `<li>${item}</li>`).join('')}</ul>`);
const severityClass = (severity) => String(severity).toLowerCase();

function table(caption, head, rows) {
  const header = `<thead><tr>${head.map((cell) => `<th scope="col">${esc(cell)}</th>`).join('')}</tr></thead>`;
  const body = rows.map((row) => `<tr>${row.map((cell) => `<td>${cell}</td>`).join('')}</tr>`).join('');
  return `<table><caption>${esc(caption)}</caption>${header}<tbody>${body}</tbody></table>`;
}

function summaryTable(model) {
  const rows = model.summary.areas.map((area) => [esc(area.dimension), esc(area.standard), String(area.criteria), esc(area.scoreText), esc(area.rating)]);
  rows.push(['<strong>Overall</strong>', '', String(model.summary.criteriaCount), `<strong>${esc(model.summary.overallText)}</strong>`, `<strong>${esc(model.summary.rating)}</strong>`]);
  return table('Table 1: Overall Score Summary', ['Dimension', 'Standard', 'Number of Criteria', 'Score', 'Compliance Level'], rows);
}

function executiveSummary(model) {
  const { summary, counts } = model;
  const parts = [];
  if (summary.hasScore) {
    parts.push(`<p>EvalCore evaluated <strong>${esc(model.website)}</strong> on ${esc(model.date)} against ${summary.criteriaCount} criteria grouped into four dimensions${model.pages.multi ? `, using ${model.pages.count} pages of the website` : ''}. The website achieved an overall score of <strong>${esc(summary.overallText)}</strong>, which corresponds to the rating <strong>${esc(summary.rating)}</strong>. Of the ${summary.criteriaCount} criteria, ${summary.scoredCount} could be scored.</p>`);
    if (summary.strongest && summary.weakest && summary.strongest.dimension !== summary.weakest.dimension) {
      parts.push(`<p>${esc(summary.strongest.dimension)} is the strongest dimension (${esc(summary.strongest.scoreText)}), whereas ${esc(summary.weakest.dimension)} is the weakest (${esc(summary.weakest.scoreText)}).</p>`);
    }
    parts.push(`<p>The gap analysis identifies ${counts.total} issue${counts.total === 1 ? '' : 's'}: ${counts.High} of high severity, ${counts.Medium} of medium severity and ${counts.Low} of low severity.</p>`);
  } else {
    parts.push(`<p>EvalCore evaluated <strong>${esc(model.website)}</strong> on ${esc(model.date)}, but no criterion could be scored, so no overall score can be given.</p>`);
  }
  if (model.redirected) parts.push(`<p class="note">The submitted address was ${esc(model.submittedUrl)}. It redirected to the address shown above, which is the page that was evaluated.</p>`);
  return `<section><h2 id="executive-summary">Executive Summary</h2>${parts.join('')}${summaryTable(model)}</section>`;
}

function methodology(model) {
  const tools = model.dimensions.map((d) => `<li><strong>${esc(d.name)}</strong> (${esc(d.standard)}): ${esc([...new Set(d.criteria.map((c) => c.method))].join('; '))}.</li>`);
  return `<section><h2 id="methodology">Methodology Overview</h2>
<p>EvalCore combines automated measurement with structured assessment. Each of the 20 criteria is measured by a dedicated tool or check, and the Scoring Engine converts every measurement into a score from 0 (lowest) to 5 (highest) by applying the rules in Appendix A.</p>
<p>${model.pages.multi
    ? `A website is more than one page, so EvalCore evaluated the submitted page and ${model.pages.count - 1} other page${model.pages.count === 2 ? '' : 's'} of the same website (listed in the next section). Criteria that describe the whole website (A16 HTTPS, A18 injection protection, A19 cookies and A20 privacy policy) are measured once. For every other criterion, the score of the website is the average of the page scores, rounded to a whole number, and the page with the lowest score is named so that it can be improved first.`
    : 'EvalCore evaluated the submitted page.'}</p>
<p>The score of a dimension is the average of its scored criteria, and the overall score is the average of the dimension scores. A criterion that does not apply to the page, or that could not be measured, is excluded from these averages instead of being counted as zero.</p>
<ul>${tools.join('')}</ul>
<h3>Limitations</h3>
<ul><li>${model.pages.multi ? `Only ${model.pages.count} pages were evaluated: the submitted page and pages that it links to, mostly from its menu and footer. Other pages of the website may differ, and pages that need a login are not covered.` : 'Only the submitted page was evaluated, not the entire website.'}</li><li>Performance values come from a laboratory test and may vary slightly from one run to another.</li><li>The usability and privacy-policy criteria are assessed by an AI model, so a person should review its conclusions before important decisions are based on them.</li><li>Active security testing (A18) is not part of a passive scan, so this criterion is not scored in that case.</li></ul></section>`;
}

function pagesSection(model) {
  const { pages } = model;
  const evaluated = list(pages.evaluated.map((page) => `${esc(page.url)}${page.isMain ? ' (the submitted page)' : ''}`));
  const skipped = pages.skipped.length === 0
    ? ''
    : `<h3>Pages That Could Not Be Evaluated</h3><p>These pages were found on the website but could not be used, so they are not part of the scores.</p>${list(pages.skipped.map((page) => `${esc(page.url)}: ${esc(page.reason)}`))}`;
  const scores = pages.multi && pages.hasScores
    ? table('Table 1A: Score of Each Page', ['Page', 'Accessibility', 'Usability', 'Performance', 'Security', 'Overall'], pages.evaluated.map((page) => [esc(page.url), esc(page.accessibility), esc(page.usability), esc(page.performance), esc(page.security), esc(page.overallText)])) + '<p class="note">The security score of the other pages covers only the security headers (A17), because HTTPS, cookies, injection protection and the privacy policy describe the whole website and are measured once. A dash means that no criterion of that dimension was scored on the page.</p>'
    : '';
  const intro = pages.multi
    ? `<p>${pages.count} page${pages.count === 1 ? ' was' : 's were'} evaluated:</p>`
    : '<p>One page was evaluated:</p>';
  const note = pages.note ? `<p class="note">${esc(pages.note)}</p>` : '';
  return `<section><h2 id="pages">Pages Evaluated</h2>${intro}${evaluated}${note}${skipped}${scores}</section>`;
}

function criteriaTable(dimension) {
  const rows = dimension.criteria.map((c) => [esc(`${c.code} ${c.name}`), esc(c.standard), esc(c.method), esc(c.scoreText), esc(c.finding || '-')]);
  return table(`Table ${dimension.tableNumber}: ${dimension.name} Criteria Results`, ['Criterion', 'Standard', 'Method', 'Score', 'Brief Finding'], rows);
}

function keyFindings(dimension) {
  const out = [];
  if (dimension.strong.length > 0) out.push(`<p>Fully satisfied: ${dimension.strong.map(esc).join(', ')}.</p>`);
  if (dimension.problems.length > 0) {
    out.push(`<p>Requires attention:</p>${list(dimension.problems.map((p) => `<strong>${esc(p.code)} ${esc(p.name)}</strong> (${esc(p.scoreText)}): ${esc(p.finding || '')}`))}`);
  }
  if (dimension.notScored.length > 0) out.push(`<p class="note">Not scored: ${dimension.notScored.map((c) => esc(`${c.code} (${c.scoreText.toLowerCase()})`)).join(', ')}.</p>`);
  return out.join('');
}

function dimensionSections(model) {
  return model.dimensions.map((d, i) => `<section><h2 id="dim-${i + 1}">${esc(d.name)} Results</h2>
<p>${esc(d.intro)} This dimension achieved a score of <strong>${esc(d.area.scoreText)}</strong> (${esc(d.area.rating)}).</p>
${criteriaTable(d)}<h3>Key Findings</h3>${keyFindings(d)}</section>`).join('');
}

function additional(model) {
  if (model.additional.length === 0) return '';
  return `<section><h2 id="additional">Additional Security Observations</h2>${list(model.additional.map((a) => `<strong>${esc(a.title)}</strong>${a.text ? `: ${esc(a.text)}` : ''}`))}</section>`;
}

function gap(model) {
  const body = model.issues.length === 0
    ? '<p>No issues were identified in the scored criteria.</p>'
    : table('Table 6: GAP Analysis', ['Issue', 'Dimension', 'Criterion', 'Danger', 'Severity'], model.issues.map((i) => [esc(i.issue), esc(i.dimension), esc(`${i.code} ${i.criterion}`), esc(i.dangerName), `<span class="${severityClass(i.severity)}">${esc(i.severity)}</span>`]));
  const levels = model.dangerLevels.map((d) => `<li><strong>${esc(d.name)}</strong> (${esc(d.criteria.join(', '))}): ${esc(d.meaning)}.</li>`).join('');
  return `<section><h2 id="gap">GAP Analysis</h2>
<p>The severity of each issue combines two factors: the score of the criterion (0 or 1 is high, 2 or 3 is medium, 4 is low) and the degree of real-world danger that the problem can cause. A severe danger raises the severity by one level, a moderate danger lowers it by one level, and a serious danger leaves it unchanged.</p>
<ul>${levels}</ul>${body}</section>`;
}

function recommendations(model) {
  if (model.recommendations.length === 0) return `<section><h2 id="recommendations">Recommendations</h2><p>No recommendations are required for the scored criteria.</p></section>`;
  const groups = ['High', 'Medium', 'Low'].map((severity) => {
    const items = model.recommendations.filter((r) => r.severity === severity);
    if (items.length === 0) return '';
    return `<h3>${severity} Severity</h3>${items.map((r) => `<div class="rec"><h4>${esc(r.id)}: ${esc(r.title)}</h4>
<p><strong>Finding:</strong> ${esc(r.found)}</p><p><strong>Why it matters:</strong> ${esc(r.why)}</p><p><strong>Recommended actions:</strong></p><ol>${r.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></div>`).join('')}`;
  });
  return `<section><h2 id="recommendations">Recommendations</h2>${groups.join('')}</section>`;
}

function conclusion(model) {
  const { summary, counts } = model;
  const text = summary.hasScore
    ? `<p>${esc(model.website)} achieved an overall score of ${esc(summary.overallText)} (${esc(summary.rating)}). ${counts.High > 0 ? `The ${counts.High} issue${counts.High === 1 ? '' : 's'} of high severity should be resolved first.` : 'No issues of high severity were identified.'} ${summary.weakest ? `${esc(summary.weakest.dimension)} offers the greatest scope for improvement.` : ''}</p>`
    : '<p>No criterion could be scored, so no conclusion about the quality of the website can be drawn.</p>';
  return `<section><h2 id="conclusion">Conclusion</h2>${text}</section>`;
}

function references(model) {
  return `<section><h2 id="references">References</h2>${list(model.references.map(esc))}</section>`;
}

function appendix(model) {
  const tables = model.appendix.map((t) => `<h3>${esc(t.code)} ${esc(t.title)}</h3>${table(`Scoring model for ${t.code}`, ['Score', 'Meaning'], t.rows.map(([s, m]) => [esc(s), esc(m)]))}${t.note ? `<p class="note">${esc(t.note)}</p>` : ''}`);
  return `<section><h2 id="appendix-a">Appendix A: Scoring Model</h2>${tables.join('')}</section>`;
}

function renderHtml(model) {
  const toc = ['Executive Summary', 'Methodology Overview', 'Pages Evaluated', ...model.dimensions.map((d) => `${d.name} Results`), ...(model.additional.length > 0 ? ['Additional Security Observations'] : []), 'GAP Analysis', 'Recommendations', 'Conclusion', 'References', 'Appendix A: Scoring Model'];
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(`EvalCore report: ${model.website}`)}</title><style>${STYLE}</style></head>
<body><main>
<header class="cover"><h1>Website Evaluation Report</h1><p><strong>Website:</strong> ${esc(model.website)}</p><p><strong>Date:</strong> ${esc(model.date)}</p><p><strong>Tool:</strong> EvalCore</p><p><strong>Project:</strong> Capstone 2, CIS-4923, Higher Colleges of Technology</p><p><strong>Team:</strong> Amna, Alia, Shahad, Mariam, Reem</p><p><strong>Supervisor:</strong> Dr. Nur Siyam</p></header>
<nav aria-label="Table of contents"><h2>Table of Contents</h2><ol>${toc.map((t) => `<li>${esc(t)}</li>`).join('')}</ol></nav>
${executiveSummary(model)}${methodology(model)}${pagesSection(model)}${dimensionSections(model)}${additional(model)}${gap(model)}${recommendations(model)}${conclusion(model)}${references(model)}${appendix(model)}
</main></body></html>
`;
}

// A safe file name, like evalcore-report-www-example-com-2026-11-01.html
function reportFileName(model, extension = 'html') {
  let host = 'website';
  try { host = new URL(model.website).hostname; } catch (e) { /* keep the default */ }
  const safe = host.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60) || 'website';
  const date = new Date(model.generatedAt);
  const day = Number.isNaN(date.getTime()) ? 'report' : date.toISOString().slice(0, 10);
  return `evalcore-report-${safe}-${day}.${extension}`;
}

module.exports = { renderHtml, reportFileName, esc };