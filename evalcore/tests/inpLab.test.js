// Tests for the INP test with several runs (no Chrome needed: the engine and the page are pretend).
const { runInpLab, summarizeRun, failedRun, wantsAnotherRun, minRunMs, INP_LAB, MESSAGES } = require('../src/browser/inpLab');
const { EMULATION, LIMITS: ENGINE_LIMITS } = require('../src/browser/inpMeasure');

const ADDRESS = 'https://www.example.com/page';

// A result of the engine (measureInp) with the parts that the INP test reads.
const engine = (inpMs, extra = {}) => ({
  source: 'event-timing',
  formFactor: 'mobile',
  cpuSlowdown: 4,
  inpMs,
  belowFloor: false,
  interactionCount: inpMs === null ? 0 : 5,
  delivered: 5,
  plan: { candidates: 30, planned: 6 },
  skipped: [],
  reloads: 0,
  stalls: 0,
  closedLayers: 0,
  stopped: null,
  elapsedMs: 10000,
  note: null,
  blocked: { navigations: 2, writes: 3, list: [{ kind: 'write', method: 'POST', url: 'https://x.example/secret/path' }] },
  slowest: inpMs === null ? [] : [{ kind: 'button', action: 'tap', tag: 'button', label: 'Menu', selector: 'div > button', durationMs: inpMs, inputDelayMs: 1, processingMs: 2, presentationMs: 3 }],
  ...extra,
});

// A pretend page and a pretend clock. Every run of the pretend engine moves the clock by "runMs".
function setup({ results, runMs = 10000, gotoFails = false, viewportFails = false } = {}) {
  const log = { goto: [], viewports: [], agents: [], measure: [] };
  let t = 1000;
  const page = {
    setViewport: async (viewport) => {
      if (viewportFails) throw new Error('Target closed');
      log.viewports.push(viewport);
    },
    setUserAgent: async (agent) => log.agents.push(agent),
    goto: async (address, options) => {
      if (gotoFails) throw new Error('net::ERR_FAILED');
      log.goto.push({ address, options });
    },
    waitForNetworkIdle: async () => {},
  };
  let call = 0;
  const measure = async (givenPage, options) => {
    log.measure.push(options);
    t += runMs;
    const next = results[Math.min(call, results.length - 1)];
    call += 1;
    return typeof next === 'function' ? next() : next;
  };
  return { page, measure, now: () => t, log };
}
const lab = (env, options = {}) => runInpLab(env.page, ADDRESS, { measure: env.measure, now: env.now, ...options });

describe('the number of runs', () => {
  test('a fast first run does not stop the test: three runs, and the middle value (GitHub gave 184 ms one time and 352 ms the next)', async () => {
    const env = setup({ results: [engine(184), engine(352), engine(300)] });
    const result = await lab(env);
    expect(result).toMatchObject({ inpMs: 300, runCount: 3, applicable: true, stopped: null });
    expect(result.runs.map((run) => run.inpMs)).toEqual([184, 352, 300]);
    expect(env.log.goto).toHaveLength(3);
  });

  test('one odd run (3192 ms) does not become the result when there are three runs', async () => {
    const result = await lab(setup({ results: [engine(352), engine(3192), engine(340)] }));
    expect(result.inpMs).toBe(352);
  });

  test('the old shortcut still works when it is switched on: a first run at exactly 200 ms is enough, and one at 201 ms is not', async () => {
    const limits = { fastEnoughMs: 200 };
    expect((await lab(setup({ results: [engine(200)] }), { limits })).runCount).toBe(1);
    expect((await lab(setup({ results: [engine(201)] }), { limits })).runCount).toBe(3);
  });

  test('three runs fit in the time of the test when each takes 45 s', async () => {
    const env = setup({ results: [engine(500), engine(300), engine(400)], runMs: 45000 });
    expect((await lab(env)).runCount).toBe(3);
  });

  test('a slow first run is followed by two more, and the middle value is kept', async () => {
    const env = setup({ results: [engine(500), engine(300), engine(400)] });
    const result = await lab(env);
    expect(result.runCount).toBe(3);
    expect(result.runs.map((run) => run.inpMs)).toEqual([500, 300, 400]);
    expect(result.inpMs).toBe(400);
    expect(env.log.goto).toHaveLength(3);
  });

  test('never more than three runs', async () => {
    const env = setup({ results: [engine(900)], runMs: 1000 });
    expect((await lab(env)).runCount).toBe(3);
    expect(env.log.measure).toHaveLength(3);
  });

  test('with two values the higher one is kept, so a bad run is not hidden', async () => {
    // Every run takes 55 s: after two runs, less than the time for another run is left.
    const env = setup({ results: [engine(500), engine(300)], runMs: 55000 });
    const result = await lab(env);
    expect(result.runCount).toBe(2);
    expect(result.inpMs).toBe(500);
  });

  test('no new run is started when too little time is left', async () => {
    const env = setup({ results: [engine(500)], runMs: 110000 });
    const result = await lab(env);
    expect(result.runCount).toBe(1);
    expect(INP_LAB.phaseMs - 110000).toBeLessThan(minRunMs(INP_LAB));
  });

  test('a failed run in the middle is kept in the list, and the other values still give the result', async () => {
    const env = setup({ results: [engine(500), engine(null, { plan: { candidates: 30, planned: 6 } })] });
    const result = await lab(env);
    expect(result.runCount).toBe(2);
    expect(result.inpMs).toBe(500);
  });
});

