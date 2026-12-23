// The repeated Lighthouse runs and the middle value (no Chrome needed).
const { REPEAT, REPEATED, valueOf, pickMiddle, spreadPercent, runRepeated } = require('../src/modules/lighthouseRepeat');
const { buildResults, createPerformanceModule } = require('../src/modules/performanceModule');

const audit = (numericValue) => ({ id: 'x', score: 1, scoreDisplayMode: 'numeric', numericValue });
// A summary like the one of lighthouseRunner.js: LCP in ms, CLS, page size in bytes (summary audits only as far as the measures need).
const summaryOf = ({ lcp = 2000, cls = 0.05, bytes = 1000000, tag = '', saving = null, lost } = {}) => ({
  ...(lost === undefined ? {} : { insightsLost: lost }),
  source: 'lighthouse',
  lighthouseVersion: '13.5.0',
  formFactor: 'mobile',
  throttling: 'simulate',
  finalUrl: `https://www.example.com/${tag}`,
  warnings: [],
  audits: {
    'largest-contentful-paint': audit(lcp),
    'cumulative-layout-shift': audit(cls),
    'total-byte-weight': audit(bytes),
    ...(saving === null ? {} : { 'image-delivery-insight': { id: 'image-delivery-insight', scoreDisplayMode: 'numeric', numericValue: 0, details: { debugData: { wastedBytes: saving } } } }),
  },
});

// A clock that moves by the given steps: every call of now() gives the next time.
const clockOf = (steps) => {
  let t = 0;
  const queue = [...steps];
  return () => {
    t += queue.length ? queue.shift() : 0;
    return t;
  };
};

describe('valueOf and spreadPercent', () => {
  test('give the measured value of a criterion, or null', () => {
    expect(valueOf(summaryOf({ lcp: 2345 }), 'A11')).toBe(2.345);
    expect(valueOf(summaryOf({ cls: 0.12345 }), 'A12')).toBe(0.1235);
    expect(valueOf(summaryOf({ bytes: 2500000 }), 'A15')).toBe(2.5);
    expect(valueOf({ audits: {} }, 'A11')).toBeNull();
    expect(valueOf(null, 'A11')).toBeNull();
    expect(valueOf(summaryOf(), 'A13')).toBeNull();
  });

  test('the spread is the range as a percentage of the middle value', () => {
    expect(spreadPercent([2, 3, 4], 3)).toBe(66.7);
    expect(spreadPercent([3, 3, 3], 3)).toBe(0);
    expect(spreadPercent([0, 0, 0], 0)).toBe(0);
    expect(spreadPercent([0, 0.1], 0)).toBeNull();
    expect(spreadPercent([2, null, null], 2)).toBeNull();
    expect(spreadPercent([2, null, 4], 4)).toBe(50);
  });
});

