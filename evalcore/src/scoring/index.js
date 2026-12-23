// The Scoring Engine. It combines the results of all modules into the scores of the framework.
//   criterion score   0 to 5 (see scoreCriterion.js and rubric.js)
//   area score        the average of the scored criteria of the area (Accessibility, Usability, Performance, Security)
//   overall score     the average of the area scores (an area with no scored criterion is left out)
// A criterion that was not applicable or could not be measured is left out of the averages, and is never counted as 0.
// The scores are rounded to two decimals; the rating uses the rounded score.
const { scoreCriterion } = require('./scoreCriterion');
const { RATINGS, DIMENSIONS, DIMENSION_OF, RUBRIC_VERSION } = require('./rubric');

const round2 = (value) => Math.round(value * 100) / 100;
const average = (numbers) => (numbers.length === 0 ? null : round2(numbers.reduce((sum, number) => sum + number, 0) / numbers.length));

function ratingFor(score) {
  if (score === null || score === undefined) return null;
  return RATINGS.find((rating) => score >= rating.atLeast).label;
}

// Input: the scored criteria as a list of { code, score }, where score is a number or null (null = not scored).
// Works for results straight from the modules and for the rows saved in the database.
function summarize(entries) {
  const areas = DIMENSIONS.map((dimension) => {
    const own = entries.filter((entry) => DIMENSION_OF(entry.code) === dimension);
    const scores = own.filter((entry) => typeof entry.score === 'number').map((entry) => entry.score);
    const score = average(scores);
    return {
      dimension,
      score,
      rating: ratingFor(score),
      scored: scores.length,
      total: 5,
      notScored: own.filter((entry) => typeof entry.score !== 'number').map((entry) => entry.code),
    };
  });
  const overall = average(areas.filter((area) => area.score !== null).map((area) => area.score));
  return { overall, rating: ratingFor(overall), areas, rubricVersion: RUBRIC_VERSION };
}

// Input: the results of all modules. Output: { results (the same results, each with its score), summary }.
// A criterion that no module returned is "not measured" too.
function scoreResults(results) {
  const list = Array.isArray(results) ? results : [];
  const scoredResults = list.map((result) => {
    const outcome = scoreCriterion(result);
    const copy = { ...result };
    if (outcome.status === 'scored') {
      copy.score = outcome.score;
      copy.details = { ...(result.details || {}), scoring: { status: 'scored', basis: outcome.basis, ...(outcome.context ? { context: outcome.context } : {}), rubricVersion: RUBRIC_VERSION } };
    } else {
      delete copy.score;
      copy.details = { ...(result.details || {}), scoring: { status: outcome.status, reason: outcome.reason, rubricVersion: RUBRIC_VERSION } };
    }
    return copy;
  });
  const entries = [];
  for (let number = 1; number <= 20; number += 1) {
    const code = `A${number}`;
    const found = scoredResults.find((result) => result.criterionCode === code);
    entries.push({ code, score: found && typeof found.score === 'number' ? found.score : null });
  }
  return { results: scoredResults, summary: summarize(entries) };
}

module.exports = { scoreResults, scoreCriterion, summarize, ratingFor };