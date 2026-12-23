// The timing of a Lighthouse test is kept in a small form, to understand slow pages (no Chrome needed).
const { summarizeLighthouse, summarizeTiming, formatSummaryText } = require('../src/browser/lighthouseRunner');

const timing = {
  total: 122900.4,
  entries: [
    { name: 'lh:runner:gather', duration: 100000.2 },
    { name: 'lh:driver:navigate', duration: 57.1 },
    { name: 'lh:driver:navigate', duration: 52000.9 },
    { name: 'lh:runner:audit', duration: 9000.4 },
    { name: 'lh:runner:auditing', duration: 8900 },
    { name: 'lh:gather:getArtifact:FullPageScreenshot', duration: 1100.6 },
    { name: 'lh:audit:speed-index', duration: 157 },
    { name: 'lh:audit:long-tasks', duration: 20 },
    { name: 'lh:config', duration: 1307 },
    { name: 'lh:gather:getBenchmarkIndex', duration: 1052 },
    { name: 'lh:gather:getArtifact:TraceElements', duration: 257 },
    { name: 'lh:gather:collectStacks', duration: 24 },
  ],
};

describe('summarizeTiming', () => {
  test('keeps the totals of the main steps in milliseconds', () => {
    expect(summarizeTiming(timing)).toMatchObject({ totalMs: 122900, gatherMs: 100000, navigateMs: 52058, auditMs: 9000 });
  });

  test('keeps the six slowest steps, without the wrappers of the main steps', () => {
    const { slowest } = summarizeTiming(timing);
    expect(slowest).toHaveLength(6);
    expect(slowest[0]).toEqual({ name: 'lh:driver:navigate', ms: 52001 });
    expect(slowest.map((step) => step.name)).not.toContain('lh:runner:gather');
    expect(slowest.map((step) => step.name)).not.toContain('lh:runner:auditing');
    expect(slowest.map((step) => step.ms)).toEqual([...slowest.map((step) => step.ms)].sort((a, b) => b - a));
  });

  test('gives null when there is no timing, and ignores broken entries', () => {
    expect(summarizeTiming(undefined)).toBeNull();
    expect(summarizeTiming({})).toBeNull();
    const result = summarizeTiming({ total: 'x', entries: [null, { name: 5, duration: 1 }, { name: 'a', duration: NaN }, { name: 'ok', duration: 10 }] });
    expect(result.totalMs).toBeNull();
    expect(result.slowest).toEqual([{ name: 'ok', ms: 10 }]);
  });

  test('cuts a very long name', () => {
    expect(summarizeTiming({ total: 1, entries: [{ name: 'n'.repeat(500), duration: 1 }] }).slowest[0].name.length).toBeLessThanOrEqual(83);
  });
});

describe('the timing in the result and in the text', () => {
  const lhr = { lighthouseVersion: '13.5.0', audits: {}, timing };

  test('the result has the timing and can be saved as JSON', () => {
    const summary = summarizeLighthouse(lhr, { audits: [] });
    expect(summary.timing.gatherMs).toBe(100000);
    expect(JSON.parse(JSON.stringify(summary))).toEqual(summary);
  });

  test('a result without timing has timing null', () => {
    expect(summarizeLighthouse({ lighthouseVersion: '13.5.0', audits: {} }, { audits: [] }).timing).toBeNull();
  });

  test('the text tells where the time went', () => {
    const text = formatSummaryText(summarizeLighthouse(lhr, { audits: [] }));
    expect(text).toContain('Inside Lighthouse: total 122.9 s, collecting data 100.0 s (loading the page 52.1 s), audits 9.0 s');
    expect(text).toContain('Slowest steps: lh:driver:navigate 52.0 s');
  });

  test('the text has no timing line when there is no timing', () => {
    const text = formatSummaryText(summarizeLighthouse({ lighthouseVersion: '13.5.0', audits: {} }, { audits: [] }));
    expect(text).not.toContain('Inside Lighthouse');
  });
});