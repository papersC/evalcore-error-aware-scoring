// Tests for the Accessibility module (no Chrome needed).
const { createAccessibilityModule, buildResults, buildKeyboardResult, buildUnmeasuredResults } = require('../src/modules/accessibilityModule');
const { RULES_BY_CRITERION } = require('../src/modules/accessibilityRules');
const { assertValidModule, assertValidResults } = require('../src/modules/moduleContract');
const { getModules } = require('../src/modules');
const { UserError } = require('../src/services/errors');

const rule = (id, nodeCount, extra = {}) => ({ id, impact: null, help: '', helpUrl: '', tags: [], nodeCount, ...extra });
const withNodes = (id, nodeCount) => rule(id, nodeCount, { nodes: [{ target: ['img'], html: '<img>', summary: 'x' }] });

const axeResult = (overrides = {}) => ({
  axeVersion: '4.13.0',
  violations: [withNodes('image-alt', 2), withNodes('color-contrast', 5), withNodes('label', 1), withNodes('some-other-rule', 9)],
  incomplete: [withNodes('color-contrast', 3)],
  passes: [rule('image-alt', 10), rule('html-has-lang', 1), rule('button-name', 4)],
  inapplicable: ['area-alt', 'video-caption'],
  ...overrides,
});

const keyboardSummary = (overrides = {}) => ({
  measuredValue: 80,
  note: '2 of 10 interactive elements cannot be reached with the Tab key.',
  measurement: { unit: 'percent', applicable: true, interactive: 10, reachable: 8 },
  evidence: { unreachable: [], noFocusIndicator: [], trap: null },
  ...overrides,
});
const fakeKeyboard = async () => keyboardSummary();
// A text scan of a page without Arabic text, as scanLanguage() returns it.
const languageScan = (overrides = {}) => ({
  truncated: false,
  arabic: { blocks: 0, language: { checked: 0, failed: 0 }, direction: { checked: 0, failed: 0 }, languageExamples: [], directionExamples: [] },
  latin: { blocks: 0, language: { checked: 0, failed: 0 }, languageExamples: [] },
  ...overrides,
});
const fakeLanguage = async () => languageScan();
const fakeModule = (extra = {}) => createAccessibilityModule({ withPage: async (url, work) => work({ page: {} }), axe: async () => axeResult(), keyboard: fakeKeyboard, language: fakeLanguage, ...extra });

const context = { scanId: 's1', startUrl: new URL('https://example.com/'), finalUrl: new URL('https://www.example.com/page') };

describe('the rule list', () => {
  test('uses no rule twice', () => {
    const all = Object.values(RULES_BY_CRITERION).flat();
    expect(new Set(all).size).toBe(all.length);
  });

  test('has only rules that exist in axe-core', () => {
    const known = new Set(require('axe-core').getRules().map((r) => r.ruleId));
    for (const id of Object.values(RULES_BY_CRITERION).flat()) expect(known.has(id)).toBe(true);
  });

  test('has no axe-core rules for A3, which is measured by the keyboard test', () => {
    expect(RULES_BY_CRITERION.A3).toBeUndefined();
  });
});

