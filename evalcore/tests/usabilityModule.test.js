const { createUsabilityModule, runsFrom } = require('../src/modules/usabilityModule');
const aiClient = require('../src/services/aiClient');
const { getModules } = require('../src/modules');
const { assertValidResults } = require('../src/modules/moduleContract');

const context = { scanId: 1, startUrl: new URL('https://example.com/'), finalUrl: new URL('https://example.com/') };
const facts = (forms = 0, sliders = 0) => ({
  forms: { count: forms, fields: forms ? 3 : 0, labelled: 3, required: 1, typed: 1, withAutocomplete: 0, withPattern: 0, submitButtons: 1, hasDateField: false },
  sliders: { count: sliders, withPauseControl: 0, withAutoplayHint: 0, withArrows: 0, withDots: 0 },
  navigation: { navElements: 1, links: 3, currentMarked: 1, buttons: 1, buttonsInFirstScreen: 1, genericButtons: 0, h1: 1, h2: 1, images: 0, loadingIndicators: 0, liveRegions: 0 },
  page: { width: 1366, height: 800, textLength: 100, elements: 50 },
});
const image = (label) => ({ label, description: `Picture ${label}.`, mimeType: 'image/jpeg', data: 'AAAA', bytes: 3, quality: 70 });
const goodCapture = (f = facts()) => jest.fn(async () => ({ ok: true, finalUrl: 'https://example.com/', images: [image('a'), image('b'), image('c')], facts: f }));
const reply = (scores) => ({ ok: true, text: '{}', json: { criteria: Object.fromEntries(Object.entries(scores).map(([c, s]) => [c, { score: s, evidence: ['e'], reason: 'r' }])) }, provider: 'gemini', model: 'm' });
const fakeAi = (askWithImages, settings = { provider: 'gemini', model: 'm', apiKey: 'k' }) => ({ settingsFrom: jest.fn(() => settings), askWithImages, MESSAGES: aiClient.MESSAGES });

