const { scoreCriterion, scoreResults, summarize, ratingFor } = require('../src/scoring');
const rubric = require('../src/scoring/rubric');

const score = (code, measuredValue, measurement, extra = {}) => {
  const result = { criterionCode: code, measuredValue, details: { measured: true, ...(measurement ? { measurement } : {}), ...extra } };
  return scoreCriterion(result);
};
const scoreOf = (code, value, measurement) => {
  const outcome = score(code, value, measurement);
  expect(outcome.status).toBe('scored');
  return outcome.score;
};

describe('percentage criteria A1 to A5', () => {
  test.each([
    [100, 5], [99.99, 4], [90, 4], [89.99, 3], [70, 3], [69.99, 2], [40, 2], [39.99, 1], [10, 1], [9.99, 0], [0, 0],
  ])('%s percent gives %s', (value, expected) => {
    for (const code of ['A1', 'A2', 'A3', 'A4', 'A5']) expect(scoreOf(code, value, { unit: 'percent', applicable: true })).toBe(expected);
  });

  test('a page with nothing to check (no images) is not applicable, not 0', () => {
    const outcome = scoreCriterion({ criterionCode: 'A1', note: 'The page has no images.', details: { measurement: { unit: 'percent', applicable: false } } });
    expect(outcome.status).toBe('not-applicable');
  });
});

describe('usability A6 to A10 and A20 use the level of the module', () => {
  test.each(['A6', 'A7', 'A10', 'A20'])('%s: the level is the score', (code) => {
    for (const level of [0, 1, 2, 3, 4, 5]) expect(scoreOf(code, level)).toBe(level);
  });

  test('A8 without a form is not applicable', () => {
    const outcome = scoreCriterion({ criterionCode: 'A8', note: 'No form.', details: { measured: true, applicable: false } });
    expect(outcome.status).toBe('not-applicable');
  });

  test('A9 without a slider gets 5, as Appendix A says', () => {
    const outcome = scoreCriterion({ criterionCode: 'A9', note: 'No slider.', details: { measured: true, applicable: false } });
    expect(outcome).toMatchObject({ status: 'scored', score: 5 });
  });

  test('a criterion the AI could not judge is not measured (never 0)', () => {
    const outcome = scoreCriterion({ criterionCode: 'A6', note: 'No answer.', details: { measured: false, reason: 'No answer from the AI.' } });
    expect(outcome).toEqual({ status: 'not-measured', reason: 'No answer from the AI.' });
  });
});

describe('A11 LCP (seconds)', () => {
  test.each([
    [0.5, 5], [2.499, 5], [2.5, 4], [2.999, 4], [3, 3], [3.999, 3], [4, 2], [6.999, 2], [7, 1], [10, 1], [10.001, 0], [25, 0],
  ])('%s s gives %s', (value, expected) => expect(scoreOf('A11', value)).toBe(expected));
});

describe('A12 CLS', () => {
  test.each([
    [0, 5], [0.09, 5], [0.099, 4], [0.1, 4], [0.104, 4], [0.11, 3], [0.15, 3], [0.16, 2], [0.2, 2], [0.21, 1], [0.25, 1], [0.26, 0], [1.2, 0],
  ])('%s gives the right score', (value, expected) => {
    // 0.099 is rounded to 0.10 (two decimals), so it is 4, like the report says "exactly 0.10".
    expect(scoreOf('A12', value)).toBe(expected);
  });
});

describe('A13 INP (milliseconds)', () => {
  test.each([
    [50, 5], [199, 5], [200, 4], [201, 3], [300, 3], [301, 2], [400, 2], [401, 1], [600, 1], [601, 0], [2000, 0],
  ])('%s ms gives %s', (value, expected) => expect(scoreOf('A13', value)).toBe(expected));
});