describe('pickMiddle', () => {
  test('takes the middle value of three runs, per criterion, with the run it came from', () => {
    const runs = [summaryOf({ lcp: 4000, cls: 0.3, bytes: 3000000, tag: '1' }), summaryOf({ lcp: 2000, cls: 0.2, bytes: 5000000, tag: '2' }), summaryOf({ lcp: 3000, cls: 0.1, bytes: 4000000, tag: '3' })];
    const pick = pickMiddle(runs);
    expect(pick.A11).toMatchObject({ values: [4, 2, 3], chosenRun: 3 });
    expect(pick.A11.summary).toBe(runs[2]);
    expect(pick.A12).toMatchObject({ values: [0.3, 0.2, 0.1], chosenRun: 2 });
    expect(pick.A12.summary).toBe(runs[1]);
    expect(pick.A15).toMatchObject({ values: [3, 5, 4], chosenRun: 3 });
    expect(pick.A15.summary).toBe(runs[2]);
  });

  test('for two runs it takes the higher value, so a bad run is not hidden', () => {
    const runs = [summaryOf({ lcp: 2000, tag: '1' }), summaryOf({ lcp: 5000, tag: '2' })];
    expect(pickMiddle(runs).A11).toMatchObject({ chosenRun: 2, values: [2, 5] });
  });

  test('a run without a value is left out of the middle but stays in the list as null', () => {
    const empty = { audits: {} };
    const runs = [summaryOf({ lcp: 2000, tag: '1' }), empty, summaryOf({ lcp: 6000, tag: '3' })];
    const pick = pickMiddle(runs);
    expect(pick.A11.values).toEqual([2, null, 6]);
    expect(pick.A11.chosenRun).toBe(3);
  });

  test('equal values pick the earlier run, and a criterion without any value is missing', () => {
    const runs = [summaryOf({ lcp: 2000, tag: '1' }), summaryOf({ lcp: 2000, tag: '2' })];
    expect(pickMiddle(runs).A11.chosenRun).toBe(1);
    expect(pickMiddle([{ audits: {} }])).toEqual({});
  });

  test('A15: a run that missed the image savings is not used when another run of nearly the same size found them', () => {
    // the real case: 2.883707 MB with 2.87 MB of savings, 2.883599 MB with none, and 2.883599 MB with 2.87 MB
    const runs = [summaryOf({ bytes: 2883707, saving: 2868132, tag: '1' }), summaryOf({ bytes: 2883599, saving: 0, tag: '2' }), summaryOf({ bytes: 2883599, saving: 2868132, tag: '3' })];
    const pick = pickMiddle(runs);
    // runs 1 and 3 have the same savings: the earlier one is kept
    expect(pick.A15.chosenRun).toBe(1);
    expect(pick.A15.summary).toBe(runs[0]);
    expect(pick.A15.values).toEqual([2.884, 2.884, 2.884]);
    // the same without the first run: the run with the savings (run 3) wins against the one without (run 2)
    expect(pickMiddle([runs[1], runs[2]]).A15.chosenRun).toBe(2);
  });

  test('A15: a run whose size is not close to the middle size is not chosen because of its savings', () => {
    const runs = [summaryOf({ bytes: 1000000, saving: 900000, tag: '1' }), summaryOf({ bytes: 3000000, saving: 0, tag: '2' }), summaryOf({ bytes: 5000000, saving: 4000000, tag: '3' })];
    expect(pickMiddle(runs).A15.chosenRun).toBe(2);
  });

  test('A15: with no savings in any run, the middle run is kept as before', () => {
    const runs = [summaryOf({ bytes: 3000000, tag: '1' }), summaryOf({ bytes: 3010000, tag: '2' }), summaryOf({ bytes: 3020000, tag: '3' })];
    expect(pickMiddle(runs).A15.chosenRun).toBe(2);
  });

  test('A15: a size exactly at the tolerance counts as close, and just beyond it does not', () => {
    const base = 4000000;
    const inside = [summaryOf({ bytes: base, saving: 0, tag: '1' }), summaryOf({ bytes: base, saving: 0, tag: '2' }), summaryOf({ bytes: base * 1.05, saving: 500, tag: '3' })];
    expect(pickMiddle(inside).A15.chosenRun).toBe(3);
    const outside = [summaryOf({ bytes: base, saving: 0, tag: '1' }), summaryOf({ bytes: base, saving: 0, tag: '2' }), summaryOf({ bytes: base * 1.06, saving: 500, tag: '3' })];
    expect(pickMiddle(outside).A15.chosenRun).not.toBe(3);
  });

  test('a run that could not build the Lighthouse insights is used last, when a healthy run has nearly the same value', () => {
    // the middle run (2) lost its insights: the healthy run 1 (4 % lower) is used for the facts next to the value
    const runs = [summaryOf({ lcp: 2000, tag: '1', lost: false }), summaryOf({ lcp: 2080, tag: '2', lost: true }), summaryOf({ lcp: 2300, tag: '3', lost: false })];
    const pick = pickMiddle(runs);
    expect(pick.A11.chosenRun).toBe(1);
    expect(pick.A11.lost).toEqual([false, true, false]);
    // a lost run far from the middle value does not change anything, and a lost middle run with no healthy run nearby is kept
    const far = [summaryOf({ lcp: 2000, tag: '1', lost: false }), summaryOf({ lcp: 3000, tag: '2', lost: true }), summaryOf({ lcp: 4000, tag: '3', lost: false })];
    expect(pickMiddle(far).A11.chosenRun).toBe(2);
  });

  test('A15: the image savings of a run that lost its insights are not counted, even when they look like a number', () => {
    const runs = [summaryOf({ bytes: 3000000, saving: 900000, tag: '1', lost: true }), summaryOf({ bytes: 3000000, saving: 800000, tag: '2', lost: false })];
    expect(pickMiddle(runs).A15.chosenRun).toBe(2);
  });

  test('when every run lost its insights the middle run is kept as before', () => {
    const runs = [summaryOf({ lcp: 2000, tag: '1', lost: true }), summaryOf({ lcp: 2100, tag: '2', lost: true }), summaryOf({ lcp: 2200, tag: '3', lost: true })];
    expect(pickMiddle(runs).A11.chosenRun).toBe(2);
  });

  test('only A11, A12 and A15 are repeated', () => {
    expect(REPEATED).toEqual(['A11', 'A12', 'A15']);
  });
});