describe('the time of the engine', () => {
  test('the first run gets the full time of the engine, a later run only what is left', async () => {
    const env = setup({ results: [engine(500), engine(400)], runMs: 100000 });
    await lab(env);
    expect(env.log.measure[0]).toEqual({ formFactor: 'mobile', limits: { deadlineMs: INP_LAB.runDeadlineMs } });
    // 150 s - 100 s = 50 s left; the load and the answer of the last element need 36 s; 14 s remain for the engine.
    expect(env.log.measure[1].limits.deadlineMs).toBe(50000 - INP_LAB.overheadMs);
  });

  test('the engine always gets at least the minimum time', async () => {
    const env = setup({ results: [engine(500)], runMs: 1 });
    await lab(env, { limits: { phaseMs: INP_LAB.overheadMs + 2000 } });
    expect(env.log.measure[0].limits.deadlineMs).toBe(INP_LAB.minDeadlineMs);
  });

  test('the load, the settle time and the answer of the last element fit in the extra time of a run', () => {
    expect(INP_LAB.overheadMs).toBeGreaterThanOrEqual(INP_LAB.loadTimeoutMs + INP_LAB.settleMs + ENGINE_LIMITS.prepareTimeoutMs + ENGINE_LIMITS.actionTimeoutMs);
  });
});

