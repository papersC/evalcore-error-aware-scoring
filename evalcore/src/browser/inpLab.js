// the INP test of the Performance module, with several runs.
//
// One run of the INP engine (inpMeasure.js) changes from one time to the next: on the BBC site, four runs gave 352, 456,
// 560 and 592 ms. So the test is run up to three times, each time on a freshly loaded page, and the middle value is kept.
// A fast first run does NOT stop the test any more: on GitHub the first run gave 184 ms in one scan and 352 ms in
// the next, so the value depended on whether the first run happened to be under the limit. With two runs only, the higher one is
// kept, and a single slow run (3192 ms once) became the result. Three runs and the middle value hold up against one odd run.
//
// The whole test has a fixed time (INP_LAB.phaseMs). It is part of the time budget of the Performance scan
// (see tests/performanceBudget.test.js), so a slow page can never take the results of the other criteria with it.
//
// This file never throws because of the page. A problem ends the test and is written in the result.
const { measureInp, emulationFor } = require('./inpMeasure');
const { cleanText } = require('./lighthouseRunner');

const INP_LAB = {
  maxRuns: 3, // the most runs
  fastEnoughMs: 0, // a first run at or below this is enough. 0 = never: every scan makes all its runs (see above)
  phaseMs: 150 * 1000, // the most time for all runs together (three runs of about 40 s each need room: 90 s gave only two runs on GitHub)
  runDeadlineMs: 25 * 1000, // the most time for the interactions of one run (the limit of the engine)
  loadTimeoutMs: 20 * 1000, // the most time to load the page again before a run
  settleMs: 3000, // after loading, wait up to this long for the page to become quiet
  // After the deadline of the engine, the last element can still take its time: up to 8 s to get ready and 5 s for the
  // answer (see inpMeasure.js). With the load and the settle time, this is the extra time that a run can need.
  overheadMs: 20 * 1000 + 3000 + 13 * 1000,
  minDeadlineMs: 8 * 1000, // a run is not started if the engine would get less time than this
};

// A run is started only if this much time is left.
const minRunMs = (limits) => limits.overheadMs + limits.minDeadlineMs;

const MESSAGES = {
  load: 'The page could not be loaded again for the INP test.',
  cap: 'The INP test did not finish in time.',
  error: 'The INP test could not run on this page.',
  none: 'The INP could not be measured.',
};

// The part of a result of the engine that we keep. The texts come from the website, so they are cut and cleaned.
function summarizeRun(result) {
  const slowest = Array.isArray(result.slowest) ? result.slowest : [];
  return {
    inpMs: Number.isFinite(result.inpMs) ? result.inpMs : null,
    // A frozen page (no picture in 5 seconds after a tap) is written as 5000 ms. It is "5000 ms or more".
    lowerBound: result.stopped === 'hung' && Boolean(slowest[0]) && slowest[0].action === 'stuck',
    belowFloor: Boolean(result.belowFloor),
    interactionCount: result.interactionCount || 0,
    delivered: result.delivered || 0,
    elements: {
      found: (result.plan && result.plan.candidates) || 0,
      used: (result.plan && result.plan.planned) || 0,
      skipped: Array.isArray(result.skipped) ? result.skipped.length : 0,
    },
    reloads: result.reloads || 0,
    stalls: result.stalls || 0,
    closedLayers: result.closedLayers || 0,
    stopped: result.stopped || null,
    elapsedMs: result.elapsedMs || 0,
    note: result.note ? cleanText(result.note, 200) : null,
    blocked: { navigations: (result.blocked && result.blocked.navigations) || 0, writes: (result.blocked && result.blocked.writes) || 0 },
    slowest: slowest.slice(0, 3).map((item) => ({
      kind: cleanText(item.kind || '', 20),
      action: cleanText(item.action || '', 10),
      tag: cleanText(item.tag || '', 20),
      label: cleanText(item.label || '', 60),
      durationMs: item.durationMs,
      inputDelayMs: item.inputDelayMs,
      processingMs: item.processingMs,
      presentationMs: item.presentationMs,
    })),
  };
}

// A run that did not happen: the reason is safe to show.
function failedRun(kind) {
  return {
    inpMs: null,
    lowerBound: false,
    belowFloor: false,
    interactionCount: 0,
    delivered: 0,
    elements: { found: 0, used: 0, skipped: 0 },
    reloads: 0,
    stalls: 0,
    closedLayers: 0,
    stopped: kind === 'cap' ? 'stalled' : 'error',
    elapsedMs: 0,
    note: MESSAGES[kind],
    blocked: { navigations: 0, writes: 0 },
    slowest: [],
  };
}