describe('the module', () => {
  test('follows the module contract and covers A6 to A10', () => {
    const mod = createUsabilityModule({ capture: goodCapture(), ai: fakeAi(jest.fn()) });
    expect(mod).toMatchObject({ name: 'Usability', dimension: 'Usability', criteria: ['A6', 'A7', 'A8', 'A9', 'A10'] });
  });
  test('measures a plain page: three scores, A8 and A9 not applicable, results are valid', async () => {
    const ask = jest.fn(async () => reply({ A6: 4, A7: 3, A10: 5 }));
    const mod = createUsabilityModule({ capture: goodCapture(), ai: fakeAi(ask) });
    const results = await mod.run(context);
    assertValidResults(mod, results);
    expect(results.map((r) => r.measuredValue)).toEqual([4, 3, undefined, undefined, 5]);
    expect(ask).toHaveBeenCalledTimes(1);
    const call = ask.mock.calls[0][0];
    expect(call.images).toHaveLength(3);
    expect(call.images[0]).toEqual({ label: 'a', mimeType: 'image/jpeg', data: 'AAAA' });
    expect(call.prompt).toContain('A10:');
    expect(call.prompt).not.toContain('A8:');
    expect(call.prompt).not.toContain('A9:');
  });
  test('a page with a form and a slider asks about all five', async () => {
    const ask = jest.fn(async () => reply({ A6: 3, A7: 3, A8: 2, A9: 1, A10: 4 }));
    const results = await createUsabilityModule({ capture: goodCapture(facts(1, 1)), ai: fakeAi(ask) }).run(context);
    expect(results.map((r) => r.measuredValue)).toEqual([3, 3, 2, 1, 4]);
    expect(ask.mock.calls[0][0].prompt).toContain('A9:');
  });
  test('without a key nothing is photographed and nothing is sent', async () => {
    const capture = goodCapture();
    const ask = jest.fn();
    const ai = fakeAi(ask, { error: 'no-key' });
    const results = await createUsabilityModule({ capture, ai }).run(context);
    expect(capture).not.toHaveBeenCalled();
    expect(ask).not.toHaveBeenCalled();
    expect(results).toHaveLength(5);
    for (const r of results) {
      expect(r.details.measured).toBe(false);
      expect(r.note).toBe(aiClient.MESSAGES['no-key']);
    }
  });
  test('bad settings give the settings message', async () => {
    const results = await createUsabilityModule({ capture: goodCapture(), ai: fakeAi(jest.fn(), { error: 'bad-config' }) }).run(context);
    expect(results[0].note).toBe(aiClient.MESSAGES['bad-config']);
  });
  test('a failed capture makes all five unmeasured with its message, and the AI is not asked', async () => {
    const ask = jest.fn();
    const capture = jest.fn(async () => ({ ok: false, reason: 'empty', message: 'The page did not show any content, so it could not be judged.' }));
    const results = await createUsabilityModule({ capture, ai: fakeAi(ask) }).run(context);
    expect(ask).not.toHaveBeenCalled();
    expect(results.map((r) => r.note)).toEqual(Array(5).fill('The page did not show any content, so it could not be judged.'));
  });
  test('an AI failure gives its message', async () => {
    const ask = jest.fn(async () => ({ ok: false, reason: 'limit', message: aiClient.MESSAGES.limit }));
    const results = await createUsabilityModule({ capture: goodCapture(), ai: fakeAi(ask) }).run(context);
    expect(results[0].details).toEqual({ source: 'ai-usability', measured: false, reason: aiClient.MESSAGES.limit });
    expect(results[2].details.applicable).toBe(false);
  });
  test('an answer with the wrong shape is unmeasured', async () => {
    const ask = jest.fn(async () => ({ ok: true, text: 'x', json: { nothing: 1 } }));
    const results = await createUsabilityModule({ capture: goodCapture(), ai: fakeAi(ask) }).run(context);
    expect(results[0].details.measured).toBe(false);
  });
  test('several runs are asked one after the other and the middle is used', async () => {
    const scores = [1, 5, 3];
    let active = 0;
    let maxActive = 0;
    const ask = jest.fn(async () => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active -= 1;
      const s = scores.shift();
      return reply({ A6: s, A7: 3, A10: 3 });
    });
    const results = await createUsabilityModule({ capture: goodCapture(), ai: fakeAi(ask), runs: 3 }).run(context);
    expect(ask).toHaveBeenCalledTimes(3);
    expect(maxActive).toBe(1);
    expect(results[0].measuredValue).toBe(3);
    expect(results[0].details.measurement.validRuns).toBe(3);
  });
  test('one failed run among several is skipped', async () => {
    const answers = [reply({ A6: 2, A7: 2, A10: 2 }), { ok: false, reason: 'timeout', message: 'x' }, reply({ A6: 4, A7: 2, A10: 2 })];
    const ask = jest.fn(async () => answers.shift());
    const results = await createUsabilityModule({ capture: goodCapture(), ai: fakeAi(ask), runs: 3 }).run(context);
    expect(results[0].details.measurement).toMatchObject({ requestedRuns: 3, validRuns: 2 });
    expect(results[0].measuredValue).toBe(2);
  });
  test('a refused key stops the extra runs', async () => {
    const ask = jest.fn(async () => ({ ok: false, reason: 'key-refused', message: aiClient.MESSAGES['key-refused'] }));
    await createUsabilityModule({ capture: goodCapture(), ai: fakeAi(ask), runs: 3 }).run(context);
    expect(ask).toHaveBeenCalledTimes(1);
  });
  test('a module that is too slow is stopped with a message', async () => {
    const capture = jest.fn(() => new Promise(() => {}));
    const results = await createUsabilityModule({ capture, ai: fakeAi(jest.fn()), totalTimeoutMs: 30 }).run(context);
    expect(results[0].note).toMatch(/took too long/);
  });
  test('an unexpected error goes to the orchestrator', async () => {
    const capture = jest.fn(async () => { throw new Error('boom'); });
    await expect(createUsabilityModule({ capture, ai: fakeAi(jest.fn()) }).run(context)).rejects.toThrow('boom');
  });
  test('the key is never in the results', async () => {
    const ai = fakeAi(jest.fn(async () => reply({ A6: 3, A7: 3, A10: 3 })), { provider: 'gemini', model: 'm', apiKey: 'SECRET-KEY-123' });
    const results = await createUsabilityModule({ capture: goodCapture(), ai }).run(context);
    expect(JSON.stringify(results)).not.toContain('SECRET-KEY-123');
  });
});

describe('runsFrom', () => {
  test.each([[undefined, {}, 1], [3, {}, 3], ['2', {}, 2], [0, {}, 1], ['x', {}, 1], [99, {}, 5], [undefined, { AI_RUNS: '4' }, 4], [-2, {}, 1]])('%j %j gives %j', (value, env, expected) => {
    expect(runsFrom(value, env)).toBe(expected);
  });
});

test('getModules uses the real Usability module by default and can replace it', () => {
  expect(getModules()[1].criteria).toEqual(['A6', 'A7', 'A8', 'A9', 'A10']);
  const fake = createUsabilityModule({ capture: goodCapture(), ai: fakeAi(jest.fn()) });
  expect(getModules({ usability: fake })[1]).toBe(fake);
});
