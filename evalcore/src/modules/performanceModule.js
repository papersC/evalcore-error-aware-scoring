// The Performance module (criteria A11 to A15).
//
// It opens the page in the safe browser, runs one Google Lighthouse test on it (see
// src/browser/lighthouseRunner.js), and then our own INP test on a freshly loaded page (see src/browser/inpLab.js).
// It returns one result for each criterion. Each result holds the Lighthouse audits that belong to its criterion, in "details".
// The measured values (see performanceMeasures.js):
//   A11 (LCP) and A12 (CLS)
//   A13 (INP)                 our own lab test (the middle value of up to three runs) is the measured value, and
//                             the INP of real visitors from Google (Chrome UX Report) is kept next to it for comparison.
//                             Only when there is no lab value, the real visitor value is the fallback (see buildInpResult).
//   A14 (mobile use)          from our own mobile layout test: how many of five checks passed (0 to 5)
//   A15 (images and size)     page size in MB, the facts about the images kept next to it
// The Lighthouse test comes first, so a problem of the INP test can never take its results away.
// If the page cannot be tested (it does not load, the test takes too long, the server is
// busy), every criterion says "could not be measured" and why. The scan continues, and the
// other modules are not affected.
const { assertValidModule } = require('./moduleContract');
const { UserError } = require('../services/errors');
const { TOTAL_TIMEOUT_MS } = require('../browser/lighthouseRunner');
const { INP_LAB } = require('../browser/inpLab');
const { MOBILE_LAYOUT, MESSAGES: MOBILE_MESSAGES } = require('../browser/mobileLayout');
const { REPEAT, REPEATED, runRepeated } = require('./lighthouseRepeat');
const { MEASURES, UNMEASURED_NOTES, measureInpLab, measureInpField, measureMobileLayout } = require('./performanceMeasures');

// The browser files are loaded only when they are needed, so tests that only
// list the modules do not load Puppeteer.
const defaultWithPage = (...args) => require('../browser/pageLoader').withSafePage(...args);
const defaultLighthouse = (...args) => require('../browser/lighthouseRunner').runLighthouse(...args);
const defaultInp = (...args) => require('../browser/inpLab').runInpLab(...args);
const defaultField = (...args) => require('../services/cruxClient').fetchFieldInp(...args);
const defaultMobile = (...args) => require('../browser/mobileLayout').runMobileLayout(...args);

// The text when the program asking for the real visitor data has a mistake. The lab results are never lost because of it.
const FIELD_FAILED = { available: false, reason: 'error', message: 'The real visitor data could not be fetched.' };

// The time of the whole performance scan in withSafePage(): the Lighthouse scan, then the mobile layout test, and then the
// INP test (see tests/performanceBudget.test.js).
// The extra Lighthouse runs (up to two more) have their own fixed time budget (REPEAT.extraBudgetMs).
const PERFORMANCE_TOTAL_TIMEOUT_MS = TOTAL_TIMEOUT_MS + REPEAT.extraBudgetMs + MOBILE_LAYOUT.phaseMs + INP_LAB.phaseMs;

// Closes a tab, but never waits for it longer than a few seconds and never throws.
const closeQuickly = (tab) => Promise.race([Promise.resolve().then(() => tab.close()).catch(() => {}), new Promise((resolve) => setTimeout(resolve, 5000).unref())]);

const CRITERIA = ['A11', 'A12', 'A13', 'A14', 'A15'];

// Which Lighthouse audits belong to which criterion. Every audit that we ask Lighthouse for
// (DEFAULT_AUDIT_IDS in lighthouseRunner.js) belongs to exactly one criterion (checked by a test).
const AUDITS_BY_CRITERION = {
  // A11 Largest Contentful Paint, with the other loading times that help to understand it
  A11: ['largest-contentful-paint', 'lcp-breakdown-insight', 'first-contentful-paint', 'speed-index'],
  // A12 Cumulative Layout Shift
  A12: ['cumulative-layout-shift', 'layout-shifts', 'cls-culprits-insight'],
  // A13 Interaction to Next Paint. A page-load test cannot measure it (the value comes from our own test, inpLab.js).
  // These lab values come closest, so they are kept as background.
  A13: ['total-blocking-time', 'interactive', 'long-tasks'],
  // A14 Mobile use. The value comes from our own mobile layout test (mobileLayout.js); this Lighthouse audit is background.
  A14: ['viewport-insight'],
  // A15 Page size and images
  A15: ['total-byte-weight', 'resource-summary', 'image-delivery-insight', 'image-size-responsive', 'unsized-images', 'server-response-time'],
};

