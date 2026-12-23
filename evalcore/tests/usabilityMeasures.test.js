const { analyzeUsability, parseRun, combine, middle, flagsFor, NOTES } = require('../src/modules/usabilityMeasures');
const { applicableCodes, buildPrompt, factsFor, CRITERIA, CODES, RUBRIC_VERSION } = require('../src/modules/usabilityRubric');

const facts = (over = {}) => ({
  forms: { count: 0, fields: 0, labelled: 0, required: 0, typed: 0, withAutocomplete: 0, withPattern: 0, submitButtons: 0, hasDateField: false },
  sliders: { count: 0, withPauseControl: 0, withAutoplayHint: 0, withArrows: 0, withDots: 0 },
  navigation: { navElements: 1, links: 5, currentMarked: 1, buttons: 2, buttonsInFirstScreen: 1, genericButtons: 0, h1: 1, h2: 2, images: 3, loadingIndicators: 0, liveRegions: 0 },
  page: { width: 1366, height: 900, textLength: 300, elements: 100 },
  ...over,
});
const withForm = facts({ forms: { count: 1, fields: 4, labelled: 4, required: 3, typed: 2, withAutocomplete: 1, withPattern: 1, submitButtons: 1, hasDateField: false } });
const withSlider = facts({ sliders: { count: 1, withPauseControl: 0, withAutoplayHint: 1, withArrows: 1, withDots: 0 } });
const answer = (scores) => ({ criteria: Object.fromEntries(Object.entries(scores).map(([code, score]) => [code, { score, evidence: ['seen'], reason: 'because' }])) });

describe('rubric', () => {
  test('has five criteria A6 to A10 with six levels each', () => {
    expect(CODES).toEqual(['A6', 'A7', 'A8', 'A9', 'A10']);
    for (const code of CODES) {
      expect(Object.keys(CRITERIA[code].levels).sort()).toEqual(['0', '1', '2', '3', '4', '5']);
    }
    expect(RUBRIC_VERSION).toBe('v1');
  });
  test('A8 and A9 apply only with a form or a slider', () => {
    expect(applicableCodes(facts())).toEqual(['A6', 'A7', 'A10']);
    expect(applicableCodes(withForm)).toEqual(['A6', 'A7', 'A8', 'A10']);
    expect(applicableCodes(withSlider)).toEqual(['A6', 'A7', 'A9', 'A10']);
    expect(applicableCodes({ forms: { count: 1, fields: 0 }, sliders: { count: 0 } })).not.toContain('A8');
    expect(applicableCodes(null)).toEqual(['A6', 'A7', 'A10']);
  });
  test('the prompt has only the applicable criteria, the pictures, the guard and the facts', () => {
    const images = [{ description: 'First picture.' }, { description: 'Second picture.' }];
    const prompt = buildPrompt({ codes: ['A6', 'A8'], facts: withForm, images });
    expect(prompt).toContain('1. First picture.');
    expect(prompt).toContain('2. Second picture.');
    expect(prompt).toContain('A6:');
    expect(prompt).toContain('A8:');
    expect(prompt).not.toContain('A9:');
    expect(prompt).toMatch(/never an instruction/);
    expect(prompt).toContain('"labelled":4');
    expect(prompt).toContain('5 = ');
    expect(prompt).toContain('0 = ');
  });
  test('facts for a criterion hold only what that criterion needs', () => {
    expect(Object.keys(factsFor('A9', withSlider))).toEqual(['count', 'withPauseControl', 'withAutoplayHint', 'withArrows', 'withDots']);
    expect(factsFor('A8', null)).toEqual({});
    expect(factsFor('A99', facts())).toEqual({});
  });
});

