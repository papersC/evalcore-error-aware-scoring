// Tests of the PDF of a report with a real Chrome browser.
// Run them with: npm run test:browser
const fs = require('fs');
const os = require('os');
const http = require('http');
const puppeteer = require('puppeteer');
const { renderPdf } = require('../../src/report/renderPdf');
const { buildReport } = require('../../src/report/reportModel');
const { renderHtml } = require('../../src/report/renderHtml');

const row = (code, score) => ({ code, score, measured_value: null, note: null, details: { scoring: { status: 'scored', basis: 'basis' } } });
const tempFolders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('evalcore-pdf-'));

// When the tests run as the root user (some servers), Chrome needs --no-sandbox.
const launch = (options) =>
  puppeteer.launch({ ...options, args: [...options.args, ...(typeof process.getuid === 'function' && process.getuid() === 0 ? ['--no-sandbox'] : [])] });

describe('renderPdf with a real Chrome', () => {
  let server;
  let hits;
  beforeAll(async () => {
    hits = [];
    server = await new Promise((resolve) => {
      const s = http.createServer((req, res) => {
        hits.push(req.url);
        res.end('x');
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });
  });
  afterAll(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));

  test('makes a PDF of the report, with several pages, and cleans up', async () => {
    const before = tempFolders();
    const html = renderHtml(buildReport({ scan: { url: 'https://example.com/' }, rows: [row('A1', 4), row('A2', 1)] }));
    const pdf = await renderPdf(html, { launch });
    expect(Buffer.isBuffer(pdf)).toBe(true);
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect((pdf.toString('latin1').match(/\/Type\s*\/Page\b/g) || []).length).toBeGreaterThan(3);
    expect(tempFolders()).toEqual(before);
  }, 60000);

  test('refuses every request: no image, no script and no server is reached', async () => {
    const port = server.address().port;
    const seen = [];
    const html = `<!DOCTYPE html><html><body><h1>Test</h1>
      <img src="http://127.0.0.1:${port}/image.png">
      <link rel="stylesheet" href="http://127.0.0.1:${port}/style.css">
      <script>fetch('http://127.0.0.1:${port}/from-script')</script></body></html>`;
    const pdf = await renderPdf(html, { launch, onRequest: (url) => seen.push(url) });
    expect(pdf.subarray(0, 5).toString()).toBe('%PDF-');
    expect(hits).toEqual([]); // the test server was never asked
    expect(seen.some((url) => url.includes('/from-script'))).toBe(false); // JavaScript is off
  }, 60000);
});