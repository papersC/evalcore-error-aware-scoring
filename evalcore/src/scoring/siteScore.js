// A scan evaluates several pages of one website. This file turns the results of every page into the score of the website.
//
//   - Every page is scored on its own with the Scoring Engine (scoreResults).
//   - Site-wide criteria are measured once, on the submitted page: A16 (HTTPS), A18 (injection scan), A19 (cookies) and A20 (privacy
//     policy). They describe the website, not a page.
//   - For every other criterion, the score of the website is the average of the scores of the pages that were scored, rounded to a
//     whole number (the rubric levels are whole numbers). The page with the lowest score is named.
//   - A page where the criterion was not applicable or not measured is left out of the average, and is never counted as 0.
//   - The area scores and the overall score are made from the website scores, like for a scan of one page.
const { scoreResults, summarize } = require('./index');

const SITE_WIDE = ['A16', 'A18', 'A19', 'A20'];

// Rounds half up (2.5 becomes 3).
const roundScore = (value) => Math.floor(value + 0.5);

// pageRuns: [{ url, role: 'main' | 'extra', results: [raw results of the modules] }]. The first one must be the submitted page.
// Returns { results (one per criterion that has a result), summary, pages: [{ url, role, overall, scores }] }.
function scoreSite(pageRuns) {
  const scoredPages = pageRuns.map((run) => {
    const scored = scoreResults(run.results);
    const scores = {};
    scored.results.forEach((result) => {
      scores[result.criterionCode] = typeof result.score === 'number' ? result.score : null;
    });
    return { url: run.url, role: run.role, results: scored.results, scores, overall: scored.summary.overall };
  });

  const main = scoredPages[0];
  const codes = [];
  scoredPages.forEach((page) => page.results.forEach((result) => {
    if (!codes.includes(result.criterionCode)) codes.push(result.criterionCode);
  }));
  codes.sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));

  const results = [];
  codes.forEach((code) => {
    const own = main.results.find((result) => result.criterionCode === code);
    if (SITE_WIDE.includes(code) || scoredPages.length === 1) {
      if (own) results.push(own);
      return;
    }
    // The pages that have a score for this criterion.
    const withScore = scoredPages
      .map((page) => ({ url: page.url, result: page.results.find((result) => result.criterionCode === code) }))
      .filter((entry) => entry.result && typeof entry.result.score === 'number');
    if (withScore.length === 0) {
      if (own) results.push(own); // nothing was scored anywhere: the reason of the submitted page is kept
      return;
    }
    // The result of the submitted page is the base (its measured value and details are shown first); if it has no score, the first scored page is.
    const base = withScore.find((entry) => entry.url === main.url) || withScore[0];
    const scores = withScore.map((entry) => entry.result.score);
    const average = scores.reduce((sum, score) => sum + score, 0) / scores.length;
    const score = roundScore(average);
    const lowest = withScore.reduce((worst, entry) => (entry.result.score < worst.result.score ? entry : worst), withScore[0]);
    const highest = Math.max(...scores);
    const copy = { ...base.result, score };
    const scoring = { ...(base.result.details && base.result.details.scoring) };
    const details = { ...(base.result.details || {}) };
    if (withScore.length > 1) {
      const own = scoring.basis ? `${base.url === main.url ? 'Submitted page: ' : ''}${scoring.basis.replace(/\.$/, '')}. ` : '';
      scoring.basis = `${own}Average of ${withScore.length} pages (${scores.join(', ')}), rounded to ${score}.`;
      details.pageCount = withScore.length;
      if (lowest.result.score < highest) details.worstPage = { url: lowest.url, score: lowest.result.score };
    }
    details.scoring = scoring;
    copy.details = details;
    results.push(copy);
  });

  const entries = [];
  for (let number = 1; number <= 20; number += 1) {
    const found = results.find((result) => result.criterionCode === `A${number}`);
    entries.push({ code: `A${number}`, score: found && typeof found.score === 'number' ? found.score : null });
  }
  return {
    results,
    summary: summarize(entries),
    pages: scoredPages.map(({ url, role, scores, overall }) => ({ url, role, scores, overall })),
  };
}

module.exports = { scoreSite, SITE_WIDE, roundScore };
