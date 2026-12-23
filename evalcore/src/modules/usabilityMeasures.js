// Turns the answers of the AI (one or more runs) into the results of criteria A6 to A10. No network code: it only
// checks and combines answers, so it is tested with made-up answers. A module only MEASURES: the final score is made later by
// the Scoring Engine.
//
// The value of a criterion is the level of the rubric (0 to 5) that the AI chose. If the AI is run several times, the MIDDLE
// value is used (for an even number of runs, the lower of the two middle values), and the spread between the runs is saved.
const { RUBRIC_VERSION, DRAFT, CODES, applicableCodes, factsFor } = require('./usabilityRubric');

const MAX_SCORE = 5;
const MAX_EVIDENCE = 3;

const NOTES = {
  notApplicableForm: 'The page has no visible form, so this criterion does not apply to it.',
  notApplicableSlider: 'The page has no slider, so this criterion does not apply to it.',
  noAnswer: 'The AI did not give a usable answer for this criterion.',
  cannotJudge: 'The AI could not judge this criterion from the screenshots.',
  spread: (spread) => `The AI runs differed by ${spread} points. The middle value is shown.`,
};

const clean = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '');

// One answer of the AI as { A6: { score (integer or null), evidence, reason }, ... }, or null if it cannot be used.
// A score that is not an integer from 0 to 5 is not accepted (it becomes "no answer" for that criterion).
function parseRun(json, codes) {
  const source = json && typeof json === 'object' ? json.criteria : null;
  if (!source || typeof source !== 'object' || Array.isArray(source)) return null;
  const run = {};
  let usable = 0;
  for (const code of codes) {
    const item = source[code];
    if (!item || typeof item !== 'object') {
      run[code] = { score: undefined, evidence: [], reason: '' };
      continue;
    }
    const score = Number.isInteger(item.score) && item.score >= 0 && item.score <= MAX_SCORE ? item.score : item.score === null ? null : undefined;
    const evidence = (Array.isArray(item.evidence) ? item.evidence : []).map((text) => clean(text, 200)).filter(Boolean).slice(0, MAX_EVIDENCE);
    run[code] = { score, evidence, reason: clean(item.reason, 300) };
    if (score !== undefined) usable += 1;
  }
  return usable > 0 ? run : null;
}

// The middle value of a list of numbers. For an even count, the lower of the two middle values.
function middle(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.floor((sorted.length - 1) / 2)];
}

// Combines the runs for one criterion. Returns { score, spread, scores, evidence, reason, cannotJudge } or null.
function combine(code, runs) {
  const answers = runs.map((run) => run[code]).filter((answer) => answer && answer.score !== undefined);
  if (answers.length === 0) return null;
  const numbers = answers.filter((answer) => answer.score !== null).map((answer) => answer.score);
  if (numbers.length === 0) return { score: null, spread: 0, scores: [], evidence: [], reason: answers[0].reason, cannotJudge: true };
  const score = middle(numbers);
  // The evidence and reason come from the first run that gave the middle value.
  const chosen = answers.find((answer) => answer.score === score);
  return { score, spread: Math.max(...numbers) - Math.min(...numbers), scores: numbers, evidence: chosen.evidence, reason: chosen.reason, cannotJudge: false };
}

// The result of a criterion that could not be measured.
const unmeasured = (code, reason) => ({ criterionCode: code, note: reason, details: { source: 'ai-usability', measured: false, reason } });

// The results of all five criteria.
//   facts      the facts from the page (see usabilityCapture.js)
//   runs       the answers of the AI that were usable: [{ json }] (already parsed JSON objects)
//   ai         { provider, model, requested, usage } for the saved details
//   failure    the message if no run was usable (or null)
function analyzeUsability({ facts, runs, ai, failure }) {
  const applicable = applicableCodes(facts);
  const parsed = (runs || []).map((run) => parseRun(run, applicable)).filter(Boolean);
  const results = [];
  for (const code of CODES) {
    if (!applicable.includes(code)) {
      results.push({
        criterionCode: code,
        note: code === 'A8' ? NOTES.notApplicableForm : NOTES.notApplicableSlider,
        details: { source: 'ai-usability', measured: true, applicable: false, facts: factsFor(code, facts), rubricVersion: RUBRIC_VERSION, draftRubric: DRAFT },
      });
      continue;
    }
    if (parsed.length === 0) {
      results.push(unmeasured(code, failure || NOTES.noAnswer));
      continue;
    }
    const combined = combine(code, parsed);
    if (!combined) {
      results.push(unmeasured(code, NOTES.noAnswer));
      continue;
    }
    if (combined.cannotJudge) {
      results.push(unmeasured(code, `${NOTES.cannotJudge}${combined.reason ? ` ${combined.reason}` : ''}`));
      continue;
    }
    const result = {
      criterionCode: code,
      measuredValue: combined.score,
      details: {
        source: 'ai-usability',
        measured: true,
        applicable: true,
        measurement: {
          unit: 'rubric',
          max: MAX_SCORE,
          requestedRuns: (ai && ai.requested) || (runs || []).length,
          validRuns: combined.scores.length,
          scores: combined.scores,
          spread: combined.spread,
          rubricVersion: RUBRIC_VERSION,
          draftRubric: DRAFT,
          provider: (ai && ai.provider) || null,
          model: (ai && ai.model) || null,
        },
        evidence: combined.evidence,
        reason: combined.reason,
        facts: factsFor(code, facts),
        flags: flagsFor(code, facts, combined.score),
      },
    };
    const notes = [];
    if (combined.spread >= 2) notes.push(NOTES.spread(combined.spread));
    if (notes.length > 0) result.note = notes.join(' ');
    results.push(result);
  }
  return results;
}

// Cases where the facts and the score do not fit together. They are only written down for a person to look at;
// the score is never changed here.
function flagsFor(code, facts, score) {
  const flags = [];
  const sliders = (facts && facts.sliders) || {};
  const forms = (facts && facts.forms) || {};
  if (code === 'A9' && sliders.withPauseControl === 0 && sliders.withAutoplayHint > 0 && score >= 4) flags.push('The page code shows no pause control, but the score is high.');
  if (code === 'A9' && sliders.withPauseControl > 0 && score <= 1) flags.push('The page code shows a pause control, but the score is low.');
  if (code === 'A8' && forms.fields > 0 && forms.labelled === 0 && score >= 4) flags.push('The page code shows no labelled field, but the score is high.');
  return flags;
}

module.exports = { analyzeUsability, parseRun, combine, middle, flagsFor, unmeasured, NOTES, MAX_SCORE, MAX_EVIDENCE };