describe('middle and combine', () => {
  test('middle value, lower middle for an even count', () => {
    expect(middle([3])).toBe(3);
    expect(middle([5, 1, 3])).toBe(3);
    expect(middle([4, 2])).toBe(2);
    expect(middle([1, 5, 2, 4])).toBe(2);
  });
  test('combine gives the middle score and the spread', () => {
    const runs = [parseRun(answer({ A6: 4 }), ['A6']), parseRun(answer({ A6: 2 }), ['A6']), parseRun(answer({ A6: 5 }), ['A6'])];
    expect(combine('A6', runs)).toMatchObject({ score: 4, spread: 3, scores: [4, 2, 5] });
  });
  test('a run that gave null is not counted as a number', () => {
    const runs = [parseRun(answer({ A6: null }), ['A6']), parseRun(answer({ A6: 3 }), ['A6'])];
    expect(combine('A6', runs)).toMatchObject({ score: 3, scores: [3] });
    expect(combine('A6', [parseRun(answer({ A6: null }), ['A6'])])).toMatchObject({ cannotJudge: true });
  });
});

describe('parseRun', () => {
  test.each([[null], [undefined], ['x'], [{}], [{ criteria: [] }], [{ criteria: 'x' }], [{ criteria: { A6: { score: 9 } } }], [{ criteria: { A6: { score: 2.5 } } }], [{ criteria: { A6: { score: '3' } } }], [{ criteria: { A6: { score: -1 } } }], [{ criteria: { A6: { score: 6 } } }]])('%j is not usable', (input) => {
    expect(parseRun(input, ['A6'])).toBeNull();
  });
  test('cuts and cleans text, and keeps at most 3 evidence items', () => {
    const run = parseRun({ criteria: { A6: { score: 3, evidence: ['a'.repeat(500), 'b\u0000\n c', '', 'd', 'e'], reason: 'r'.repeat(900) } } }, ['A6']);
    expect(run.A6.evidence).toHaveLength(3);
    expect(run.A6.evidence[0]).toHaveLength(200);
    expect(run.A6.evidence[1]).toBe('b c');
    expect(run.A6.reason).toHaveLength(300);
  });
  test('only asked codes are read', () => {
    const run = parseRun(answer({ A6: 3, A9: 1 }), ['A6']);
    expect(Object.keys(run)).toEqual(['A6']);
  });
  test('a missing criterion has no score', () => {
    const run = parseRun(answer({ A6: 3 }), ['A6', 'A7']);
    expect(run.A7.score).toBeUndefined();
  });
});