describe('A13 INP: the lab value is the score, real visitors are only shown for comparison', () => {
  const lab = (valueMs, extra = {}) => ({ unit: 'milliseconds', metric: 'inp', source: 'lab', valueMs, runCount: 3, ...extra });
  const real = (valueMs, extra = {}) => ({ unit: 'milliseconds', metric: 'inp', source: 'field', valueMs, level: 'page', ...extra });
  const a13 = (labMs, realVisitors) => scoreCriterion({ criterionCode: 'A13', measuredValue: labMs, details: { measured: true, measurement: lab(labMs), ...(realVisitors ? { realVisitors } : {}) } });

  test('the score follows the lab value whatever the real visitors show', () => {
    for (const realMs of [50, 199, 450, 5000]) expect(a13(150, real(realMs)).score).toBe(5);
    for (const realMs of [50, 450, 5000]) expect(a13(350, real(realMs)).score).toBe(2);
  });

  test('the basis says that the value is the middle value of the runs', () => {
    expect(a13(350).basis).toBe('350 ms (lab test, middle value of 3 runs)');
    expect(scoreCriterion({ criterionCode: 'A13', measuredValue: 350, details: { measured: true, measurement: lab(350, { runCount: 1 }) } }).basis).toBe('350 ms (lab test)');
  });

  test('when the real visitors fall in a different score band, the context says so (a fix is not yet in the 28 days)', () => {
    const outcome = a13(120, real(650));
    expect(outcome.status).toBe('scored');
    expect(outcome.context).toContain('real visitors (last 28 days, Google): 650 ms');
    expect(outcome.context).toContain('different score band');
    expect(outcome.context).toContain('may not include recent changes');
  });

  test('when they fall in the same band, the context says so', () => {
    expect(a13(350, real(380)).context).toContain('same score band');
  });

  test('data of the whole site is named in the context', () => {
    expect(a13(350, real(380, { level: 'site' })).context).toContain('real visitors of the whole site');
  });

  test('without real visitor data there is no context', () => {
    expect(a13(350).context).toBeUndefined();
    expect(a13(350, { available: false }).context).toBeUndefined();
  });

  test('when the real value is the fallback (no lab value), it is the score, and it is named', () => {
    const outcome = scoreCriterion({ criterionCode: 'A13', measuredValue: 109, details: { measured: true, measurement: real(109) } });
    expect(outcome).toMatchObject({ status: 'scored', score: 5, basis: '109 ms (real visitors)' });
    expect(outcome.context).toBeUndefined();
  });

  test('scoreResults keeps the context in the details', () => {
    const { results } = scoreResults([{ criterionCode: 'A13', measuredValue: 120, details: { measured: true, measurement: lab(120), realVisitors: real(650) } }]);
    expect(results[0].score).toBe(5);
    expect(results[0].details.scoring.context).toContain('different score band');
  });

  test('inpContext ignores anything that is not usable', () => {
    const { inpContext } = require('../src/scoring/inpContext');
    for (const bad of [null, undefined, 5, {}, { measurement: lab(100) }, { measurement: lab(100), realVisitors: { valueMs: NaN } }, { measurement: real(100), realVisitors: real(100) }]) {
      expect(inpContext(bad)).toBeNull();
    }
  });
});

describe('A14 mobile checks', () => {
  test.each([0, 1, 2, 3, 4, 5])('%s of 5 checks gives %s', (passed) => expect(scoreOf('A14', passed, { unit: 'checks', passed, total: 5 })).toBe(passed));
});

describe('A15 page size', () => {
  // The module measures megabytes (1 MB = 1,000,000 bytes). 500 KiB = 512,000 bytes.
  const mb = (kib) => Math.round((kib * 1024) / 1000) / 1000;
  test.each([
    [100, 5], [499, 5], [500, 4], [999, 4], [1000, 3], [1499, 3], [1500, 2], [1999, 2], [2000, 1], [5000, 1], [5001, 0], [12000, 0],
  ])('%s KiB gives %s', (kib, expected) => {
    expect(scoreOf('A15', mb(kib), { unit: 'megabytes', valueBytes: kib * 1024 })).toBe(expected);
  });

  test('without the exact bytes the megabytes are used', () => {
    expect(scoreOf('A15', 0.4, { unit: 'megabytes' })).toBe(5);
    expect(scoreOf('A15', 3.549, { unit: 'megabytes' })).toBe(1);
  });
});

