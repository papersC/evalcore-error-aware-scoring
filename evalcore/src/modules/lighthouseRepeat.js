// Several Lighthouse runs for A11, A12 and A15, and the middle value of each criterion.
//
// One Lighthouse run changes from one time to the next. On GitHub, five scans gave an LCP that differed by 34 % and a page
// size that differed by 14.5 %. So the test is run up to three times (always, also on fast pages) and, for each criterion,
// the MIDDLE value is kept (for two runs, the higher one, so a bad run is not hidden). A criterion keeps the audits of the
// run that gave its middle value, so the value and the facts next to it always belong together.
//
// The first run is the same as before: if it fails, the Lighthouse test fails as before. The extra runs are optional.
// They have a fixed time budget (REPEAT.extraBudgetMs, part of tests/performanceBudget.test.js), and an extra run is only
// started if the slowest run so far would fit in the time that is left. A failed extra run is ignored (and ends the loop).
const { MEASURES } = require('./performanceMeasures');

const REPEAT = {
  maxRuns: 3, // the most runs (the first one included)
  extraBudgetMs: 140 * 1000, // the most time for all extra runs together
  safetyFactor: 1.25, // an extra run needs this many times the slowest run so far
  minRunMs: 20 * 1000, // an extra run gets at least this much time, or it is not started
};

// The criteria whose value comes from Lighthouse and is repeated.
const REPEATED = ['A11', 'A12', 'A15'];

// The value of one criterion in one run, or null.
function valueOf(summary, code) {
  const measure = MEASURES[code];
  if (!measure || !summary) return null;
  const found = measure((summary && summary.audits) || {}, summary);
  return found && typeof found.measuredValue === 'number' ? found.measuredValue : null;
}

// How far apart the values are, as a percentage of the middle value (null when it cannot be told).
function spreadPercent(values, middle) {
  const valued = values.filter((v) => v !== null);
  if (valued.length < 2) return null;
  const range = Math.max(...valued) - Math.min(...valued);
  if (range === 0) return 0;
  if (!(middle > 0)) return null;
  return Math.round((range / middle) * 1000) / 10;
}

// The saving that better images would give in one run (bytes), or -1 when the run has no answer. Lighthouse sometimes
// misses the images in a run: on the same page it gave 2.87 MB, 0 and 2.87 MB. A "0" like this is a miss, not a result.
function savingOf(summary) {
  const found = summary && MEASURES.A15((summary && summary.audits) || {}, summary);
  const saving = found && found.measurement && found.measurement.images ? found.measurement.images.possibleSavingBytes : null;
  return typeof saving === 'number' ? saving : -1;
}

// Runs whose value is this close to the middle value (as a fraction) count as equal. Among them, the run that kept all its
// Lighthouse insight audits is used for the facts next to the value, so the value and the facts come from a healthy run.
const SIZE_TOLERANCE = 0.05;

// For each repeated criterion: the values of all runs, and the run that holds the middle value (or a nearly equal healthy run).
function pickMiddle(summaries) {
  const pick = {};
  const lost = summaries.map((s) => Boolean(s) && s.insightsLost === true);
  for (const code of REPEATED) {
    const values = summaries.map((s) => valueOf(s, code));
    const valued = values.map((value, index) => ({ value, index })).filter((x) => x.value !== null).sort((a, b) => a.value - b.value || a.index - b.index);
    if (valued.length === 0) continue;
    const middle = valued[Math.floor(valued.length / 2)];
    const near = valued.filter((x) => Math.abs(x.value - middle.value) <= SIZE_TOLERANCE * middle.value + 1e-9);
    // Order of preference: a run that kept its insights, then (A15) more image savings, then the closest to the middle value, then the earlier run.
    const better = (a, b) => {
      if (lost[a.index] !== lost[b.index]) return lost[a.index] ? 1 : -1;
      if (code === 'A15') {
        const difference = savingOf(summaries[b.index]) - savingOf(summaries[a.index]);
        if (difference !== 0) return difference;
      }
      const closer = Math.abs(a.value - middle.value) - Math.abs(b.value - middle.value);
      if (closer !== 0) return closer;
      return a.index - b.index;
    };
    const chosen = [...near].sort(better)[0];
    pick[code] = { summary: summaries[chosen.index], values, lost, chosenRun: chosen.index + 1, spreadPercent: spreadPercent(values, middle.value) };
  }
  return pick;
}

// runOnce(timeoutMs) runs Lighthouse one time. timeoutMs is undefined for the first run (the normal limit).
// Returns the summary of the first run with "repeat" added. The first run may throw (the caller handles it).
async function runRepeated(runOnce, { limits = REPEAT, now = Date.now } = {}) {
  const config = { ...REPEAT, ...limits };
  const timed = async (timeoutMs) => {
    const begin = now();
    return { summary: await runOnce(timeoutMs), ms: now() - begin };
  };

  const firstRun = await timed(undefined);
  const summaries = [firstRun.summary];
  const durationsMs = [firstRun.ms];
  let failed = 0;
  let stopped = summaries.length >= config.maxRuns ? 'complete' : null;
  let used = 0;
  while (stopped === null) {
    const slowest = Math.max(...durationsMs);
    const left = config.extraBudgetMs - used;
    if (slowest * config.safetyFactor > left || left < config.minRunMs) {
      stopped = 'time';
      break;
    }
    try {
      // The run is also stopped by its own limit, so the extra runs can never use more than the budget.
      const run = await timed(Math.min(left, config.runTimeoutMs || left));
      summaries.push(run.summary);
      durationsMs.push(run.ms);
      used += run.ms;
    } catch (err) {
      // Nothing more is tried after a failure, so its time does not matter.
      failed += 1;
      stopped = 'failed';
      break;
    }
    if (summaries.length >= config.maxRuns) stopped = 'complete';
  }
  const pick = pickMiddle(summaries);
  return { ...summaries[0], repeat: { runCount: summaries.length, maxRuns: config.maxRuns, failed, stopped, durationsMs, pick } };
}

module.exports = { SIZE_TOLERANCE, REPEAT, REPEATED, valueOf, pickMiddle, spreadPercent, runRepeated };
