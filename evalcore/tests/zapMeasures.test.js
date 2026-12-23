// The A18 measure, with made-up answers of the scanner.
const { analyzeZap, groupAlerts, kindOf, NOTES } = require('../src/modules/zapMeasures');

const alert = (extra = {}) => ({ pluginId: '10020', name: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', cweId: 1021, url: 'https://s.test/', param: '', ...extra });
const xss = (extra = {}) => alert({ pluginId: '40012', name: 'Cross Site Scripting (Reflected)', risk: 'High', cweId: 79, url: 'https://s.test/a?q=1', param: 'q', ...extra });
const sql = (extra = {}) => alert({ pluginId: '40018', name: 'SQL Injection', risk: 'High', cweId: 89, url: 'https://s.test/b?id=1', param: 'id', ...extra });
const outcome = (extra = {}) => ({ ok: true, zapVersion: '2.15.0', mode: 'passive', spider: { status: 'complete', passiveComplete: true, urls: 5, urlsWithParameters: 2 }, active: { ran: false, complete: false, skipped: null }, alerts: [], ...extra });
const active = (extra = {}) => outcome({ mode: 'active', active: { ran: true, complete: true, skipped: null }, ...extra });

describe('passive scan only', () => {
  test('has no value and says it is only partly measured', () => {
    const r = analyzeZap(outcome({ alerts: [alert()] }));
    expect(r.measuredValue).toBeNull();
    expect(r.note).toBe(NOTES.passive);
    expect(r.measurement).toMatchObject({ unit: 'findings', mode: 'passive', partial: true, urlsFound: 5, spiderComplete: true });
    expect(r.measurement.alertsByRisk).toEqual({ High: 0, Medium: 1, Low: 0, Informational: 0 });
    expect(r.groups).toHaveLength(1);
  });

  test('an active request that was skipped is not given a value either', () => {
    const r = analyzeZap(outcome({ mode: 'active', active: { ran: false, complete: false, skipped: 'policy-failed' } }));
    expect(r.measuredValue).toBeNull();
    expect(r.note).toBe(NOTES.activeSkipped);
    expect(r.measurement.activeSkipped).toBe('policy-failed');
  });

  test('even an XSS alert from the passive scan gives no value', () => {
    expect(analyzeZap(outcome({ alerts: [xss()] })).measuredValue).toBeNull();
  });
});

describe('active scan', () => {
  test('counts XSS and SQL injection problems', () => {
    const r = analyzeZap(active({ alerts: [xss(), sql(), alert()] }));
    expect(r.measuredValue).toBe(2);
    expect(r.measurement).toMatchObject({ mode: 'active', partial: false, complete: true, xss: 1, sql: 1, total: 2, coverage: 'normal' });
    expect(r.note).toBe('');
  });

  test('counts the same rule on the same address and parameter once, but different parameters separately', () => {
    const r = analyzeZap(active({ alerts: [xss(), xss(), xss({ param: 'other' }), xss({ url: 'https://s.test/c?q=1' })] }));
    expect(r.measuredValue).toBe(3);
  });

  test('ignores false positives', () => {
    const r = analyzeZap(active({ alerts: [xss({ confidence: 'False Positive' }), sql()] }));
    expect(r.measuredValue).toBe(1);
    expect(r.groups.find((g) => g.name === 'Cross Site Scripting (Reflected)')).toBeUndefined();
  });

  test('zero problems with something to test is a clean result with no note', () => {
    const r = analyzeZap(active({ alerts: [alert()] }));
    expect(r.measuredValue).toBe(0);
    expect(r.note).toBe('');
  });

  test('zero problems with no links with parameters says the coverage was low', () => {
    const r = analyzeZap(active({ spider: { status: 'complete', urls: 3, urlsWithParameters: 0 } }));
    expect(r.measuredValue).toBe(0);
    expect(r.measurement.coverage).toBe('low');
    expect(r.note).toBe(NOTES.lowCoverage);
  });

  test('an active scan that did not finish says so, and the value stays', () => {
    const r = analyzeZap(active({ active: { ran: true, complete: false, skipped: null }, alerts: [sql()] }));
    expect(r.measuredValue).toBe(1);
    expect(r.measurement.complete).toBe(false);
    expect(r.note).toContain(NOTES.incomplete);
  });

  test('works with missing parts', () => {
    expect(analyzeZap({ active: { ran: true, complete: true } }).measuredValue).toBe(0);
    expect(analyzeZap({}).measuredValue).toBeNull();
  });
});

describe('kindOf', () => {
  test.each([
    [{ cweId: 79, name: 'x' }, 'xss'], [{ cweId: null, name: 'Cross Site Scripting (Reflected)' }, 'xss'], [{ cweId: null, name: 'XSS in header' }, 'xss'],
    [{ cweId: 89, name: 'x' }, 'sql'], [{ cweId: 564, name: 'x' }, 'sql'], [{ cweId: null, name: 'SQL Injection - MySQL' }, 'sql'],
    [{ cweId: 1021, name: 'Missing header' }, null], [{ cweId: 79, name: 'x', confidence: 'False Positive' }, null],
  ])('%j is %p', (value, expected) => {
    expect(kindOf({ confidence: 'High', ...value })).toBe(expected);
  });
});

describe('groupAlerts', () => {
  test('groups by rule, counts, keeps three examples, and puts the worst risk first', () => {
    const many = Array.from({ length: 5 }, (v, i) => alert({ url: `https://s.test/${i}` }));
    const groups = groupAlerts([...many, xss(), alert({ pluginId: '1', name: 'Info', risk: 'Informational' }), alert({ pluginId: '2', name: 'Odd', risk: 'Strange' })]);
    expect(groups.map((g) => g.name)).toEqual(['Cross Site Scripting (Reflected)', 'Missing Anti-clickjacking Header', 'Info', 'Odd']);
    expect(groups[1]).toMatchObject({ count: 5, kind: null });
    expect(groups[1].examples).toHaveLength(3);
    expect(groups[0].examples[0]).toBe('https://s.test/a?q=1 (q)');
  });

  test('cuts the list to the limit', () => {
    const list = Array.from({ length: 40 }, (v, i) => alert({ pluginId: String(i), name: `Rule ${i}` }));
    expect(groupAlerts(list)).toHaveLength(30);
    expect(groupAlerts(list, 5)).toHaveLength(5);
  });
});