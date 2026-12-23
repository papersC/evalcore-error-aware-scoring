const { assertValidModule, assertValidResults } = require('../src/modules/moduleContract');
const { getModules } = require('../src/modules');

const goodModule = () => ({
  name: 'Test',
  dimension: 'Accessibility',
  criteria: ['A1', 'A2'],
  run: async () => [],
});

describe('assertValidModule', () => {
  test('accepts a correct module', () => {
    expect(() => assertValidModule(goodModule())).not.toThrow();
  });

  test.each([
    ['nothing', undefined],
    ['no name', { ...goodModule(), name: '' }],
    ['an unknown dimension', { ...goodModule(), dimension: 'Beauty' }],
    ['no criteria', { ...goodModule(), criteria: [] }],
    ['a wrong criterion code', { ...goodModule(), criteria: ['A21'] }],
    ['a lower case code', { ...goodModule(), criteria: ['a1'] }],
    ['the same criterion twice', { ...goodModule(), criteria: ['A1', 'A1'] }],
    ['no run function', { ...goodModule(), run: 'not a function' }],
  ])('refuses a module with %s', (label, mod) => {
    expect(() => assertValidModule(mod)).toThrow();
  });
});

describe('assertValidResults', () => {
  const mod = goodModule();

  test('accepts an empty list and a partial list', () => {
    expect(() => assertValidResults(mod, [])).not.toThrow();
    expect(() => assertValidResults(mod, [{ criterionCode: 'A1', measuredValue: 92.5 }])).not.toThrow();
  });

  test.each([
    ['text instead of a list', 'hello'],
    ['a result that is not an object', ['A1']],
    ['a criterion of another module', [{ criterionCode: 'A6' }]],
    ['the same criterion twice', [{ criterionCode: 'A1' }, { criterionCode: 'A1' }]],
    ['a measured value that is not a number', [{ criterionCode: 'A1', measuredValue: 'high' }]],
    ['a measured value that is infinite', [{ criterionCode: 'A1', measuredValue: Infinity }]],
    ['a score of 9', [{ criterionCode: 'A1', score: 9 }]],
    ['a score with decimals', [{ criterionCode: 'A1', score: 2.5 }]],
    ['a note that is not text', [{ criterionCode: 'A1', note: 5 }]],
  ])('refuses %s', (label, results) => {
    expect(() => assertValidResults(mod, results)).toThrow();
  });
});

describe('the module list', () => {
  test('has four valid modules that cover all 20 criteria exactly once', async () => {
    const modules = getModules();
    expect(modules.map((m) => m.dimension)).toEqual(['Accessibility', 'Usability', 'Performance', 'Security']);

    const codes = modules.flatMap((m) => m.criteria);
    expect(codes).toHaveLength(20);
    expect(new Set(codes).size).toBe(20);

    for (const m of modules) {
      assertValidModule(m);
      // Only placeholders are run here. The real Accessibility module needs a browser
      // and has its own tests.
      if (m.placeholder) {
        const results = await m.run({});
        expect(() => assertValidResults(m, results)).not.toThrow();
      }
    }
  });
});