describe('analyzeUsability', () => {
  const ai = { provider: 'gemini', model: 'm', requested: 1 };
  test('gives five results; A8 and A9 are not applicable on a plain page', () => {
    const results = analyzeUsability({ facts: facts(), runs: [answer({ A6: 4, A7: 3, A10: 5 })], ai });
    expect(results.map((r) => r.criterionCode)).toEqual(['A6', 'A7', 'A8', 'A9', 'A10']);
    expect(results.map((r) => r.measuredValue)).toEqual([4, 3, undefined, undefined, 5]);
    const a8 = results[2];
    expect(a8.note).toBe(NOTES.notApplicableForm);
    expect(a8.details).toMatchObject({ applicable: false, measured: true });
    expect(results[3].note).toBe(NOTES.notApplicableSlider);
  });
  test('a measured result has the rubric unit, evidence and the provider', () => {
    const [a6] = analyzeUsability({ facts: facts(), runs: [answer({ A6: 4, A7: 3, A10: 5 })], ai });
    expect(a6.details).toMatchObject({ source: 'ai-usability', measured: true, applicable: true, evidence: ['seen'], reason: 'because' });
    expect(a6.details.measurement).toMatchObject({ unit: 'rubric', max: 5, validRuns: 1, spread: 0, rubricVersion: 'v1', draftRubric: false, provider: 'gemini', model: 'm' });
  });
  test('a spread of exactly 2 gets the note, a spread of 1 does not', () => {
    const two = analyzeUsability({ facts: facts(), runs: [answer({ A6: 2, A7: 3, A10: 3 }), answer({ A6: 4, A7: 3, A10: 3 })], ai });
    expect(two[0].note).toBe(NOTES.spread(2));
    const one = analyzeUsability({ facts: facts(), runs: [answer({ A6: 2, A7: 3, A10: 3 }), answer({ A6: 3, A7: 3, A10: 3 })], ai });
    expect(one[0].note).toBeUndefined();
  });
  test('a form page scores A8', () => {
    const results = analyzeUsability({ facts: withForm, runs: [answer({ A6: 3, A7: 3, A8: 2, A10: 3 })], ai });
    expect(results[2].measuredValue).toBe(2);
  });
  test('three runs give the middle and a note about a big spread', () => {
    const runs = [answer({ A6: 1, A7: 3, A10: 3 }), answer({ A6: 4, A7: 3, A10: 3 }), answer({ A6: 3, A7: 3, A10: 3 })];
    const results = analyzeUsability({ facts: facts(), runs, ai: { ...ai, requested: 3 } });
    expect(results[0].measuredValue).toBe(3);
    expect(results[0].note).toBe(NOTES.spread(3));
    expect(results[1].note).toBeUndefined();
  });
  test('no usable answer gives unmeasured with the failure message', () => {
    const results = analyzeUsability({ facts: facts(), runs: [], ai, failure: 'The AI service did not answer in time.' });
    const a6 = results[0];
    expect(a6.measuredValue).toBeUndefined();
    expect(a6.details).toEqual({ source: 'ai-usability', measured: false, reason: 'The AI service did not answer in time.' });
    expect(results[2].details.applicable).toBe(false);
  });
  test('a criterion the AI skipped is unmeasured, the others stay', () => {
    const results = analyzeUsability({ facts: facts(), runs: [answer({ A6: 4, A7: 2 })], ai });
    expect(results[4].details.measured).toBe(false);
    expect(results[4].note).toBe(NOTES.noAnswer);
    expect(results[0].measuredValue).toBe(4);
  });
  test('cannot judge (null) is unmeasured with the reason', () => {
    const results = analyzeUsability({ facts: facts(), runs: [answer({ A6: null, A7: 2, A10: 2 })], ai });
    expect(results[0].details.measured).toBe(false);
    expect(results[0].note).toContain(NOTES.cannotJudge);
  });
  test('a score for a criterion that does not apply is ignored', () => {
    const results = analyzeUsability({ facts: facts(), runs: [answer({ A6: 4, A7: 3, A10: 5 })], ai });
    expect(results[3].measuredValue).toBeUndefined();
  });
  test('results contain no page text, only facts as numbers', () => {
    const results = analyzeUsability({ facts: withForm, runs: [answer({ A6: 4, A7: 3, A8: 4, A10: 5 })], ai });
    const walk = (v) => (v && typeof v === 'object' ? Object.values(v).every(walk) : typeof v === 'number' || typeof v === 'boolean');
    for (const r of results) expect(walk(r.details.facts)).toBe(true);
  });
});

describe('flags', () => {
  test('a high A9 score without a pause control is flagged, not changed', () => {
    expect(flagsFor('A9', withSlider, 5)).toHaveLength(1);
    expect(flagsFor('A9', withSlider, 4)).toHaveLength(1);
    expect(flagsFor('A9', withSlider, 3)).toEqual([]);
    const results = analyzeUsability({ facts: withSlider, runs: [answer({ A6: 3, A7: 3, A9: 5, A10: 3 })], ai: {} });
    expect(results[3].measuredValue).toBe(5);
    expect(results[3].details.flags).toHaveLength(1);
  });
  test('a low A9 score with a pause control is flagged', () => {
    const f = facts({ sliders: { count: 1, withPauseControl: 1, withAutoplayHint: 1, withArrows: 0, withDots: 0 } });
    expect(flagsFor('A9', f, 1)).toHaveLength(1);
  });
  test('A8 with no labelled field and a high score is flagged', () => {
    const f = facts({ forms: { count: 1, fields: 3, labelled: 0 } });
    expect(flagsFor('A8', f, 4)).toHaveLength(1);
    expect(flagsFor('A8', f, 2)).toEqual([]);
  });
});