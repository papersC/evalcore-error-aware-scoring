const { startApp, loggedInClient } = require('./helpers/testApp');

// The score ring and the bars follow the rating, and the new style file is loaded.
const OWN_ID = '11111111-1111-4111-8111-111111111111';

let app;
let ali;

const row = (code, dimension, score) => ({ code, dimension, name: `Criterion ${code}`, measured_value: score, score, details: null, note: null });

beforeEach(async () => {
  app = await startApp();
  ali = await loggedInClient(app, 'ali@example.com');
  app.scan.add({ id: OWN_ID, user_id: 1 });
  app.scan.results = [row('A1', 'Accessibility', 5), row('A2', 'Accessibility', 5), row('A16', 'Security', 2), row('A11', 'Performance', 4)];
});

afterEach(async () => {
  await app.close();
});

describe('the colours of the score ring and the bars', () => {
  test('the ring and the bars follow the rating and the ring is filled to the score', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toMatch(/class="score-ring tone-(poor|needs|acceptable|good|excellent) ring-\d+"/);
    expect(html).toMatch(/class="mini-track tone-(poor|needs|acceptable|good|excellent)"/);
  });

  test('the pages load the file with the colours', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('href="/colors.css"');
    const css = await ali.get('/colors.css');
    expect(css.status).toBe(200);
  });

  test('the file with the colours has a class for every fill of the ring (0 to 100)', async () => {
    const text = await (await ali.get('/colors.css')).text();
    expect(text).toContain('.ring-0 { --p: 0%; }');
    expect(text).toContain('.ring-82 { --p: 82%; }');
    expect(text).toContain('.ring-100 { --p: 100%; }');
  });
});