describe('a page that goes wrong', () => {
  test('a frozen page gives 5000 ms "or more", and no other run is made', async () => {
    const frozen = engine(5000, {
      stopped: 'hung',
      slowest: [{ kind: 'link', action: 'stuck', tag: 'a', label: 'Register', durationMs: 5000, inputDelayMs: 0, processingMs: 0, presentationMs: 0 }],
    });
    const env = setup({ results: [frozen, engine(100)] });
    const result = await lab(env);
    expect(result).toMatchObject({ inpMs: 5000, lowerBound: true, runCount: 1, stopped: 'hung' });
    expect(env.log.measure).toHaveLength(1);
  });

  test('a page that froze in a later run: the frozen value is the higher one', async () => {
    const frozen = engine(5000, { stopped: 'hung', slowest: [{ kind: 'link', action: 'stuck', tag: 'a', label: 'R', durationMs: 5000, inputDelayMs: 0, processingMs: 0, presentationMs: 0 }] });
    const result = await lab(setup({ results: [engine(400), frozen] }));
    expect(result).toMatchObject({ inpMs: 5000, lowerBound: true, runCount: 2 });
  });

  test('a real slow answer of exactly 5000 ms or more in a stopped run is not marked as "or more"', async () => {
    const slow = engine(6200, { stopped: 'hung', slowest: [{ kind: 'link', action: 'tap', tag: 'a', label: 'R', durationMs: 6200, inputDelayMs: 0, processingMs: 0, presentationMs: 0 }] });
    expect((await lab(setup({ results: [slow] }))).lowerBound).toBe(false);
  });

  test('a page that was too busy for the tool gives no value and no new run', async () => {
    const stalled = engine(null, { stopped: 'stalled', stalls: 2, note: 'The page was too busy for the tool to get an element ready, so the INP could not be measured.' });
    const env = setup({ results: [stalled, engine(100)] });
    const result = await lab(env);
    expect(result).toMatchObject({ inpMs: null, stopped: 'stalled', runCount: 1, applicable: true });
    expect(result.note).toBe(stalled.note);
    expect(env.log.measure).toHaveLength(1);
  });

  test('a page without any element to use is "not applicable", not an error', async () => {
    const none = engine(null, { plan: { candidates: 0, planned: 0 }, note: 'The page has no buttons, links or fields that can be used safely, so the INP could not be measured.' });
    const result = await lab(setup({ results: [none] }));
    expect(result).toMatchObject({ inpMs: null, applicable: false, stopped: null, runCount: 1 });
    expect(result.note).toBe(none.note);
  });

  test('elements were used but nothing reached the page: no value, but the page is "applicable"', async () => {
    const result = await lab(setup({ results: [engine(null, { note: 'The interactions did not reach the page, so the INP could not be measured.' })] }));
    expect(result).toMatchObject({ inpMs: null, applicable: true, runCount: 1 });
  });

  test('a page that cannot be loaded again gives no value and a safe message, and does not throw', async () => {
    const env = setup({ results: [engine(100)], gotoFails: true });
    const result = await lab(env);
    expect(result).toMatchObject({ inpMs: null, stopped: 'error', runCount: 1 });
    expect(result.note).toBe(MESSAGES.load);
    expect(env.log.measure).toHaveLength(0);
  });

  test('a browser that cannot be set up gives no value and a safe message, and does not throw', async () => {
    const result = await lab(setup({ results: [engine(100)], viewportFails: true }));
    expect(result).toMatchObject({ inpMs: null, stopped: 'error' });
    expect(result.note).toBe(MESSAGES.load);
  });

  test('an engine that throws gives "error", and does not throw', async () => {
    const env = setup({
      results: [
        () => {
          throw new Error('Execution context was destroyed');
        },
      ],
    });
    const result = await lab(env);
    expect(result).toMatchObject({ inpMs: null, stopped: 'error' });
    expect(result.note).toBe(MESSAGES.error);
  });

  test('an engine that never answers is stopped by the hard time limit', async () => {
    const page = { setViewport: async () => {}, setUserAgent: async () => {}, goto: async () => {}, waitForNetworkIdle: async () => {} };
    const started = Date.now();
    const result = await runInpLab(page, ADDRESS, { measure: () => new Promise(() => {}), limits: { phaseMs: 400 } });
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result).toMatchObject({ inpMs: null, stopped: 'stalled', runCount: 1 });
    expect(result.note).toBe(MESSAGES.cap);
  });

  test('a page that never finishes loading is stopped by the hard time limit too', async () => {
    const page = { setViewport: async () => {}, setUserAgent: async () => {}, goto: () => new Promise(() => {}), waitForNetworkIdle: async () => {} };
    const result = await runInpLab(page, ADDRESS, { measure: async () => engine(100), limits: { phaseMs: 400, loadTimeoutMs: 10000 } });
    expect(result.inpMs).toBeNull();
    expect(['error', 'stalled']).toContain(result.stopped);
  });
});

describe('the setting of the page', () => {
  test('the phone settings are applied and the page is loaded again before every run', async () => {
    const env = setup({ results: [engine(500), engine(400), engine(450)] });
    await lab(env);
    expect(env.log.viewports).toEqual([EMULATION.mobile.viewport, EMULATION.mobile.viewport, EMULATION.mobile.viewport]);
    expect(env.log.agents).toEqual(Array(3).fill(EMULATION.mobile.userAgent));
    expect(env.log.goto.map((call) => call.address)).toEqual(Array(3).fill(ADDRESS));
    expect(env.log.goto[0].options.waitUntil).toBe('load');
  });

  test('the desktop setting uses the desktop browser and tells the engine', async () => {
    const env = setup({ results: [engine(100, { formFactor: 'desktop', cpuSlowdown: 1 })] });
    const result = await lab(env, { formFactor: 'desktop' });
    expect(env.log.viewports[0]).toEqual(EMULATION.desktop.viewport);
    expect(env.log.agents[0]).toBe(EMULATION.desktop.userAgent);
    expect(env.log.measure[0].formFactor).toBe('desktop');
    expect(result).toMatchObject({ formFactor: 'desktop', cpuSlowdown: 1 });
  });

  test('anything else than "desktop" is the phone setting', async () => {
    const env = setup({ results: [engine(100)] });
    expect((await lab(env, { formFactor: 'tablet' })).formFactor).toBe('mobile');
  });
});

