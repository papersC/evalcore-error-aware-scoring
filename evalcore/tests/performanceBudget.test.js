// The time budget of the whole Performance scan, with the INP test (no Chrome needed).
//
// A performance scan does these things, one after the other, inside ONE call of withSafePage():
//   start Chrome -> load the page once -> Lighthouse (loads it again) -> the INP test (up to three runs, each loads it again) -> close Chrome
// withSafePage() has a time limit for everything. The INP test has its own fixed time (INP_LAB.phaseMs), so the parts always fit,
// and the time of the orchestrator is longer than the wait in the line plus the scan.
// (The budget of the Lighthouse part alone is in tests/lighthouseBudget.test.js.)
const { DEFAULT_LIMITS } = require('../src/browser/limiter');
const { DEFAULT_MODULE_TIMEOUT_MS } = require('../src/services/orchestrator');
const { TOTAL_TIMEOUT_MS } = require('../src/browser/lighthouseRunner');
const { INP_LAB, minRunMs } = require('../src/browser/inpLab');
const { MOBILE_LAYOUT } = require('../src/browser/mobileLayout');
const { LIMITS: ENGINE_LIMITS } = require('../src/browser/inpMeasure');
const { PERFORMANCE_TOTAL_TIMEOUT_MS } = require('../src/modules/performanceModule');
const { REPEAT } = require('../src/modules/lighthouseRepeat');
const { CRUX } = require('../src/services/cruxClient');

describe('the time budget of the Performance scan with the INP test', () => {
  test('the total time is the Lighthouse scan plus the extra Lighthouse runs plus the fixed time of the mobile layout test plus the fixed time of the INP test', () => {
    expect(PERFORMANCE_TOTAL_TIMEOUT_MS).toBe(TOTAL_TIMEOUT_MS + REPEAT.extraBudgetMs + MOBILE_LAYOUT.phaseMs + INP_LAB.phaseMs);
  });

  test('the mobile layout test fits in its fixed time: loading, settling, and a pause at every other screen width', () => {
    const otherWidths = MOBILE_LAYOUT.widths.length - 1;
    const slowest = MOBILE_LAYOUT.loadTimeoutMs + MOBILE_LAYOUT.settleMs + MOBILE_LAYOUT.pageBudgetMs * MOBILE_LAYOUT.widths.length + otherWidths * MOBILE_LAYOUT.resizeMs;
    expect(slowest).toBeLessThanOrEqual(MOBILE_LAYOUT.phaseMs);
    expect(MOBILE_LAYOUT.widths).toContain(MOBILE_LAYOUT.mainWidth);
    expect(MOBILE_LAYOUT.phaseMs).toBeLessThanOrEqual(30 * 1000);
  });

  test('the scan and the longest wait in the line fit in the time of the orchestrator, with at least 5 seconds to spare', () => {
    expect(DEFAULT_MODULE_TIMEOUT_MS - (DEFAULT_LIMITS.maxWaitMs + PERFORMANCE_TOTAL_TIMEOUT_MS)).toBeGreaterThanOrEqual(5 * 1000);
  });

  test('the slowest possible run of the INP test fits in the fixed time, so a first run is never cut short', () => {
    const slowestRun = INP_LAB.loadTimeoutMs + INP_LAB.settleMs + ENGINE_LIMITS.deadlineMs + ENGINE_LIMITS.prepareTimeoutMs + ENGINE_LIMITS.actionTimeoutMs;
    expect(INP_LAB.overheadMs + INP_LAB.runDeadlineMs).toBeLessThanOrEqual(INP_LAB.phaseMs);
    expect(Math.min(INP_LAB.runDeadlineMs, ENGINE_LIMITS.deadlineMs) + INP_LAB.overheadMs).toBeLessThanOrEqual(slowestRun);
  });

  test('the engine limits that the INP test counts on have not become longer', () => {
    expect(INP_LAB.loadTimeoutMs).toBeGreaterThanOrEqual(1);
    expect(INP_LAB.overheadMs).toBeGreaterThanOrEqual(INP_LAB.loadTimeoutMs + INP_LAB.settleMs + ENGINE_LIMITS.prepareTimeoutMs + ENGINE_LIMITS.actionTimeoutMs);
    expect(INP_LAB.runDeadlineMs).toBe(ENGINE_LIMITS.deadlineMs);
  });

  test('a new run needs less time than the whole INP test, and the Lighthouse limit is not touched', () => {
    expect(minRunMs(INP_LAB)).toBeLessThan(INP_LAB.phaseMs);
    expect(TOTAL_TIMEOUT_MS).toBe(170 * 1000);
  });

  test('the real visitor data (two calls at the most) is asked for at the same time as the browser tests, and fits in the same time', () => {
    // It starts before the browser opens, so it adds time only if the browser part is shorter than the calls.
    expect(2 * CRUX.timeoutMs).toBeLessThanOrEqual(15 * 1000);
    expect(DEFAULT_MODULE_TIMEOUT_MS - (DEFAULT_LIMITS.maxWaitMs + PERFORMANCE_TOTAL_TIMEOUT_MS + 2 * CRUX.timeoutMs)).toBeGreaterThanOrEqual(5 * 1000);
  });

  test('the extra Lighthouse runs: three runs at the most, and the extra time is less than two more full scans', () => {
    expect(REPEAT.maxRuns).toBe(3);
    expect(REPEAT.extraBudgetMs).toBeLessThan((REPEAT.maxRuns - 1) * TOTAL_TIMEOUT_MS);
    expect(REPEAT.minRunMs).toBeGreaterThanOrEqual(10 * 1000);
    expect(REPEAT.extraBudgetMs).toBeGreaterThanOrEqual(REPEAT.minRunMs);
  });

  test('the orchestrator gives a module 12 minutes', () => {
    expect(DEFAULT_MODULE_TIMEOUT_MS).toBe(12 * 60 * 1000);
  });
});