// One run: load the page again, wait until it is quiet, and run the engine. A hard time limit protects the scan
// also if the page makes a call of the browser wait for ever.
async function oneRun(page, address, formFactor, remainingMs, limits, measure) {
  const emulation = emulationFor(formFactor);
  const capMs = Math.max(remainingMs - 1000, 1);
  const deadlineMs = Math.max(limits.minDeadlineMs, Math.min(limits.runDeadlineMs, remainingMs - limits.overheadMs));
  let timer;
  const cap = new Promise((resolve) => {
    timer = setTimeout(resolve, capMs, { failed: 'cap' });
  });
  const work = (async () => {
    try {
      // The page looks like the phone (or the desktop) of the test. Lighthouse has used its own settings before.
      await page.setViewport(emulation.viewport);
      await page.setUserAgent(emulation.userAgent);
      await page.goto(address, { waitUntil: 'load', timeout: Math.min(limits.loadTimeoutMs, capMs) });
    } catch (err) {
      return { failed: 'load' };
    }
    await page.waitForNetworkIdle({ idleTime: 500, timeout: limits.settleMs }).catch(() => {});
    return measure(page, { formFactor, limits: { deadlineMs } });
  })();
  work.catch(() => {}); // an error after the time limit must not crash the program
  try {
    const outcome = await Promise.race([work, cap]);
    return outcome && outcome.failed ? failedRun(outcome.failed) : summarizeRun(outcome);
  } catch (err) {
    return failedRun('error');
  } finally {
    clearTimeout(timer);
  }
}

// After a run: is another one useful? Not after a frozen, jammed or failed page, not when nothing was measured
// (another run will not find more), and not when the first run was fast.
function wantsAnotherRun(runs, limits) {
  const last = runs[runs.length - 1];
  if (runs.length >= limits.maxRuns) return false;
  if (['hung', 'stalled', 'error'].includes(last.stopped)) return false;
  if (last.inpMs === null) return false;
  if (runs.length === 1 && last.inpMs <= limits.fastEnoughMs) return false;
  return true;
}

// The value of the test: the middle value of the runs (for two runs, the higher one, so a bad run is not hidden).
function combineRuns(runs, { formFactor, cpuSlowdown }) {
  const valued = runs.filter((run) => run.inpMs !== null).sort((a, b) => a.inpMs - b.inpMs);
  const chosen = valued.length > 0 ? valued[Math.floor(valued.length / 2)] : null;
  const first = runs[0];
  // Nothing to measure: the page has no element that can be used safely, and nothing went wrong.
  const applicable = !(first.stopped === null && first.elements.used === 0 && first.inpMs === null);
  const failed = runs.find((run) => ['hung', 'stalled', 'error'].includes(run.stopped));
  const lastNote = [...runs].reverse().find((run) => run.note);
  return {
    source: 'event-timing',
    formFactor,
    cpuSlowdown,
    inpMs: chosen ? chosen.inpMs : null,
    lowerBound: chosen ? chosen.lowerBound : false,
    belowFloor: chosen ? chosen.belowFloor : false,
    interactionCount: chosen ? chosen.interactionCount : 0,
    delivered: chosen ? chosen.delivered : 0,
    applicable,
    runCount: runs.length,
    runs,
    stopped: chosen ? chosen.stopped : failed ? failed.stopped : null,
    note: chosen ? chosen.note : lastNote ? lastNote.note : MESSAGES.none,
    slowest: chosen ? chosen.slowest : [],
    blocked: chosen ? chosen.blocked : { navigations: 0, writes: 0 },
  };
}

// Runs the INP test on a page that is open in the safe browser. The page is loaded again before every run.
//   options.formFactor   "mobile" (default) or "desktop" (the same setting as the Lighthouse test)
//   options.limits       replaces some of INP_LAB (for the tests)
//   options.measure      a replacement for the engine (only for the tests)
//   options.now          a replacement for the clock (only for the tests)
async function runInpLab(page, address, options = {}) {
  const limits = { ...INP_LAB, ...(options.limits || {}) };
  const formFactor = options.formFactor === 'desktop' ? 'desktop' : 'mobile';
  const measure = options.measure || measureInp;
  const now = options.now || Date.now;
  const emulation = emulationFor(formFactor);
  const info = { formFactor, cpuSlowdown: emulation.cpuSlowdown };
  const started = now();
  const runs = [];

  while (runs.length < limits.maxRuns) {
    const remaining = limits.phaseMs - (now() - started);
    if (runs.length > 0 && remaining < minRunMs(limits)) break;
    runs.push(await oneRun(page, address, formFactor, remaining, limits, measure));
    if (!wantsAnotherRun(runs, limits)) break;
  }
  return combineRuns(runs, info);
}

module.exports = { runInpLab, summarizeRun, failedRun, combineRuns, wantsAnotherRun, minRunMs, INP_LAB, MESSAGES };