const NO_DATA_REASON = 'Lighthouse did not return the data that this criterion needs.';

// An audit can be present but broken (Lighthouse could not run it on this page).
const isUsable = (audit) => Boolean(audit) && !audit.errorMessage && audit.scoreDisplayMode !== 'error';

// What is the same for all five criteria: how and when the test was run.
function runInformation(summary) {
  return {
    lighthouseVersion: summary.lighthouseVersion || '',
    formFactor: summary.formFactor || '',
    throttling: summary.throttling || '',
    finalUrl: summary.finalUrl || '',
    fetchTime: summary.fetchTime || '',
    warnings: Array.isArray(summary.warnings) ? summary.warnings : [],
    timing: summary.timing || null,
  };
}

// How the middle value was found: the value of every run (null where a run gave none), the run that was kept, and how far apart they were.
function runsInformation(repeat, picked) {
  return {
    count: repeat.runCount,
    values: picked.values,
    chosenRun: picked.chosenRun,
    spreadPercent: picked.spreadPercent,
    stopped: repeat.stopped,
    failed: repeat.failed,
    // runs where Lighthouse could not build its insight audits (the main numbers are still right)
    insightsLostRuns: picked.lost.filter(Boolean).length,
    chosenRunLostInsights: Boolean(picked.lost[picked.chosenRun - 1]),
  };
}

// The audits of one criterion, with the lists of the ones that are missing or broken.
function collectAudits(code, summary) {
  const available = (summary && summary.audits) || {};
  const audits = {};
  const missing = [];
  const failedAudits = [];
  for (const id of AUDITS_BY_CRITERION[code]) {
    if (!available[id]) {
      missing.push(id);
      continue;
    }
    audits[id] = available[id];
    if (!isUsable(available[id])) failedAudits.push(id);
  }
  return { available, audits, missing, failedAudits };
}

// The result of one criterion, from the audits that belong to it.
function buildCriterionResult(code, summary, run) {
  const { available, audits, missing, failedAudits } = collectAudits(code, summary);
  const ids = AUDITS_BY_CRITERION[code];
  // A11 and A12 have a measured value. If their main audit has no usable number, only this criterion is "not measured".
  const measure = MEASURES[code];
  const measurement = measure ? measure(available, run) : null;
  if (measure && !measurement) {
    const reason = UNMEASURED_NOTES[code];
    return { criterionCode: code, note: reason, details: { source: 'lighthouse', measured: false, reason, run, missing, failedAudits } };
  }
  // If not one audit of this criterion gave data, only this criterion is "not measured".
  if (ids.every((id) => missing.includes(id) || failedAudits.includes(id))) {
    return { criterionCode: code, note: NO_DATA_REASON, details: { source: 'lighthouse', measured: false, reason: NO_DATA_REASON, run, missing, failedAudits } };
  }
  const result = { criterionCode: code, details: { source: 'lighthouse', measured: true, run, audits, missing, failedAudits } };
  if (measurement) {
    result.measuredValue = measurement.measuredValue;
    result.details.measurement = measurement.measurement;
    if (measurement.note) result.note = measurement.note;
  }
  return result;
}

// What we keep of the INP test besides the value: the runs and the slowest interactions (all cut and cleaned already).
function inpDetails(inp) {
  return {
    runCount: inp.runCount,
    runs: inp.runs,
    stopped: inp.stopped,
    interactionCount: inp.interactionCount,
    slowest: inp.slowest,
    blocked: inp.blocked,
  };
}

// What we keep of the real visitor data: only fixed fields, or the reason why there is none.
function fieldDetails(field) {
  if (field.available === true) {
    return {
      available: true,
      level: field.level,
      formFactor: field.formFactor,
      p75Ms: field.p75Ms,
      good: field.good,
      needsImprovement: field.needsImprovement,
      poor: field.poor,
      periodFirst: field.periodFirst,
      periodLast: field.periodLast,
    };
  }
  return { available: false, reason: field.reason || 'error', message: field.message || FIELD_FAILED.message };
}

// What we keep of the mobile layout test besides the value: the counts behind the five checks (all cleaned already).
function layoutDetails(mobile) {
  return {
    mainWidth: mobile.mainWidth,
    viewport: mobile.viewport,
    widths: mobile.widths,
    tap: mobile.tap,
    text: mobile.text,
    checks: mobile.checks,
  };
}