describe('A16 HTTPS and certificate', () => {
  const ok = { passed: true, inconclusive: false };
  const bad = { passed: false, inconclusive: false };
  const build = (checks = {}, extras = {}, gate = 'ok') => ({
    unit: 'checks',
    gate,
    checks: { https: ok, certificate: ok, expiry: ok, redirect: ok, ...checks },
    extras: { protocol: ok, strength: ok, ...extras },
  });
  test('no https = 0', () => expect(scoreOf('A16', 0, build({ https: bad }, {}, 'no-https'))).toBe(0));
  test('invalid certificate = 1', () => expect(scoreOf('A16', 1, build({ certificate: bad }, {}, 'invalid-certificate'))).toBe(1));
  test('expiry and redirect both fail = 2', () => expect(scoreOf('A16', 2, build({ expiry: bad, redirect: bad }))).toBe(2));
  test('one of them fails = 3 (either one)', () => {
    expect(scoreOf('A16', 3, build({ expiry: bad }))).toBe(3);
    expect(scoreOf('A16', 3, build({ redirect: bad }))).toBe(3);
  });
  test('all pass, old TLS or weak key = 4', () => {
    expect(scoreOf('A16', 4, build({}, { protocol: bad }))).toBe(4);
    expect(scoreOf('A16', 4, build({}, { strength: bad }))).toBe(4);
  });
  test('all pass and strong = 5', () => expect(scoreOf('A16', 4, build())).toBe(5));
  test('a check that could not be judged is not blamed on the website', () => {
    expect(scoreOf('A16', 3, build({ redirect: { passed: false, inconclusive: true } }))).toBe(5);
    expect(scoreOf('A16', 4, build({}, { protocol: { passed: false, inconclusive: true } }))).toBe(5);
  });
});

describe('A17 security headers (6 headers)', () => {
  const checks = (passed) => Object.fromEntries(['csp', 'frame', 'hsts', 'nosniff'].map((name, index) => [name, { passed: index < passed }]));
  const measurement = (core, extra) => ({
    unit: 'checks',
    total: 4,
    checks: checks(core),
    extras: { referrer: { passed: extra >= 1 }, permissions: { passed: extra >= 2 } },
  });
  test.each([
    [0, 0, 0], [1, 0, 1], [2, 0, 2], [3, 0, 3], [4, 0, 4], [4, 1, 4], [4, 2, 5], [2, 2, 4], [3, 1, 4],
  ])('%s core + %s extra headers give %s', (core, extra, expected) => {
    expect(scoreOf('A17', core, measurement(core, extra))).toBe(expected);
  });

  test('the doctor can choose to count only the 4 core headers', () => {
    rubric.A17.includeExtras = false;
    try {
      expect(scoreOf('A17', 4, measurement(4, 2))).toBe(4);
    } finally {
      rubric.A17.includeExtras = true;
    }
  });
});

describe('A18 XSS and SQL injection', () => {
  test('the passive scan is not scored', () => {
    const outcome = scoreCriterion({ criterionCode: 'A18', note: 'passive', details: { measured: true, applicable: true, measurement: { unit: 'findings', mode: 'passive', partial: true } } });
    expect(outcome.status).toBe('not-measured');
  });
  test('an active scan with findings = 0, without = 5', () => {
    const active = { unit: 'findings', mode: 'active', partial: false };
    expect(scoreOf('A18', 2, active)).toBe(0);
    expect(scoreOf('A18', 0, active)).toBe(5);
  });
});

describe('A19 cookies', () => {
  const cookies = (passed, total) => ({ unit: 'cookies', applicable: true, passed, total });
  test.each([
    [10, 10, 5], [7, 10, 4], [9, 10, 4], [4, 10, 3], [6, 10, 3], [1, 10, 2], [3, 10, 2], [1, 11, 1], [0, 10, 0], [2, 3, 3], [1, 3, 2],
  ])('%s of %s cookies give %s', (passed, total, expected) => expect(scoreOf('A19', passed, cookies(passed, total))).toBe(expected));

  test('no cookies = not applicable', () => {
    const outcome = scoreCriterion({ criterionCode: 'A19', note: 'No cookies.', details: { measured: true, measurement: { applicable: false, total: 0 } } });
    expect(outcome.status).toBe('not-applicable');
  });
});

describe('not measured', () => {
  test('a result without a value is not measured', () => {
    expect(scoreCriterion({ criterionCode: 'A11', note: 'Lighthouse failed.' }).status).toBe('not-measured');
  });
  test('a made-up code or a missing result', () => {
    expect(scoreCriterion({ criterionCode: 'A99', measuredValue: 5 }).status).toBe('not-measured');
    expect(scoreCriterion(null).status).toBe('not-measured');
  });
});

describe('ratings', () => {
  test.each([
    [0, 'Poor'], [1.99, 'Poor'], [2, 'Needs Improvement'], [2.99, 'Needs Improvement'], [3, 'Acceptable'], [3.49, 'Acceptable'],
    [3.5, 'Good'], [4.49, 'Good'], [4.5, 'Excellent'], [5, 'Excellent'],
  ])('%s is %s', (value, label) => expect(ratingFor(value)).toBe(label));
  test('no score has no rating', () => expect(ratingFor(null)).toBeNull());
});

