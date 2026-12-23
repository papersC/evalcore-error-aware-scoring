// Tests for the run-to-run variance numbers (no browser, no network).
const { valuesOfRun, summarize, buildReport, formatReport, median, CRITERIA } = require('../src/services/variance');
const { parseArgs, DEFAULT_RUNS, MAX_RUNS } = require('../src/browser/checkVariance');

const result = (code, value, details = {}) => ({ criterionCode: code, ...(value === undefined ? {} : { measuredValue: value }), details: { measured: value !== undefined, ...details } });
const run = (a11, a12, a13, a14, a15) => [
  result('A11', a11),
  result('A12', a12),
  result('A13', a13, { measurement: { source: 'lab', valueMs: a13 } }),
  result('A14', a14),
  result('A15', a15),
];

describe('valuesOfRun', () => {
  test('takes the measured value of each criterion', () => {
    expect(valuesOfRun(run(2.5, 0.04, 300, 5, 1.2))).toEqual({ A11: 2.5, A12: 0.04, A13: 300, A14: 5, A15: 1.2 });
  });

  test('A13 is the LAB value, also when the measured value is the value of real visitors', () => {
    const results = [result('A13', 109, { measurement: { source: 'field', valueMs: 109 }, lab: { measured: true, valueMs: 344 } })];
    expect(valuesOfRun(results).A13).toBe(344);
  });

  test('A13 without a lab value is null (real visitors only, or not measured)', () => {
    expect(valuesOfRun([result('A13', 109, { measurement: { source: 'field', valueMs: 109 } })]).A13).toBeNull();
    expect(valuesOfRun([result('A13', 109, { measurement: { source: 'field' }, lab: { measured: false, reason: 'x' } })]).A13).toBeNull();
    expect(valuesOfRun([result('A13', undefined)]).A13).toBeNull();
  });

  test('a lab value that is marked as not measured is not used, also if a number is there', () => {
    expect(valuesOfRun([result('A13', 109, { measurement: { source: 'field' }, lab: { measured: false, valueMs: 300 } })]).A13).toBeNull();
  });

  test('a criterion that was not measured is null, also if a number is there', () => {
    expect(valuesOfRun([{ criterionCode: 'A11', measuredValue: 5, details: { measured: false } }]).A11).toBeNull();
    expect(valuesOfRun([result('A11', undefined)]).A11).toBeNull();
  });

  test('numbers that are not numbers, unknown criteria and garbage are ignored', () => {
    expect(valuesOfRun([result('A11', NaN), result('A12', 'x'), { criterionCode: 'A99', measuredValue: 1 }, null, 'x', {}])).toEqual({ A11: null, A12: null, A13: null, A14: null, A15: null });
    expect(valuesOfRun(null)).toEqual({ A11: null, A12: null, A13: null, A14: null, A15: null });
  });

  test('0 is a value', () => {
    expect(valuesOfRun([result('A12', 0)]).A12).toBe(0);
  });
});

describe('median', () => {
  test('odd and even numbers of values', () => {
    expect(median([1, 5, 9])).toBe(5);
    expect(median([1, 5, 9, 20])).toBe(7);
    expect(median([4])).toBe(4);
  });
});

describe('summarize', () => {
  test('lowest, middle, highest and the spread in percent of the middle value', () => {
    expect(summarize([3.8, 7.5, 5])).toEqual({ runs: 3, used: 3, min: 3.8, median: 5, max: 7.5, spread: 3.7, spreadPercent: 74, values: [3.8, 7.5, 5] });
  });

  test('the values stay in the order of the runs, and runs without a value are counted but not used', () => {
    const result = summarize([300, null, 100, 200]);
    expect(result).toMatchObject({ runs: 4, used: 3, min: 100, median: 200, max: 300, spreadPercent: 100 });
    expect(result.values).toEqual([300, null, 100, 200]);
  });

  test('no value at all', () => {
    expect(summarize([null, null])).toEqual({ runs: 2, used: 0, min: null, median: null, max: null, spread: null, spreadPercent: null, values: [null, null] });
    expect(summarize([])).toMatchObject({ runs: 0, used: 0, median: null });
    expect(summarize(undefined)).toMatchObject({ runs: 0, used: 0, median: null });
  });

  test('a middle value of 0 has no percent (and 0 spread is 0)', () => {
    expect(summarize([0, 0, 0])).toMatchObject({ median: 0, spread: 0, spreadPercent: null });
    expect(summarize([0, 0, 0.1])).toMatchObject({ median: 0, spreadPercent: null });
    expect(summarize([2, 2, 2])).toMatchObject({ spread: 0, spreadPercent: 0 });
  });

  test('non-numbers become null', () => {
    expect(summarize([1, 'x', NaN, 3]).values).toEqual([1, null, null, 3]);
  });

  test('rounds the middle value and the spread to four decimals, the percent to one', () => {
    expect(summarize([0.03333333, 0.04, 0.05]).median).toBe(0.04);
    expect(summarize([1, 2, 4]).spreadPercent).toBe(150);
    expect(summarize([1, 1, 1.00004]).spread).toBe(0);
    expect(summarize([10, 11, 12.3333333]).spreadPercent).toBe(21.2);
  });
});