// A13: two numbers. Our own lab value (the middle value of the three runs) is the measured value, because it shows the page as
// it is now, so a fix is visible at the next scan. The value of real visitors from Google (28 days, see cruxClient.js) is kept
// next to it in "realVisitors", for comparison: the Scoring Engine and the report show both and say if they differ.
// Only when there is no lab value, the real visitor value is the measured value (the fallback), so the criterion can still be scored.
// The Lighthouse audits of the criterion stay in "details" as background.
function buildInpResult(summary, inp, field = null) {
  const { audits, missing, failedAudits } = collectAudits('A13', summary);
  const background = summary ? { audits, missing, failedAudits } : {};
  const labMeasurement = measureInpLab(inp);
  const fieldMeasurement = measureInpField(field);

  if (labMeasurement) {
    const details = { source: 'event-timing', measured: true, measurement: labMeasurement.measurement, inp: inpDetails(inp), ...background };
    if (field) details.field = fieldDetails(field);
    if (fieldMeasurement) details.realVisitors = { ...fieldMeasurement.measurement, note: fieldMeasurement.note || null };
    const result = { criterionCode: 'A13', measuredValue: labMeasurement.measuredValue, details };
    if (labMeasurement.note) result.note = labMeasurement.note;
    return result;
  }

  if (fieldMeasurement) {
    const lab = { measured: false, applicable: inp ? inp.applicable !== false : true, reason: inp ? inp.note || UNMEASURED_NOTES.A13 : 'The INP test did not run.' };
    const details = { source: 'crux', measured: true, measurement: fieldMeasurement.measurement, field: fieldDetails(field), lab, ...background };
    if (inp) details.inp = inpDetails(inp);
    const result = { criterionCode: 'A13', measuredValue: fieldMeasurement.measuredValue, details };
    if (fieldMeasurement.note) result.note = fieldMeasurement.note;
    return result;
  }

  const fieldInfo = field ? { field: fieldDetails(field) } : {};
  const reason = inp ? inp.note || UNMEASURED_NOTES.A13 : 'The INP test did not run.';
  const details = { source: 'event-timing', measured: false, reason, applicable: inp ? inp.applicable !== false : true, ...fieldInfo, ...background };
  if (inp) details.inp = inpDetails(inp);
  return { criterionCode: 'A13', note: reason, details };
}

// A14: the value comes from our own mobile layout test (five checks). The Lighthouse audit of the criterion stays in "details".
function buildMobileResult(summary, mobile) {
  const { audits, missing, failedAudits } = collectAudits('A14', summary);
  const background = summary ? { audits, missing, failedAudits } : {};
  const measurement = measureMobileLayout(mobile);
  if (!measurement) {
    const reason = mobile ? mobile.note || UNMEASURED_NOTES.A14 : MOBILE_MESSAGES.notRun;
    return { criterionCode: 'A14', note: reason, details: { source: 'mobile-layout', measured: false, reason, applicable: mobile ? mobile.applicable !== false : true, ...(mobile && (mobile.cause === 'timeout' || mobile.cause === 'error') ? { cause: mobile.cause } : {}), ...background } };
  }
  const result = {
    criterionCode: 'A14',
    measuredValue: measurement.measuredValue,
    details: { source: 'mobile-layout', measured: true, measurement: measurement.measurement, layout: layoutDetails(mobile), ...background },
  };
  if (measurement.note) result.note = measurement.note;
  return result;
}

// The results of all five criteria, in the order A11 to A15.
//   summary           the result of Lighthouse, or null if the Lighthouse test failed
//   inp               the result of the INP test (see inpLab.js), or null if it did not run
//   lighthouseError   the safe message of the failed Lighthouse test
//   field             the real visitor data of Google for the INP (see cruxClient.js), or null if it was not asked for
//   mobile            the result of the mobile layout test (see mobileLayout.js), or null if it did not run
function buildResults(summary, inp = null, lighthouseError = null, field = null, mobile = null) {
  const run = summary ? runInformation(summary) : null;
  return CRITERIA.map((code) => {
    if (code === 'A13') return buildInpResult(summary, inp, field);
    if (code === 'A14') return buildMobileResult(summary, mobile);
    if (!summary) {
      const reason = lighthouseError || NO_DATA_REASON;
      return { criterionCode: code, note: reason, details: { source: 'lighthouse', measured: false, reason } };
    }
    // A11, A12 and A15 come from up to three Lighthouse runs: the criterion uses the run that holds its middle value.
    const repeat = summary.repeat;
    const picked = repeat && repeat.pick && REPEATED.includes(code) ? repeat.pick[code] : null;
    const chosen = picked ? picked.summary : summary;
    const result = buildCriterionResult(code, chosen, picked ? runInformation(chosen) : run);
    if (picked && result.details.measurement) result.details.measurement.runs = runsInformation(repeat, picked);
    return result;
  });
}