describe('runRepeated', () => {
  test('makes three runs on a fast page and keeps all of them', async () => {
    let n = 0;
    const calls = [];
    const result = await runRepeated(async (timeoutMs) => { calls.push(timeoutMs); n += 1; return summaryOf({ lcp: n * 1000, tag: String(n) }); }, { now: clockOf([0, 30000, 0, 30000, 0, 30000, 0, 30000]) });
    expect(calls.length).toBe(3);
    expect(calls[0]).toBeUndefined();
    expect(result.repeat).toMatchObject({ runCount: 3, failed: 0, stopped: 'complete', maxRuns: 3 });
    expect(result.repeat.durationsMs).toEqual([30000, 30000, 30000]);
    expect(result.repeat.pick.A11.values).toEqual([1, 2, 3]);
    expect(result.finalUrl).toBe('https://www.example.com/1');
  });

  test('the time limit of an extra run is never longer than what is left of the budget', async () => {
    const calls = [];
    await runRepeated(async (timeoutMs) => { calls.push(timeoutMs); return summaryOf(); }, { now: clockOf([0, 40000, 0, 40000, 0, 40000]) });
    expect(calls[1]).toBe(REPEAT.extraBudgetMs);
    expect(calls[2]).toBe(REPEAT.extraBudgetMs - 40000);
  });

  test('a slow page gets fewer runs: no extra run starts when the slowest run does not fit in the time left', async () => {
    let n = 0;
    // first run 100 s: 100 * 1.25 = 125 s fits in 140 s (one extra), then 140 - 100 = 40 s is left and 125 s does not fit
    const result = await runRepeated(async () => { n += 1; return summaryOf(); }, { now: clockOf([0, 100000, 0, 100000]) });
    expect(n).toBe(2);
    expect(result.repeat).toMatchObject({ runCount: 2, stopped: 'time' });
  });

  test('a first run that takes longer than the whole budget gives one run only', async () => {
    let n = 0;
    const result = await runRepeated(async () => { n += 1; return summaryOf(); }, { now: clockOf([0, 120000]) });
    expect(n).toBe(1);
    expect(result.repeat).toMatchObject({ runCount: 1, stopped: 'time' });
  });

  test('a failed extra run is ignored, and ends the loop; the first run still counts', async () => {
    let n = 0;
    const result = await runRepeated(async () => { n += 1; if (n === 2) throw new Error('boom'); return summaryOf({ lcp: 1000 * n }); }, { now: clockOf([0, 30000, 0, 20000]) });
    expect(n).toBe(2);
    expect(result.repeat).toMatchObject({ runCount: 1, failed: 1, stopped: 'failed' });
    expect(result.repeat.pick.A11.values).toEqual([1]);
  });

  test('no extra run starts when less than the smallest useful time is left, even if the slowest run would fit', async () => {
    let n = 0;
    const limits = { extraBudgetMs: 30000, minRunMs: 28000 };
    // first run 4 s, second 4 s: 26 s are left, 4 * 1.25 = 5 s would fit, but 26 s is less than the smallest useful time
    const result = await runRepeated(async () => { n += 1; return summaryOf(); }, { limits, now: clockOf([0, 4000, 0, 4000]) });
    expect(n).toBe(2);
    expect(result.repeat.stopped).toBe('time');
  });

  test('a failed first run is thrown, as before', async () => {
    await expect(runRepeated(async () => { throw new Error('first'); })).rejects.toThrow('first');
  });

  test('maxRuns 1 makes one run only', async () => {
    let n = 0;
    const result = await runRepeated(async () => { n += 1; return summaryOf(); }, { limits: { maxRuns: 1 } });
    expect(n).toBe(1);
    expect(result.repeat).toMatchObject({ runCount: 1, stopped: 'complete' });
  });

  test('the budget and run count of REPEAT are the documented ones', () => {
    expect(REPEAT).toMatchObject({ maxRuns: 3, extraBudgetMs: 140000 });
  });
});

