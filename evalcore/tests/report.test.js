const { startApp, loggedInClient } = require('./helpers/testApp');
const { buildReport, severityFor } = require('../src/report/reportModel');
const { renderHtml, reportFileName, esc } = require('../src/report/renderHtml');
const { CRITERIA, DANGER_LEVELS } = require('../src/report/criteriaInfo');
const { RECOMMENDATIONS } = require('../src/report/recommendations');
const { RUBRIC_TABLES } = require('../src/report/rubricTables');

const OWN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const scan = { url: 'https://example.com/', final_url: 'https://www.example.com/', finished_at: new Date('2026-11-01T10:00:00Z') };
const row = (code, score, extra = {}) => ({ code, score, measured_value: null, note: null, details: { scoring: { status: score === null ? 'not-applicable' : 'scored', basis: 'basis' } }, ...extra });

describe('static report data', () => {
  test('has 20 criteria, 20 recommendations and 20 scoring tables', () => {
    expect(CRITERIA.map((c) => c.code)).toEqual(Array.from({ length: 20 }, (_, i) => `A${i + 1}`));
    expect(Object.keys(RECOMMENDATIONS)).toHaveLength(20);
    expect(RUBRIC_TABLES).toHaveLength(20);
  });
});

describe('severityFor (the score and the danger of the criterion)', () => {
  // danger 2 (serious) does not change the severity that the score gives
  test.each([[0, 'High'], [1, 'High'], [2, 'Medium'], [3, 'Medium'], [4, 'Low']])('score %i with a serious danger is %s', (score, severity) => {
    expect(severityFor(score, 2)).toBe(severity);
    expect(severityFor(score)).toBe(severity); // the default is serious
  });

  // danger 3 (severe) raises it by one level, but never above High
  test.each([[0, 'High'], [1, 'High'], [2, 'High'], [3, 'High'], [4, 'Medium']])('score %i with a severe danger is %s', (score, severity) => {
    expect(severityFor(score, 3)).toBe(severity);
  });

  // danger 1 (moderate) lowers it by one level, but never below Low
  test.each([[0, 'Medium'], [1, 'Medium'], [2, 'Low'], [3, 'Low'], [4, 'Low']])('score %i with a moderate danger is %s', (score, severity) => {
    expect(severityFor(score, 1)).toBe(severity);
  });
});

describe('the danger of the criteria', () => {
  test('every criterion has a danger of 1, 2 or 3, and every level is described', () => {
    for (const info of CRITERIA) expect([1, 2, 3]).toContain(info.danger);
    expect(Object.keys(DANGER_LEVELS).sort()).toEqual(['1', '2', '3']);
  });

  test('the severe criteria are the ones that can expose data or lock users out, the moderate ones are usability and speed', () => {
    const level = (n) => CRITERIA.filter((c) => c.danger === n).map((c) => c.code);
    expect(level(3)).toEqual(['A3', 'A16', 'A18', 'A19']);
    expect(level(2)).toEqual(['A1', 'A2', 'A4', 'A5', 'A17', 'A20']);
    expect(level(1)).toEqual(['A6', 'A7', 'A8', 'A9', 'A10', 'A11', 'A12', 'A13', 'A14', 'A15']);
  });
});