const SOURCE_OF_UNMEASURED = { A11: 'lighthouse', A12: 'lighthouse', A13: 'event-timing', A14: 'mobile-layout', A15: 'lighthouse' };

// When the page cannot be tested, each criterion gets a result that says "could not be measured" and why.
function buildUnmeasuredResults(reason) {
  return CRITERIA.map((code) => ({
    criterionCode: code,
    note: reason,
    details: { source: SOURCE_OF_UNMEASURED[code], measured: false, reason },
  }));
}

// withPage, lighthouse, mobile, inp and field can be replaced, so the tests can run without Chrome and without the network.
// formFactor: "mobile" (the setting of PageSpeed Insights) or "desktop".
function createPerformanceModule({ withPage = defaultWithPage, lighthouse = defaultLighthouse, mobile = defaultMobile, inp = defaultInp, field = defaultField, formFactor = 'mobile', repeat = {} } = {}) {
  const mod = {
    name: 'Performance',
    dimension: 'Performance',
    criteria: [...CRITERIA],
    async run(context) {
      const address = context.finalUrl.href;
      // Another page of the website (not the submitted page) gets lighter tests: one Lighthouse run and one INP run instead of up to three
      // of each. The submitted page keeps the full tests.
      const light = context.pageRole === 'extra';
      const repeatLimits = light ? { ...repeat, maxRuns: 1 } : repeat;
      const inpOptions = light ? { formFactor, limits: { maxRuns: 1 } } : { formFactor };
      // The real visitor data is asked for at the same time as the browser tests, so it adds no waiting time. It never
      // throws: a problem becomes "not available" with a reason, and the lab results are kept.
      const fieldPromise = Promise.resolve()
        .then(() => field(address, { formFactor }))
        .then((value) => value || FIELD_FAILED)
        .catch(() => FIELD_FAILED);
      let outcome;
      try {
        // The scan needs more time than the standard limit of withSafePage: it loads the page, Lighthouse loads it
        // again, then the mobile layout test loads it once more, and then the INP test loads it up to three times more (see tests/performanceBudget.test.js).
        outcome = await withPage(
          address,
          async ({ page, newPage }) => {
            let summary = null;
            let lighthouseError = null;
            try {
              // Every Lighthouse run uses its own new tab. Lighthouse 13 often failed to build part of its results (its "insights")
              // when it reused one tab for several runs: 4 of 10 runs on a test page, and none of 10 with a new tab each time.
              // The tab has the same proxy and rules as the first one, and it is closed after the run. The first run is as before,
              // the extra runs (see lighthouseRepeat.js) get a shorter limit when the budget is nearly used.
              const runInNewTab = async (timeoutMs) => {
                const tab = newPage ? await newPage() : page;
                try {
                  return await lighthouse(tab, address, timeoutMs ? { formFactor, limits: { timeoutMs } } : { formFactor });
                } finally {
                  if (tab !== page) await closeQuickly(tab);
                }
              };
              summary = await runRepeated(runInNewTab, { limits: { ...REPEAT, ...repeatLimits } });
            } catch (err) {
              // A failed Lighthouse test does not stop the INP test: it uses its own freshly loaded page.
              if (!(err instanceof UserError)) throw err;
              lighthouseError = err.message;
            }
            // The mobile layout test always uses a phone screen: criterion A14 is about the phone, also in the desktop setting.
            const mobileResult = await mobile(page, address, {});
            return { summary, lighthouseError, mobile: mobileResult, inp: await inp(page, address, inpOptions) };
          },
          { totalTimeoutMs: PERFORMANCE_TOTAL_TIMEOUT_MS }
        );
      } catch (err) {
        // A UserError has a message that is safe to show. Any other error is a real
        // problem of the program: it goes on to the orchestrator, which writes it to the log.
        if (err instanceof UserError) return buildUnmeasuredResults(err.message);
        throw err;
      }
      return buildResults(outcome.summary, outcome.inp, outcome.lighthouseError, await fieldPromise, outcome.mobile);
    },
  };
  assertValidModule(mod);
  return mod;
}

module.exports = { createPerformanceModule, buildResults, buildUnmeasuredResults, AUDITS_BY_CRITERION, CRITERIA, PERFORMANCE_TOTAL_TIMEOUT_MS };