describe('the results of the module with several runs', () => {
  const three = () => {
    const runs = [summaryOf({ lcp: 4000, cls: 0.3, bytes: 3000000, tag: '1' }), summaryOf({ lcp: 2000, cls: 0.2, bytes: 5000000, tag: '2' }), summaryOf({ lcp: 3000, cls: 0.1, bytes: 4000000, tag: '3' })];
    return { ...runs[0], repeat: { runCount: 3, maxRuns: 3, failed: 0, stopped: 'complete', durationsMs: [1, 2, 3], pick: pickMiddle(runs) } };
  };

  test('A11, A12 and A15 have the middle value, with the runs next to it', () => {
    const results = buildResults(three(), null, null, null, null);
    const by = Object.fromEntries(results.map((r) => [r.criterionCode, r]));
    expect(by.A11.measuredValue).toBe(3);
    expect(by.A12.measuredValue).toBe(0.2);
    expect(by.A15.measuredValue).toBe(4);
    expect(by.A11.details.measurement.runs).toEqual({ count: 3, values: [4, 2, 3], chosenRun: 3, spreadPercent: 66.7, stopped: 'complete', failed: 0, insightsLostRuns: 0, chosenRunLostInsights: false });
    expect(by.A12.details.measurement.runs.chosenRun).toBe(2);
    // the facts next to the value come from the same run
    expect(by.A11.details.run.finalUrl).toBe('https://www.example.com/3');
    expect(by.A12.details.run.finalUrl).toBe('https://www.example.com/2');
    expect(by.A15.details.run.finalUrl).toBe('https://www.example.com/3');
  });

  test('A13 and A14 are not changed by the extra runs', () => {
    const results = buildResults(three(), null, null, null, null);
    expect(results[2].details.measurement).toBeUndefined();
    expect(results[3].details.measured).toBe(false);
  });

  test('the module makes three runs and the results keep the middle values', async () => {
    let n = 0;
    const values = [4000, 2000, 3000];
    const mod = createPerformanceModule({
      withPage: async (url, work) => work({ page: {} }),
      lighthouse: async () => summaryOf({ lcp: values[n++] }),
      inp: async () => null,
      mobile: async () => null,
      field: async () => null,
    });
    const results = await mod.run({ finalUrl: new URL('https://www.example.com/') });
    expect(n).toBe(3);
    expect(results[0].measuredValue).toBe(3);
    expect(results[0].details.measurement.runs.values).toEqual([4, 2, 3]);
  });

  test('a repeat setting of 1 gives one run', async () => {
    let n = 0;
    const mod = createPerformanceModule({
      withPage: async (url, work) => work({ page: {} }),
      lighthouse: async () => { n += 1; return summaryOf(); },
      inp: async () => null,
      mobile: async () => null,
      field: async () => null,
      repeat: { maxRuns: 1 },
    });
    const results = await mod.run({ finalUrl: new URL('https://www.example.com/') });
    expect(n).toBe(1);
    expect(results[0].details.measurement.runs.count).toBe(1);
  });

  test('an extra run that fails does not change the result of the first', async () => {
    let n = 0;
    const mod = createPerformanceModule({
      withPage: async (url, work) => work({ page: {} }),
      lighthouse: async () => { n += 1; if (n > 1) throw new Error('later'); return summaryOf({ lcp: 2500 }); },
      inp: async () => null,
      mobile: async () => null,
      field: async () => null,
    });
    const results = await mod.run({ finalUrl: new URL('https://www.example.com/') });
    expect(results[0].measuredValue).toBe(2.5);
    expect(results[0].details.measurement.runs).toMatchObject({ count: 1, failed: 1, stopped: 'failed' });
  });
});