describe('areas and overall score', () => {
  const entries = (scores) => scores.map((value, index) => ({ code: `A${index + 1}`, score: value }));

  test('area = average of five, overall = average of the areas', () => {
    const summary = summarize(entries([5, 5, 5, 5, 5, 4, 4, 4, 4, 4, 3, 3, 3, 3, 3, 2, 2, 2, 2, 2]));
    expect(summary.areas.map((area) => area.score)).toEqual([5, 4, 3, 2]);
    expect(summary.overall).toBe(3.5);
    expect(summary.rating).toBe('Good');
    expect(summary.areas.every((area) => area.scored === 5 && area.notScored.length === 0)).toBe(true);
  });

  test('criteria that are not scored are left out, not counted as 0', () => {
    const summary = summarize(entries([5, 5, null, 5, 5, 4, 4, null, 4, 4, 3, 3, 3, 3, 3, 2, 2, 2, null, null]));
    expect(summary.areas[0]).toMatchObject({ score: 5, scored: 4, notScored: ['A3'] });
    expect(summary.areas[1]).toMatchObject({ score: 4, scored: 4, notScored: ['A8'] });
    expect(summary.areas[3]).toMatchObject({ score: 2, scored: 3, notScored: ['A19', 'A20'] });
    expect(summary.overall).toBe(3.5);
  });

  test('an area with nothing scored is left out of the overall score', () => {
    const summary = summarize(entries([5, 5, 5, 5, 5, null, null, null, null, null, 3, 3, 3, 3, 3, null, null, null, null, null]));
    expect(summary.areas[1]).toMatchObject({ score: null, rating: null, scored: 0 });
    expect(summary.overall).toBe(4);
  });

  test('nothing scored at all gives no overall score', () => {
    const summary = summarize(entries(Array(20).fill(null)));
    expect(summary.overall).toBeNull();
    expect(summary.rating).toBeNull();
  });

  test('scores are rounded to two decimals', () => {
    const summary = summarize(entries([5, 4, 4, 0, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]));
    expect(summary.areas[0].score).toBe(2.6);
    expect(summary.overall).toBe(1.4);
  });
});

describe('scoreResults', () => {
  const results = [
    { criterionCode: 'A1', measuredValue: 95, details: { measured: true, measurement: { unit: 'percent', applicable: true } } },
    { criterionCode: 'A11', measuredValue: 3.2, details: { measured: true } },
    { criterionCode: 'A18', note: 'passive', details: { measured: true, measurement: { mode: 'passive', partial: true } } },
    { criterionCode: 'A19', note: 'No cookies.', details: { measured: true, measurement: { applicable: false, total: 0 } } },
  ];

  test('every result gets its score or the reason why not, and the originals are not changed', () => {
    const frozen = JSON.parse(JSON.stringify(results));
    const { results: out, summary } = scoreResults(results);
    expect(results).toEqual(frozen);
    expect(out[0]).toMatchObject({ score: 4, details: { scoring: { status: 'scored', basis: '95%', rubricVersion: rubric.RUBRIC_VERSION } } });
    expect(out[1].score).toBe(3);
    expect(out[2].score).toBeUndefined();
    expect(out[2].details.scoring.status).toBe('not-measured');
    expect(out[3].details.scoring.status).toBe('not-applicable');
    expect(summary.areas[0]).toMatchObject({ score: 4, scored: 1 });
    expect(summary.areas[2]).toMatchObject({ score: 3, scored: 1 });
    expect(summary.areas[3]).toMatchObject({ score: null, scored: 0, notScored: ['A16', 'A17', 'A18', 'A19', 'A20'] });
    expect(summary.overall).toBe(3.5);
  });

  test('an empty list gives no scores', () => {
    expect(scoreResults([]).summary.overall).toBeNull();
    expect(scoreResults(undefined).results).toEqual([]);
  });

  test('every score is an integer from 0 to 5', () => {
    const odd = scoreResults([{ criterionCode: 'A6', measuredValue: 7, details: { measured: true } }, { criterionCode: 'A7', measuredValue: 2.6, details: { measured: true } }]);
    expect(odd.results[0].score).toBe(5);
    expect(odd.results[1].score).toBe(3);
  });
});