describe('buildReport', () => {
  test('sorts issues High first, skips 5s and not-scored, and numbers recommendations', () => {
    const model = buildReport({ scan, rows: [row('A1', 4), row('A2', 0), row('A3', 5), row('A4', 2), row('A8', null)] });
    expect(model.issues.map((i) => [i.code, i.severity])).toEqual([['A2', 'High'], ['A4', 'Medium'], ['A1', 'Low']]);
    expect(model.counts).toEqual({ High: 1, Medium: 1, Low: 1, total: 3 });
    expect(model.recommendations.map((r) => r.id)).toEqual(['R1', 'R2', 'R3']);
    expect(model.notScored.map((c) => c.code)).toContain('A8');
    expect(model.date).toBe('1 November 2026');
    expect(model.redirected).toBe(true);
  });

  test('the severity of an issue uses the danger: a bad certificate is High, a bad page speed is only Medium', () => {
    const model = buildReport({ scan, rows: [row('A16', 2), row('A11', 0), row('A6', 3), row('A17', 4)] });
    const severity = Object.fromEntries(model.issues.map((i) => [i.code, i.severity]));
    expect(severity).toEqual({ A16: 'High', A11: 'Medium', A6: 'Low', A17: 'Low' });
    expect(model.issues.map((i) => i.code)).toEqual(['A16', 'A11', 'A6', 'A17']); // High first, then Medium, then Low
    expect(model.issues.find((i) => i.code === 'A16')).toMatchObject({ danger: 3, dangerName: 'Severe' });
    expect(model.counts).toEqual({ High: 1, Medium: 1, Low: 2, total: 4 });
    expect(model.dangerLevels.map((d) => [d.level, d.name])).toEqual([[3, 'Severe'], [2, 'Serious'], [1, 'Moderate']]);
  });

  test('the comparison of the INP with real visitors is part of the finding of A13', () => {
    const a13 = row('A13', 5, { measured_value: 120, details: { measurement: { unit: 'milliseconds', source: 'lab', valueMs: 120, runCount: 3 }, scoring: { status: 'scored', basis: '120 ms (lab test, middle value of 3 runs)', context: 'For comparison, real visitors (last 28 days, Google): 650 ms.' } } });
    const model = buildReport({ scan, rows: [a13] });
    const finding = model.dimensions[2].criteria.find((c) => c.code === 'A13').finding;
    expect(finding).toContain('The page reacted to visitor actions within 120 ms');
    expect(finding).toContain('real visitors (last 28 days, Google): 650 ms.');
  });

  test('with no rows nothing is scored and no overall score is given', () => {
    const model = buildReport({ scan, rows: [] });
    expect(model.summary.hasScore).toBe(false);
    expect(model.issues).toEqual([]);
    expect(model.notScored).toHaveLength(20);
  });
});

describe('renderHtml', () => {
  test('has the EDSA sections in order', () => {
    const html = renderHtml(buildReport({ scan, rows: [row('A1', 4), row('A2', 1)] }));
    const ids = ['executive-summary', 'methodology', 'dim-1', 'dim-2', 'dim-3', 'dim-4', 'gap', 'recommendations', 'conclusion', 'references', 'appendix-a'];
    const positions = ids.map((id) => html.indexOf(`<h2 id="${id}">`));
    positions.forEach((p) => expect(p).toBeGreaterThan(-1));
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);
    expect(html.indexOf('Table of Contents')).toBeLessThan(positions[0]);
    expect(html).toContain('Table 1: Overall Score Summary');
  });

  test('the GAP analysis explains the severity and shows the danger of each issue', () => {
    const html = renderHtml(buildReport({ scan, rows: [row('A16', 2), row('A11', 0)] }));
    expect(html).toContain('combines two factors: the score of the criterion');
    expect(html).toContain('<th scope="col">Danger</th>');
    expect(html).toContain('<strong>Severe</strong> (A3, A16, A18, A19)');
    expect(html).toMatch(/A16 HTTPS enforcement[^<]*<\/td><td>Severe<\/td><td><span class="high">High<\/span>/);
    expect(html).toMatch(/A11 Largest Contentful Paint[^<]*<\/td><td>Moderate<\/td><td><span class="medium">Medium<\/span>/);
  });

  test('escapes text that comes from other websites', () => {
    const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const html = renderHtml(buildReport({ scan: { ...scan, final_url: `https://x.com/?q=${evil}` }, rows: [row('A1', 1, { note: evil }), row('A2', 2, { note: '"quoted" & more' })] }));
    expect(html).not.toContain('<script>alert');
    expect(html).not.toContain('<img src=x');
    expect(html).toContain('&quot;quoted&quot; &amp; more');
  });

  test('esc handles null and quotes', () => {
    expect(esc(null)).toBe('');
    expect(esc(`<'">&`)).toBe('&lt;&#39;&quot;&gt;&amp;');
  });

  test('the report never shows internal labels such as "AI rubric level", and never says "Google recommends"', () => {
    const rows = [
      row('A6', 3, { measured_value: 3, details: { measurement: { unit: 'rubric' }, reason: 'The search box shows no message after a search.', scoring: { status: 'scored', basis: 'AI rubric level 3' } } }),
      row('A20', 2, { measured_value: 2, details: { measurement: { unit: 'rubric', languages: { en: { keyMissing: ['rights'], minorMissing: [] } } }, scoring: { status: 'scored', basis: 'privacy policy level 2' } } }),
      row('A11', 2, { measured_value: 5.1 }),
    ];
    const html = renderHtml(buildReport({ scan, rows }));
    expect(html).not.toMatch(/AI rubric level/i);
    expect(html).not.toMatch(/privacy policy level/i);
    expect(html).not.toMatch(/Google recommends/i);
    expect(html).toContain('Some actions have feedback, but the key important actions are still missing it.');
    expect(html).toContain('In detail: The search box shows no message after a search.');
    expect(html).toContain('The main content took 5.1 seconds to appear.');
  });

  test('says plainly when nothing could be scored', () => {
    const html = renderHtml(buildReport({ scan, rows: [] }));
    expect(html).toContain('no criterion could be scored');
  });
});