describe('the text of the check tool', () => {
  const { describeRuns, formatResultsText } = require('../src/browser/checkPerformance');
  const withRuns = (extra = {}) => {
    const runs = [summaryOf({ lcp: 4000, bytes: 3000000 }), summaryOf({ lcp: 2000, bytes: 5000000 }), summaryOf({ lcp: 3000, bytes: 4000000 })];
    return buildResults({ ...runs[0], repeat: { runCount: 3, maxRuns: 3, failed: 0, stopped: 'complete', durationsMs: [], pick: pickMiddle(runs), ...extra } }, null, null, null, null);
  };

  test('one line for each repeated criterion, with the values, the kept run and the spread', () => {
    const lines = describeRuns(withRuns());
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe('A11 Lighthouse runs (seconds): 4, 2, 3  (3 runs, the middle value is kept, run 3, spread 66.7%)');
    expect(lines[2]).toContain('A15 Lighthouse runs (MB): 3, 5, 4');
  });

  test('says why there were fewer runs', () => {
    const results = withRuns();
    results[0].details.measurement.runs = { ...results[0].details.measurement.runs, count: 1, stopped: 'time', values: [4], chosenRun: 1, spreadPercent: null };
    expect(describeRuns(results)[0]).toBe('A11 Lighthouse runs (seconds): 4  (1 run, the middle value is kept, run 1, no more runs: not enough time left)');
    results[0].details.measurement.runs.stopped = 'failed';
    expect(describeRuns(results)[0]).toContain('a later run failed and was ignored');
  });

  test('the whole text shows the lines, and nothing is added when there are no runs', () => {
    expect(formatResultsText(withRuns())).toContain('A12 Lighthouse runs: 0.05, 0.05, 0.05');
    expect(describeRuns(buildResults(null, null, 'x', null, null))).toEqual([]);
  });
});


describe('the watcher for the Lighthouse insight error', () => {
  const { startInsightWatch, isInsightBug } = require('../src/browser/lighthouseRunner');
  const bug = () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'url')");
    err.stack = "TypeError: Cannot read properties of undefined (reading 'url')\n    at Module.createGraph (file:///x/node_modules/@paulirish/trace_engine/models/trace/LanternComputationData.js:355:39)";
    return err;
  };

  test('recognizes only the known error of the trace engine', () => {
    expect(isInsightBug([bug()])).toBe(true);
    expect(isInsightBug(['text'])).toBe(false);
    expect(isInsightBug([new TypeError("Cannot read properties of undefined (reading 'url')")])).toBe(false);
    const other = new Error('boom');
    other.stack = 'Error: boom\n at trace_engine';
    expect(isInsightBug([other])).toBe(false);
    expect(isInsightBug([])).toBe(false);
  });

  test('counts the error, keeps it off the screen, and passes every other message on', () => {
    const seen = [];
    const original = console.error;
    console.error = (...args) => seen.push(args);
    try {
      const stop = startInsightWatch();
      console.error(bug());
      console.error('another message');
      expect(stop()).toBe(1);
      expect(seen).toEqual([['another message']]);
    } finally {
      console.error = original;
    }
  });

  test('puts console.error back when the last watcher stops, and counts for each run separately', () => {
    const original = console.error;
    console.error = () => {};
    const before = console.error;
    try {
      const first = startInsightWatch();
      console.error(bug());
      const second = startInsightWatch();
      console.error(bug());
      expect(second()).toBe(1);
      expect(first()).toBe(2);
      expect(console.error).toBe(before);
      expect(first()).toBe(0);
    } finally {
      console.error = original;
    }
  });

  test('does not put back an old console.error over a newer one', () => {
    const original = console.error;
    const newer = () => {};
    try {
      const stop = startInsightWatch();
      console.error = newer;
      stop();
      expect(console.error).toBe(newer);
    } finally {
      console.error = original;
    }
  });
});

