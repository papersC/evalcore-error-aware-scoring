// Tests for the keyboard measurement of criterion A3 (no Chrome needed).
const { summarizeKeyboard, pickEvidenceIds, consideredCandidates, cleanLabel, EVIDENCE_LIMIT } = require('../src/modules/keyboardMeasure');

// Builds a raw result: n tabbable elements, the ids that were reached, and the focus states.
function raw({ n = 10, reached, focus = {}, extra = {} } = {}) {
  const candidates = Array.from({ length: n }, (_, i) => ({ id: i, kind: 'tabbable', docIndex: i }));
  const reachedIds = reached || candidates.map((c) => c.id);
  const states = {};
  for (const id of reachedIds) states[id] = focus[id] || 'visible';
  return { candidates, reached: reachedIds, focus: states, trap: null, loop: false, truncated: false, frames: 0, presses: reachedIds.length + 1, ...extra };
}
const label = (tag, text) => ({ tag, text, selector: tag, html: `<${tag}>` });

describe('the measured value', () => {
  test('all elements reachable with a visible focus gives 100 and no note', () => {
    const r = summarizeKeyboard(raw());
    expect(r.measuredValue).toBe(100);
    expect(r.note).toBeUndefined();
    expect(r.measurement).toMatchObject({ interactive: 10, reachable: 10, tested: 10, focusVisible: 10, missingIndicator: 0 });
  });

  test('multiplies the reachable share by the focus-visible share (9/10 x 8/9 = 80)', () => {
    const r = summarizeKeyboard(raw({ reached: [0, 1, 2, 3, 4, 5, 6, 7, 8], focus: { 0: 'missing' } }));
    expect(r.measuredValue).toBe(80);
    expect(r.note).toBe('1 of 10 interactive elements cannot be reached with the Tab key. 1 of 9 reached elements shows no visible focus indicator.');
  });

  test('no focus indicator anywhere gives 0', () => {
    const focus = Object.fromEntries(Array.from({ length: 4 }, (_, i) => [i, 'missing']));
    const r = summarizeKeyboard(raw({ n: 4, focus }));
    expect(r.measuredValue).toBe(0);
    expect(r.note).toBe('4 of 4 reached elements show no visible focus indicator.');
  });

  test('nothing reachable gives 0', () => {
    const r = summarizeKeyboard(raw({ n: 3, reached: [] }));
    expect(r.measuredValue).toBe(0);
    expect(r.note).toBe('3 of 3 interactive elements cannot be reached with the Tab key.');
  });

  test('is cut to two decimals, never rounded up', () => {
    // 2 of 3 reachable, all visible: 66.666... -> 66.66
    expect(summarizeKeyboard(raw({ n: 3, reached: [0, 1] })).measuredValue).toBe(66.66);
  });

  test('"inconclusive" counts as visible, so a page is not punished for a moving element', () => {
    const r = summarizeKeyboard(raw({ n: 2, focus: { 0: 'inconclusive' } }));
    expect(r.measuredValue).toBe(100);
    expect(r.measurement.inconclusive).toBe(1);
  });

  test('if the focus indicator was checked for no element, only the reach counts, and the note says so', () => {
    const r = summarizeKeyboard(raw({ n: 4, focus: {}, extra: { focus: {} } }));
    expect(r.measuredValue).toBe(100);
    expect(r.note).toBe('The focus indicator was checked for 0 of 4 reached elements.');
  });
});

describe('pages without interactive elements', () => {
  test('give no value and a note', () => {
    const r = summarizeKeyboard(raw({ n: 0 }));
    expect(r.measuredValue).toBeUndefined();
    expect(r.note).toBe('The page has no interactive elements to test with the keyboard.');
    expect(r.measurement.applicable).toBe(false);
  });
});