describe('reportFileName', () => {
  test('is safe and readable', () => {
    expect(reportFileName(buildReport({ scan: { ...scan, final_url: 'https://Www.Example.com/a?b' }, rows: [] }))).toMatch(/^evalcore-report-www-example-com-\d{4}-\d{2}-\d{2}\.html$/);
    expect(reportFileName({ website: 'not a url', generatedAt: 'x' })).toBe('evalcore-report-website-report.html');
  });
});

describe('GET /scan/:id/report.html', () => {
  let app;
  let ali;
  beforeEach(async () => {
    app = await startApp();
    ali = await loggedInClient(app, 'ali@example.com');
    app.scan.add({ id: OWN_ID, user_id: 1 });
    app.scan.add({ id: OTHER_ID, user_id: 2 });
    app.scan.results = [row('A1', 4), row('A2', 1)];
  });
  afterEach(async () => { await app.close(); });

  test('sends the report as a download with safe headers', async () => {
    const response = await ali.get(`/scan/${OWN_ID}/report.html`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toMatch(/^text\/html; charset=utf-8/);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="evalcore-report-www-example-com-\d{4}-\d{2}-\d{2}\.html"$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'");
    expect(html).toContain('Website Evaluation Report');
  });

  test('another person cannot get it (404)', async () => {
    expect((await ali.get(`/scan/${OTHER_ID}/report.html`)).status).toBe(404);
  });

  test('a person who is not logged in is sent to the login page', async () => {
    const response = await app.client().get(`/scan/${OWN_ID}/report.html`);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login');
  });

  test('a scan that is not finished, or has no results, gives 409', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    expect((await ali.get(`/scan/${OWN_ID}/report.html`)).status).toBe(409);
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'done' });
    app.scan.results = [];
    expect((await ali.get(`/scan/${OWN_ID}/report.html`)).status).toBe(409);
  });

  test('the report page links to the report only when there are results', async () => {
    expect(await (await ali.get(`/scan/${OWN_ID}/report`)).text()).toContain(`/scan/${OWN_ID}/report.html`);
    app.scan.results = [];
    const noResults = await ali.get(`/scan/${OWN_ID}/report`);
    expect(noResults.status).toBe(303); // no results: back to the scan page
    expect(await (await ali.get(`/scan/${OWN_ID}`)).text()).not.toContain('report.html');
  });
});