describe('buildReport and formatReport', () => {
  const report = buildReport([run(3.8, 0.04, 300, 5, 1.2), run(7.5, 0.04, 500, 4, 1.4), run(5, 0.05, 400, 5, 1.3)]);

  test('one summary for each criterion', () => {
    expect(report.runs).toBe(3);
    expect(Object.keys(report.criteria)).toEqual(CRITERIA);
    expect(report.criteria.A11).toMatchObject({ min: 3.8, median: 5, max: 7.5 });
    expect(report.criteria.A13.values).toEqual([300, 500, 400]);
    expect(report.criteria.A14).toMatchObject({ min: 4, median: 5, max: 5 });
  });

  test('no runs gives an empty report', () => {
    expect(buildReport([]).runs).toBe(0);
    expect(buildReport(undefined).criteria.A11.used).toBe(0);
  });

  test('the text has a line for each criterion with the values in the order of the runs', () => {
    const text = formatReport(report);
    expect(text).toContain('Runs: 3');
    expect(text).toMatch(/A11 Largest Contentful Paint +3\.8 +5 +7\.5 +74% +3\.8, 7\.5, 5 s/);
    expect(text).toMatch(/A13 INP \(lab test\) +300 +400 +500 +50% +300, 500, 400 ms/);
    expect(text).toMatch(/A15 Page size +1\.2 +1\.3 +1\.4 +/);
    expect(text).toContain('A large spread means that one run is not a safe value.');
  });

  test('says how many runs had no value, and shows "-" for a criterion without values', () => {
    const text = formatReport(buildReport([run(3, 0.1, 300, 5, 1), [result('A11', undefined)]]));
    expect(text).toMatch(/A11 .*\(1 run without a value\)/);
    expect(text).toMatch(/A12 .*\(1 run without a value\)/);
    const none = formatReport(buildReport([[], []]));
    expect(none).toMatch(/A11 Largest Contentful Paint +- +- +- +- +-, -/);
    expect(none).toContain('(2 runs without a value)');
  });
});

describe('the command line of the variance check', () => {
  test('the address, with the default number of runs', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', runs: DEFAULT_RUNS, formFactor: 'mobile', jsonFile: null });
    expect(DEFAULT_RUNS).toBe(5);
    expect(MAX_RUNS).toBe(10);
  });

  test('--runs, --desktop, --mobile and --json', () => {
    expect(parseArgs(['https://example.com', '--runs', '8', '--desktop', '--json', 'v.json'])).toEqual({ input: 'https://example.com', runs: 8, formFactor: 'desktop', jsonFile: 'v.json' });
    expect(parseArgs(['--desktop', '--mobile', 'https://example.com']).formFactor).toBe('mobile');
    expect(parseArgs(['https://example.com', '--runs', '2']).runs).toBe(2);
    expect(parseArgs(['https://example.com', '--runs', '10']).runs).toBe(10);
  });

  test('refuses what it does not understand', () => {
    expect(parseArgs([]).error).toBe('The address is missing.');
    expect(parseArgs(['--desktop']).error).toBe('The address is missing.');
    expect(parseArgs(['a', 'b']).error).toBe('Only one address can be checked at a time.');
    expect(parseArgs(['a', '--nope']).error).toBe('Unknown option: --nope');
    expect(parseArgs(['a', '--json']).error).toBe('The option --json needs a file name.');
    expect(parseArgs(['a', '--json', '--desktop']).error).toBe('The option --json needs a file name.');
    for (const bad of ['1', '11', '0', 'x', '-3', '2.5', '']) expect(parseArgs(['a', '--runs', bad]).error).toMatch(/--runs needs a whole number from 2 to 10/);
    expect(parseArgs(['a', '--runs']).error).toMatch(/--runs/);
  });
});

describe('inpRunsText', () => {
  const { inpRunsText } = require('../src/services/variance');
  const withRuns = (runs) => [{ criterionCode: 'A13', details: { inp: { runs } } }];

  test('lists the single INP runs of one scan', () => {
    expect(inpRunsText(withRuns([{ inpMs: 352 }, { inpMs: 3192 }, { inpMs: 340 }]))).toBe('352, 3192, 340');
  });

  test('marks a run that is a lower bound, and a run without a value', () => {
    expect(inpRunsText(withRuns([{ inpMs: 5000, lowerBound: true }, { inpMs: null }]))).toBe('5000+, none');
  });

  test('is empty when there are no runs or no A13 result', () => {
    expect(inpRunsText(withRuns([]))).toBe('');
    expect(inpRunsText([])).toBe('');
    expect(inpRunsText(null)).toBe('');
    expect(inpRunsText([{ criterionCode: 'A13', details: { measured: false } }])).toBe('');
  });
});
