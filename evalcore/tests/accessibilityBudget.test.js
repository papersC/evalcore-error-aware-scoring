// The time budget of the Accessibility module (no Chrome needed).
//
// One scan of the Accessibility module does these things, one after the other, inside ONE
// call of withSafePage(), which has a time limit for everything (DEFAULTS.totalTimeoutMs):
//   start Chrome -> load the page -> wait for it to settle -> axe-core -> language scan -> keyboard test
// If the sum of the longest times of all parts were larger than that limit, a slow page would
// lose the results of ALL criteria, even those that were already measured. These tests make
// sure that the parts always fit, and that the whole scan fits in the time of the orchestrator.
const { DEFAULTS } = require('../src/browser/pageLoader');
const { LIMITS: AXE_LIMITS } = require('../src/browser/axeRunner');
const { LIMITS: KEYBOARD_LIMITS } = require('../src/browser/keyboardTest');
const { DEFAULT_LIMITS } = require('../src/browser/limiter');
const { DEFAULT_MODULE_TIMEOUT_MS } = require('../src/services/orchestrator');

// Time for starting Chrome, the language scan (it only reads the text) and closing Chrome.
const OVERHEAD_MS = 15 * 1000;

describe('the time budget of one Accessibility scan', () => {
  const worstCase = DEFAULTS.navigationTimeoutMs + DEFAULTS.settleMs + AXE_LIMITS.timeoutMs + KEYBOARD_LIMITS.deadlineMs + OVERHEAD_MS;

  test('the slowest page, the slowest axe-core run and the slowest keyboard test together fit in the limit of withSafePage', () => {
    expect(worstCase).toBeLessThanOrEqual(DEFAULTS.totalTimeoutMs);
  });

  test('the scan and the wait in the line fit in the time of the orchestrator', () => {
    expect(DEFAULT_LIMITS.maxWaitMs + DEFAULTS.totalTimeoutMs).toBeLessThan(DEFAULT_MODULE_TIMEOUT_MS);
  });

  test('each part has a limit', () => {
    for (const value of [AXE_LIMITS.timeoutMs, KEYBOARD_LIMITS.deadlineMs, KEYBOARD_LIMITS.maxPresses, KEYBOARD_LIMITS.maxVisualChecks, DEFAULTS.totalTimeoutMs]) {
      expect(Number.isFinite(value)).toBe(true);
      expect(value).toBeGreaterThan(0);
    }
  });

  test('the keyboard test stops by itself well before the limit of withSafePage', () => {
    expect(KEYBOARD_LIMITS.deadlineMs * 2).toBeLessThan(DEFAULTS.totalTimeoutMs);
  });
});