describe('what is kept', () => {
  test('keeps the counts and the slowest interactions of a run, but not the addresses of the stopped requests', () => {
    const run = summarizeRun(engine(312, { skipped: [{}, {}], reloads: 1, stalls: 0, closedLayers: 2 }));
    expect(run).toMatchObject({
      inpMs: 312,
      lowerBound: false,
      belowFloor: false,
      interactionCount: 5,
      delivered: 5,
      elements: { found: 30, used: 6, skipped: 2 },
      reloads: 1,
      closedLayers: 2,
      stopped: null,
      blocked: { navigations: 2, writes: 3 },
    });
    expect(run.slowest).toEqual([{ kind: 'button', action: 'tap', tag: 'button', label: 'Menu', durationMs: 312, inputDelayMs: 1, processingMs: 2, presentationMs: 3 }]);
    expect(JSON.stringify(run)).not.toContain('secret');
    expect(JSON.stringify(run)).not.toContain('selector');
  });

  test('texts of the website are cut and cleaned', () => {
    const label = `Menu\u0000${'x'.repeat(500)}`;
    const run = summarizeRun(engine(100, { slowest: [{ kind: 'button', action: 'tap', tag: 'button', label, durationMs: 100, inputDelayMs: 0, processingMs: 0, presentationMs: 0 }], note: `note\u0001${'y'.repeat(500)}` }));
    expect(run.slowest[0].label.length).toBeLessThanOrEqual(63);
    expect(run.slowest[0].label).not.toContain('\u0000');
    expect(run.note.length).toBeLessThanOrEqual(203);
    expect(run.note).not.toContain('\u0001');
  });

  test('keeps at most the three slowest interactions', () => {
    const many = Array.from({ length: 6 }, (_, i) => ({ kind: 'button', action: 'tap', tag: 'button', label: `B${i}`, durationMs: 100 - i, inputDelayMs: 0, processingMs: 0, presentationMs: 0 }));
    expect(summarizeRun(engine(100, { slowest: many })).slowest).toHaveLength(3);
  });

  test('a result that is too fast for Chrome to write an entry keeps its "or less" mark', async () => {
    const fast = () => engine(16, { belowFloor: true, interactionCount: 0, delivered: 6, note: 'All 6 interactions were answered in less than 16 ms.' });
    const result = await lab(setup({ results: [fast(), fast(), fast()] }));
    expect(result).toMatchObject({ inpMs: 16, belowFloor: true, delivered: 6, runCount: 3 });
  });

  test('the result can be saved as JSON and does not change the result of the engine', async () => {
    const original = engine(500);
    const copy = JSON.parse(JSON.stringify(original));
    const result = await lab(setup({ results: [original, original, original] }));
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
    expect(original).toEqual(copy);
  });

  test('a failed run has the same shape as a real one', () => {
    expect(Object.keys(failedRun('load')).sort()).toEqual(Object.keys(summarizeRun(engine(100))).sort());
  });
});

describe('wantsAnotherRun', () => {
  const run = (extra) => ({ inpMs: 500, stopped: null, ...extra });
  test('says yes after a slow first run, and no in the other cases', () => {
    expect(wantsAnotherRun([run()], INP_LAB)).toBe(true);
    expect(wantsAnotherRun([run({ inpMs: 100 })], INP_LAB)).toBe(true);
    expect(wantsAnotherRun([run({ inpMs: 100 })], { ...INP_LAB, fastEnoughMs: 200 })).toBe(false);
    expect(wantsAnotherRun([run({ inpMs: null })], INP_LAB)).toBe(false);
    for (const stopped of ['hung', 'stalled', 'error']) expect(wantsAnotherRun([run({ stopped })], INP_LAB)).toBe(false);
    expect(wantsAnotherRun([run(), run(), run()], INP_LAB)).toBe(false);
    expect(wantsAnotherRun([run({ inpMs: 100 }), run({ inpMs: 100 })], INP_LAB)).toBe(true);
  });
});

describe('the limits', () => {
  test('are sensible', () => {
    expect(INP_LAB.maxRuns).toBe(3);
    expect(INP_LAB.fastEnoughMs).toBe(0);
    expect(INP_LAB.phaseMs).toBe(150 * 1000);
    expect(INP_LAB.phaseMs).toBeGreaterThanOrEqual(3 * 45 * 1000);
    expect(INP_LAB.runDeadlineMs).toBeLessThanOrEqual(30 * 1000);
    expect(minRunMs(INP_LAB)).toBeLessThan(INP_LAB.phaseMs);
  });
});
