// Tests of the PDF download that need no Chrome. The tests with a real Chrome are in tests/browser/reportPdf.browser.test.js.
const fs = require('fs');
const os = require('os');
const { startApp, loggedInClient } = require('./helpers/testApp');
const { UserError } = require('../src/services/errors');
const { renderPdf } = require('../src/report/renderPdf');

const OWN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';
const row = (code, score, extra = {}) => ({ code, score, measured_value: null, note: null, details: { scoring: { status: 'scored', basis: 'basis' } }, ...extra });
const tempFolders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('evalcore-pdf-'));

describe('renderPdf with fake parts', () => {
  test('uses the limiter, and the error of Chrome reaches the caller', async () => {
    let used = 0;
    const limiter = { run: async (task) => { used += 1; return task(); } };
    const before = tempFolders();
    await expect(renderPdf('<p>x</p>', { limiter, launch: async () => { throw new Error('no chrome'); } })).rejects.toThrow('no chrome');
    expect(used).toBe(1);
    expect(tempFolders()).toEqual(before);
  });

  test('gives up after the time limit with a clear message', async () => {
    const before = tempFolders();
    const error = await renderPdf('<p>x</p>', { timeoutMs: 50, launch: () => new Promise(() => {}) }).catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toMatch(/took too long/);
    expect(tempFolders()).toEqual(before);
  });
});

describe('GET /scan/:id/report.pdf', () => {
  let app;
  let ali;
  beforeEach(async () => {
    app = await startApp({ limits: { pdf: { limit: 3 } } });
    ali = await loggedInClient(app, 'ali@example.com');
    app.scan.add({ id: OWN_ID, user_id: 1 });
    app.scan.add({ id: OTHER_ID, user_id: 2 });
    app.scan.results = [row('A1', 4), row('A2', 1)];
  });
  afterEach(async () => { await app.close(); });

  test('sends the PDF as a download, made from the HTML of the report', async () => {
    const response = await ali.get(`/scan/${OWN_ID}/report.pdf`);
    const body = Buffer.from(await response.arrayBuffer());
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="evalcore-report-www-example-com-\d{4}-\d{2}-\d{2}\.pdf"$/);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(body.subarray(0, 5).toString()).toBe('%PDF-');
    expect(app.scan.calls.renderPdf).toHaveLength(1);
    expect(app.scan.calls.renderPdf[0]).toContain('Website Evaluation Report');
  });

  test('another person cannot get it (404) and no PDF is made', async () => {
    expect((await ali.get(`/scan/${OTHER_ID}/report.pdf`)).status).toBe(404);
    expect(app.scan.calls.renderPdf).toEqual([]);
  });

  test('a scan that is not finished, or has no results, gives 409 and no PDF is made', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    expect((await ali.get(`/scan/${OWN_ID}/report.pdf`)).status).toBe(409);
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'done' });
    app.scan.results = [];
    expect((await ali.get(`/scan/${OWN_ID}/report.pdf`)).status).toBe(409);
    expect(app.scan.calls.renderPdf).toEqual([]);
  });

  test('a busy server gives 503 with its message', async () => {
    app.scan.renderPdfFn = async () => { throw new UserError('The server is busy with other scans right now. Please try again in a few minutes.'); };
    const response = await ali.get(`/scan/${OWN_ID}/report.pdf`);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain('The server is busy');
  });

  test('an unexpected error gives 500, is logged, and hides the details', async () => {
    app.scan.renderPdfFn = async () => { throw new Error('secret chrome path /usr/bin/x'); };
    const response = await ali.get(`/scan/${OWN_ID}/report.pdf`);
    const html = await response.text();
    expect(response.status).toBe(500);
    expect(html).toContain('HTML report');
    expect(html).not.toContain('secret chrome path');
    expect(app.logger.error).toHaveBeenCalled();
  });

  test('each person may make only a few PDFs in a short time (429)', async () => {
    for (let i = 0; i < 3; i += 1) expect((await ali.get(`/scan/${OWN_ID}/report.pdf`)).status).toBe(200);
    const response = await ali.get(`/scan/${OWN_ID}/report.pdf`);
    expect(response.status).toBe(429);
    expect(app.scan.calls.renderPdf).toHaveLength(3);
  });

  test('the report page links to both reports', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}/report`)).text();
    expect(html).toContain(`/scan/${OWN_ID}/report.pdf`);
    expect(html).toContain(`/scan/${OWN_ID}/report.html`);
  });
});