describe('buildResults', () => {
  const results = buildResults(axeResult(), { summary: keyboardSummary() }, { scan: languageScan() });
  const byCode = Object.fromEntries(results.map((r) => [r.criterionCode, r]));

  test('returns A1 to A5 in order', () => {
    expect(results.map((r) => r.criterionCode)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
  });

  test('counts failed, needs-review and passed elements for each criterion', () => {
    expect(byCode.A1.details.counts).toEqual({ failed: 2, needsReview: 0, passed: 10 });
    expect(byCode.A2.details.counts).toEqual({ failed: 5, needsReview: 3, passed: 0 });
    expect(byCode.A4.details.counts).toEqual({ failed: 0, needsReview: 0, passed: 1 });
    expect(byCode.A5.details.counts).toEqual({ failed: 1, needsReview: 0, passed: 4 });
  });

  test('keeps the evidence of failed rules and only counts for passed rules', () => {
    expect(byCode.A1.details.violations[0].nodes).toHaveLength(1);
    expect(byCode.A1.details.passes[0].nodes).toBeUndefined();
  });

  test('ignores rules that belong to no criterion', () => {
    const text = JSON.stringify(results);
    expect(text).not.toContain('some-other-rule');
    expect(text).not.toContain('video-caption');
  });

  test('keeps the inapplicable rules of the criterion', () => {
    expect(byCode.A1.details.inapplicable).toEqual(['area-alt']);
  });

  test('A4 is measured from the axe-core counts and the text scan', () => {
    // axe-core: html-has-lang passed once, nothing failed. The text scan has no Arabic text.
    expect(byCode.A4.measuredValue).toBe(100);
    expect(byCode.A4.note).toBeUndefined();
    expect(byCode.A4.details.languageScan).toEqual({ measured: true });
    expect(byCode.A4.details.measurement.text.scanned).toBe(true);
    expect(byCode.A4.details.evidence).toMatchObject({ arabicNotRightToLeft: [] });
  });

  test('only A4 has a language scan in its details', () => {
    expect(byCode.A1.details.languageScan).toBeUndefined();
    expect(byCode.A5.details.languageScan).toBeUndefined();
  });

  test('A3 holds the keyboard measurement, the note and the evidence', () => {
    expect(byCode.A3.measuredValue).toBe(80);
    expect(byCode.A3.note).toBe('2 of 10 interactive elements cannot be reached with the Tab key.');
    expect(byCode.A3.details).toMatchObject({ source: 'keyboard-test', measured: true });
    expect(byCode.A3.details.measurement.reachable).toBe(8);
    expect(byCode.A3.details.evidence).toEqual({ unreachable: [], noFocusIndicator: [], trap: null });
  });

  test('writes the source and the axe-core version', () => {
    expect(byCode.A2.details).toMatchObject({ source: 'axe-core', axeVersion: '4.13.0' });
  });

  test('a page with nothing to test gives zero counts, not an error', () => {
    const empty = buildResults({ axeVersion: '4.13.0', violations: [], incomplete: [], passes: [], inapplicable: [] }, { summary: keyboardSummary() });
    expect(empty).toHaveLength(5);
    expect(empty[0].details.counts).toEqual({ failed: 0, needsReview: 0, passed: 0 });
  });

  test('the results follow the module contract and can be saved as JSON', () => {
    const mod = fakeModule();
    expect(() => assertValidResults(mod, results)).not.toThrow();
    expect(JSON.parse(JSON.stringify(results))).toEqual(results);
  });
});

describe('createAccessibilityModule', () => {
  test('is a valid module for A1 to A5', () => {
    const mod = fakeModule();
    expect(() => assertValidModule(mod)).not.toThrow();
    expect(mod).toMatchObject({ name: 'Accessibility', dimension: 'Accessibility', criteria: ['A1', 'A2', 'A3', 'A4', 'A5'] });
  });

  test('opens the final address of the scan and runs axe-core on the loaded page', async () => {
    const calls = [];
    const fakePage = { name: 'page' };
    const mod = createAccessibilityModule({
      withPage: async (url, work) => {
        calls.push(url);
        return work({ page: fakePage });
      },
      axe: async (page) => {
        calls.push(page);
        return axeResult();
      },
      language: async (page) => {
        calls.push(page);
        return languageScan();
      },
      keyboard: async (page) => {
        calls.push(page);
        return keyboardSummary();
      },
    });
    const results = await mod.run(context);
    // axe-core runs first, then the language scan, and the keyboard test runs last, all on the same page.
    expect(calls).toEqual(['https://www.example.com/page', fakePage, fakePage, fakePage]);
    expect(results.map((r) => r.criterionCode)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
    expect(results.find((r) => r.criterionCode === 'A3').measuredValue).toBe(80);
  });

  test('if only the keyboard test fails, the other criteria keep their results', async () => {
    const mod = fakeModule({
      keyboard: async () => {
        throw new UserError('The keyboard test could not run on this page.');
      },
    });
    const results = await mod.run(context);
    const r = Object.fromEntries(results.map((x) => [x.criterionCode, x]));
    expect(r.A3.measuredValue).toBeUndefined();
    expect(r.A3.note).toBe('The keyboard test could not run on this page.');
    expect(r.A3.details).toEqual({ source: 'keyboard-test', measured: false, reason: 'The keyboard test could not run on this page.' });
    expect(r.A1.details.measured).toBe(true);
    expect(r.A5.details.measured).toBe(true);
    expect(() => assertValidResults(mod, results)).not.toThrow();
  });

  test('if only the language scan fails, A4 is measured from axe-core alone and the other criteria are not changed', async () => {
    const mod = fakeModule({
      language: async () => {
        throw new UserError('The language check could not run on this page.');
      },
    });
    const results = await mod.run(context);
    const r = Object.fromEntries(results.map((x) => [x.criterionCode, x]));
    expect(r.A4.measuredValue).toBe(100);
    expect(r.A4.details.languageScan).toEqual({ measured: false, reason: 'The language check could not run on this page.' });
    expect(r.A4.details.measurement.text.scanned).toBe(false);
    expect(r.A4.note).toContain('could not run');
    expect(r.A3.measuredValue).toBe(80);
    expect(() => assertValidResults(mod, results)).not.toThrow();
  });

  test('a real problem of the language scan is not hidden', async () => {
    const mod = fakeModule({
      language: async () => {
        throw new Error('broken scan');
      },
    });
    await expect(mod.run(context)).rejects.toThrow('broken scan');
  });

  test('the language scan still runs if the keyboard test fails', async () => {
    const mod = fakeModule({
      keyboard: async () => {
        throw new UserError('The keyboard test could not run on this page.');
      },
    });
    const results = await mod.run(context);
    expect(results.find((x) => x.criterionCode === 'A4').details.languageScan).toEqual({ measured: true });
  });

  test('a real problem of the keyboard test is not hidden', async () => {
    const mod = fakeModule({
      keyboard: async () => {
        throw new Error('broken');
      },
    });
    await expect(mod.run(context)).rejects.toThrow('broken');
  });

  test('if axe-core cannot run, the keyboard test is not started and every criterion is unmeasured', async () => {
    let started = false;
    const mod = fakeModule({
      axe: async () => {
        throw new UserError('The accessibility test took too long and was stopped.');
      },
      keyboard: async () => {
        started = true;
        return keyboardSummary();
      },
    });
    const results = await mod.run(context);
    expect(started).toBe(false);
    expect(results).toHaveLength(5);
    expect(results.every((x) => x.details.measured === false)).toBe(true);
  });

  test('a page that cannot be tested gives "could not be measured" for every criterion', async () => {
    const mod = createAccessibilityModule({
      withPage: async () => {
        throw new UserError('We could not load this page.');
      },
      axe: async () => axeResult(),
      language: fakeLanguage,
      keyboard: fakeKeyboard,
    });
    const results = await mod.run(context);
    expect(results.map((r) => r.criterionCode)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
    for (const result of results) {
      expect(result.note).toBe('We could not load this page.');
      expect(result.measuredValue).toBeUndefined();
      expect(result.details).toMatchObject({ measured: false, reason: 'We could not load this page.' });
    }
    expect(() => assertValidResults(mod, results)).not.toThrow();
  });

  test('a real problem of the program is not hidden: the error goes on to the orchestrator', async () => {
    const mod = createAccessibilityModule({
      withPage: async () => {
        throw new Error('Could not find Chrome');
      },
      axe: async () => axeResult(),
      language: fakeLanguage,
      keyboard: fakeKeyboard,
    });
    await expect(mod.run(context)).rejects.toThrow('Could not find Chrome');
  });
});

describe('buildUnmeasuredResults', () => {
  test('writes the reason in the note and in the details', () => {
    const [first] = buildUnmeasuredResults('The server is busy.');
    expect(first).toEqual({
      criterionCode: 'A1',
      note: 'The server is busy.',
      details: { source: 'axe-core', measured: false, reason: 'The server is busy.' },
    });
  });

  test('A3 is included and names the keyboard test as its source', () => {
    const results = buildUnmeasuredResults('The server is busy.');
    expect(results.map((r) => r.criterionCode)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
    expect(results[2].details).toEqual({ source: 'keyboard-test', measured: false, reason: 'The server is busy.' });
  });

  test('buildKeyboardResult says "not run" if it gets nothing', () => {
    expect(buildKeyboardResult(undefined).note).toBe('The keyboard test was not run.');
    expect(buildKeyboardResult({ summary: { measurement: {}, evidence: {} } }).measuredValue).toBeUndefined();
  });

  test('a measured result says measured: true', () => {
    expect(buildResults(axeResult())[0].details.measured).toBe(true);
  });
});

describe('the module list', () => {
  test('has the real Accessibility, Usability, Performance and Security modules', () => {
    const modules = getModules();
    expect(modules.map((m) => m.name)).toEqual(['Accessibility', 'Usability', 'Performance', 'Security']);
    expect(modules[0].placeholder).toBeUndefined();
    expect(modules[1].placeholder).toBeUndefined();
    expect(modules[2].placeholder).toBeUndefined();
    expect(modules[3].placeholder).toBeUndefined();
  });

  test('can use another Accessibility module (for tests)', () => {
    const fake = fakeModule();
    expect(getModules({ accessibility: fake })[0]).toBe(fake);
  });
});