describe('the module with a new tab for each Lighthouse run', () => {
  const run = async (extra = {}) => {
    const tabs = [];
    const page = { name: 'first', close: jest.fn() };
    const mod = createPerformanceModule({
      withPage: async (url, work) => work({ page, newPage: async () => { const tab = { name: `tab${tabs.length + 1}`, close: jest.fn(async () => {}) }; tabs.push(tab); return tab; } }),
      lighthouse: async (tab) => summaryOf({ tag: tab.name }),
      inp: async () => null,
      mobile: async () => null,
      field: async () => null,
      ...extra,
    });
    const results = await mod.run({ finalUrl: new URL('https://www.example.com/') });
    return { tabs, page, results };
  };

  test('three runs use three new tabs, each is closed, and the first tab is not closed', async () => {
    const { tabs, page } = await run();
    expect(tabs).toHaveLength(3);
    for (const tab of tabs) expect(tab.close).toHaveBeenCalledTimes(1);
    expect(page.close).not.toHaveBeenCalled();
  });

  test('a tab is closed also when the run fails', async () => {
    let n = 0;
    const { tabs, results } = await run({ lighthouse: async () => { n += 1; if (n === 2) throw new Error('later'); return summaryOf({ lcp: 2500 }); } });
    expect(tabs).toHaveLength(2);
    for (const tab of tabs) expect(tab.close).toHaveBeenCalledTimes(1);
    expect(results[0].measuredValue).toBe(2.5);
  });

  test('a tab that cannot be closed does not stop the scan', async () => {
    const closes = [];
    const page = { close: jest.fn() };
    const mod = createPerformanceModule({
      withPage: async (url, work) => work({ page, newPage: async () => ({ close: async () => { closes.push(1); throw new Error('cannot close'); } }) }),
      lighthouse: async () => summaryOf({ lcp: 2500 }),
      inp: async () => null, mobile: async () => null, field: async () => null,
    });
    const out = await mod.run({ finalUrl: new URL('https://www.example.com/') });
    expect(closes).toHaveLength(3);
    expect(out[0].measuredValue).toBe(2.5);
  });

  test('without newPage the first tab is used and is never closed', async () => {
    const page = { close: jest.fn() };
    const used = [];
    const mod = createPerformanceModule({
      withPage: async (url, work) => work({ page }),
      lighthouse: async (tab) => { used.push(tab); return summaryOf(); },
      inp: async () => null, mobile: async () => null, field: async () => null,
    });
    await mod.run({ finalUrl: new URL('https://www.example.com/') });
    expect(used).toEqual([page, page, page]);
    expect(page.close).not.toHaveBeenCalled();
  });

  test('the run information says how many runs lost their insights, and the check tool says so', () => {
    const { describeRuns } = require('../src/browser/checkPerformance');
    const runs = [summaryOf({ lcp: 2000, tag: '1', lost: true }), summaryOf({ lcp: 2100, tag: '2', lost: false }), summaryOf({ lcp: 2200, tag: '3', lost: true })];
    const results = buildResults({ ...runs[0], repeat: { runCount: 3, maxRuns: 3, failed: 0, stopped: 'complete', durationsMs: [], pick: pickMiddle(runs) } }, null, null, null, null);
    expect(results[0].details.measurement.runs).toMatchObject({ insightsLostRuns: 2, chosenRunLostInsights: false, chosenRun: 2 });
    expect(describeRuns(results)[0]).toContain('2 runs could not build the Lighthouse insight audits');
  });
});
