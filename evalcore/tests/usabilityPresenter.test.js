const { presentResult, formatValue } = require('../src/services/resultPresenter');

const row = (over = {}) => ({
  code: 'A9', name: 'Sliders', measured_value: 3, note: null,
  details: {
    source: 'ai-usability', measured: true, applicable: true,
    measurement: { unit: 'rubric', max: 5 },
    evidence: ['Arrows are visible', 'No pause button'], reason: 'Arrows exist but no pause.',
    facts: { count: 1, withPauseControl: 0, withArrows: 1, text: 'ignored text' },
    flags: ['The page code shows no pause control, but the score is high.'],
  },
  ...over,
});

test('the value is shown as a rubric level', () => {
  expect(formatValue(row())).toBe('3 of 5 (AI assessment)');
  expect(formatValue(row({ measured_value: 0 }))).toBe('0 of 5 (AI assessment)');
});

test('shows the reason and evidence, the numeric facts, and the flags', () => {
  const out = presentResult(row());
  expect(out.evidence.map((g) => g.title)).toEqual(['What the AI saw and why', 'Facts from the page code', 'Facts and score do not fit together']);
  expect(out.evidence[0].items.map((i) => i.label)).toEqual(['Reason', 'Seen', 'Seen']);
  const facts = out.evidence[1].items.map((i) => i.label);
  expect(facts).toEqual(['count', 'withPauseControl', 'withArrows']);
  expect(out.evidence[2].items[0].detail).toMatch(/no pause control/);
});

test('long text is cut', () => {
  const r = row();
  r.details.reason = 'x'.repeat(2000);
  expect(presentResult(r).evidence[0].items[0].detail.length).toBeLessThanOrEqual(303);
});

test('a not applicable criterion shows its note and no evidence', () => {
  const out = presentResult({ code: 'A8', name: 'Forms', measured_value: null, note: 'The page has no visible form, so this criterion does not apply to it.', details: { source: 'ai-usability', measured: true, applicable: false, facts: { count: 0 } } });
  expect(out.valueText).toBeNull();
  expect(out.evidence).toEqual([]);
  expect(out.note).toMatch(/no visible form/);
});

test('an unmeasured criterion shows its reason', () => {
  const out = presentResult({ code: 'A6', name: 'Status', measured_value: null, note: null, details: { source: 'ai-usability', measured: false, reason: 'No AI key is set.' } });
  expect(out.note).toBe('No AI key is set.');
  expect(out.evidence).toEqual([]);
});

test('bad details do not crash', () => {
  const out = presentResult(row({ details: { source: 'ai-usability', measured: true, applicable: true, evidence: 'x', facts: null, flags: [1] } }));
  expect(out.evidence).toEqual([]);
});