describe('keyboard traps, loops, limits and frames', () => {
  test('a trap is named first in the note and kept as evidence', () => {
    const r = summarizeKeyboard(raw({ n: 3, reached: [0, 1], extra: { trap: { id: 1 } } }), { 1: label('input', 'Search') });
    expect(r.note.startsWith('Keyboard trap: the Tab key cannot move the focus away from <input> "Search".')).toBe(true);
    expect(r.evidence.trap).toMatchObject({ tag: 'input', text: 'Search' });
    expect(r.measurement.trap).toBe(true);
  });

  test('a loop is reported only if some elements were not reached', () => {
    const loopText = 'The keyboard focus moves around a small group of elements and never leaves it';
    expect(summarizeKeyboard(raw({ n: 3, reached: [0, 1], extra: { loop: true } })).note).toContain(loopText);
    expect(summarizeKeyboard(raw({ n: 3, extra: { loop: true } })).note).toBeUndefined();
  });

  test('a stopped test only counts the part of the page that was reached', () => {
    // 10 elements, the test reached 0..3 and stopped: elements 4..9 are not counted as unreachable.
    const r = summarizeKeyboard(raw({ n: 10, reached: [0, 1, 2, 3], extra: { truncated: true } }));
    expect(r.measurement).toMatchObject({ interactive: 4, reachable: 4, truncated: true });
    expect(r.measuredValue).toBe(100);
    expect(r.note).toBe('The test stopped early, so only the first part of the page was tested.');
  });

  test('a skipped element inside the tested part is still counted as unreachable', () => {
    const r = summarizeKeyboard(raw({ n: 10, reached: [0, 1, 3], extra: { truncated: true } }));
    expect(r.measurement).toMatchObject({ interactive: 4, reachable: 3 });
  });

  test('a stop after the focus jumped to a dialog measures only the elements that were reached', () => {
    // Like a news site: 143 elements, the focus visits the skip link (0) and a cookie notice at the end of the page
    // (133..142), and then the time runs out. The 132 elements in between must not be called unreachable.
    const reached = [0, ...Array.from({ length: 10 }, (_, i) => 133 + i)];
    const focus = { 0: 'missing' };
    const r = summarizeKeyboard(raw({ n: 143, reached, focus, extra: { truncated: true } }));
    expect(r.measurement).toMatchObject({ interactive: 11, reachable: 11, totalInteractive: 143, scattered: true, truncated: true });
    expect(r.measuredValue).toBe(90.9); // 10 of 11 tested elements show a focus indicator
    expect(r.note).toContain('Only 11 of 143 interactive elements were tested');
    expect(r.note).toContain('Whether the other elements can be reached was not judged.');
    expect(r.note).not.toContain('cannot be reached with the Tab key');
    expect(r.evidence.unreachable).toEqual([]);
  });

  test('a normal stopped test (reached from the top, no jump) is not called scattered', () => {
    const r = summarizeKeyboard(raw({ n: 200, reached: Array.from({ length: 150 }, (_, i) => i), extra: { truncated: true } }));
    expect(r.measurement).toMatchObject({ interactive: 150, scattered: false });
    expect(r.note).toBe('The test stopped early, so only the first part of the page was tested.');
  });

  test('frames are mentioned in the note', () => {
    expect(summarizeKeyboard(raw({ extra: { frames: 2 } })).note).toBe('Content inside frames was not tested.');
  });

  test('uses singular words for one element', () => {
    const r = summarizeKeyboard(raw({ n: 2, reached: [0], focus: {} }));
    expect(r.note).toContain('1 of 2 interactive elements cannot be reached');
    const one = summarizeKeyboard(raw({ n: 1, reached: [], focus: {} }));
    expect(one.note).toBe('1 of 1 interactive element cannot be reached with the Tab key.');
  });
});

describe('evidence', () => {
  test('lists unreachable elements and elements without a focus indicator, with a safe description', () => {
    const r = summarizeKeyboard(raw({ n: 3, reached: [0, 1], focus: { 1: 'missing' } }), {
      1: label('a', 'Home'),
      2: { tag: 'DIV', text: 'x'.repeat(500), selector: 'div', html: `<div>${'y'.repeat(500)}</div>\u0007` },
    });
    expect(r.evidence.noFocusIndicator).toEqual([{ tag: 'a', text: 'Home', selector: 'a', html: '<a>' }]);
    expect(r.evidence.unreachable[0].kind).toBe('tabbable');
    expect(r.evidence.unreachable[0].tag).toBe('div');
    expect(r.evidence.unreachable[0].text.length).toBeLessThanOrEqual(83);
    expect(r.evidence.unreachable[0].html.length).toBeLessThanOrEqual(203);
    expect(r.evidence.unreachable[0].html).not.toContain('\u0007');
  });

  test('keeps at most ten examples of each kind, but the counts are complete', () => {
    const r = summarizeKeyboard(raw({ n: 30, reached: [] }));
    expect(r.evidence.unreachable).toHaveLength(EVIDENCE_LIMIT);
    expect(r.measurement.interactive).toBe(30);
  });

  test('pickEvidenceIds asks only for the elements that are shown', () => {
    const ids = pickEvidenceIds(raw({ n: 30, reached: [0, 1], focus: { 1: 'missing' }, extra: { trap: { id: 1 } } }));
    expect(ids).toHaveLength(EVIDENCE_LIMIT + 1 + 1);
    expect(ids).toContain(1);
  });

  test('the result can be saved as JSON', () => {
    const r = summarizeKeyboard(raw({ n: 3, reached: [0] }), { 1: label('a', 'x') });
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

describe('helpers', () => {
  test('cleanLabel accepts garbage', () => {
    expect(cleanLabel(null)).toEqual({ tag: '', text: '', selector: '', html: '' });
    expect(cleanLabel({ tag: 5 })).toEqual({ tag: '', text: '', selector: '', html: '' });
  });

  test('consideredCandidates keeps mouse-only suspects without position when the test stopped', () => {
    const base = raw({ n: 4, reached: [0], extra: { truncated: true } });
    base.candidates.push({ id: 99, kind: 'mouse-only', docIndex: null });
    expect(consideredCandidates(base).map((c) => c.id)).toEqual([0, 99]);
  });
});