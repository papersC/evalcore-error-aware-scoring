// The time budget of a Lighthouse scan (no Chrome needed).
//
// A performance scan does these things, one after the other, inside ONE call of withSafePage():
//   start Chrome -> load the page once (it also checks the address) -> settle -> Lighthouse (loads it again) -> close Chrome
// withSafePage() has a time limit for everything. If the parts could add up to more than that, a slow page
// would lose the results of all five criteria. These tests make sure the parts always fit.
const { DEFAULTS } = require('../src/browser/pageLoader');
const { DEFAULT_LIMITS } = require('../src/browser/limiter');
const { DEFAULT_MODULE_TIMEOUT_MS } = require('../src/services/orchestrator');
const { LIMITS, SCAN_OVERHEAD_MS, TOTAL_TIMEOUT_MS } = require('../src/browser/lighthouseRunner');

// Time for starting Chrome, reading the result and closing Chrome.
const OVERHEAD_MS = 15 * 1000;

describe('the time budget of one Lighthouse scan', () => {
  const worstCase = DEFAULTS.navigationTimeoutMs + DEFAULTS.settleMs + LIMITS.timeoutMs + OVERHEAD_MS;

  test('the slowest page load, the settle time and the Lighthouse test fit in the total time of the scan', () => {
    expect(worstCase).toBeLessThanOrEqual(TOTAL_TIMEOUT_MS);
  });

  test('the scan and the wait in the line fit in the time of the orchestrator', () => {
    expect(DEFAULT_LIMITS.maxWaitMs + TOTAL_TIMEOUT_MS).toBeLessThan(DEFAULT_MODULE_TIMEOUT_MS);
  });

  test('the total time of the scan is the Lighthouse limit plus the overhead', () => {
    expect(TOTAL_TIMEOUT_MS).toBe(LIMITS.timeoutMs + SCAN_OVERHEAD_MS);
  });

  test('at least 5 seconds are left in the time of the orchestrator, also when the scan waited the longest in the line', () => {
    expect(DEFAULT_MODULE_TIMEOUT_MS - (DEFAULT_LIMITS.maxWaitMs + TOTAL_TIMEOUT_MS)).toBeGreaterThanOrEqual(5 * 1000);
  });

  test('the Lighthouse limit is long enough for a heavy news site (it needed 123 s on a normal laptop)', () => {
    expect(LIMITS.timeoutMs).toBeGreaterThanOrEqual(120 * 1000);
  });

  test('the waiting times inside Lighthouse are shorter than the limit of the whole Lighthouse test', () => {
    expect(LIMITS.maxWaitForLoadMs).toBeLessThan(LIMITS.timeoutMs);
    expect(LIMITS.maxWaitForFcpMs).toBeLessThan(LIMITS.maxWaitForLoadMs);
  });

  test('every limit is a positive number', () => {
    for (const value of [LIMITS.timeoutMs, LIMITS.maxWaitForFcpMs, LIMITS.maxWaitForLoadMs, SCAN_OVERHEAD_MS, TOTAL_TIMEOUT_MS]) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
    }
  });
});