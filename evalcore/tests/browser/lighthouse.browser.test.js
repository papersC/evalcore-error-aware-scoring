// Tests of the Lighthouse runner with a real Chrome and the real Lighthouse.
// Run them with: npm run test:browser
const zlib = require('zlib');
const { withSafePage } = require('../../src/browser/pageLoader');
const { runLighthouse, TOTAL_TIMEOUT_MS, DEFAULT_AUDIT_IDS, MESSAGES } = require('../../src/browser/lighthouseRunner');
const { UserError } = require('../../src/services/errors');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

let site;
let secret;
let SITE;

// A real PNG picture of about 60 KB (random noise does not compress). An invalid picture is not a good test:
// under load Chrome sometimes did not count it in the size of the page, and the tests were not stable.
function makeNoisePng(width = 200, height = 100) {
  const rows = [];
  for (let y = 0; y < height; y += 1) rows.push(Buffer.concat([Buffer.from([0]), require('crypto').randomBytes(width * 3)]));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(zlib.crc32(body));
    return Buffer.concat([length, body, crc]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows), { level: 0 })), chunk('IEND', Buffer.alloc(0))]);
}
const PICTURE = makeNoisePng();

const viewport = '<meta name="viewport" content="width=device-width,initial-scale=1">';
const page = (head, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">${head}<title>Lighthouse test</title></head><body>${body}</body></html>`;

beforeAll(async () => {
  // A second server on this computer. A page that asks for it must be refused by our proxy.
  secret = await startServer((req, res) => res.end('secret'));
  site = await startServer((req, res) => {
    if (req.url === '/big.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(PICTURE);
    }
    const pages = {
      '/fast': page(viewport, '<main><h1>Hello</h1><p>Some text.</p></main>'),
      '/image': page(viewport, '<main><h1>Image</h1><img src="/big.png" width="300" height="200" alt="big"></main>'),
      '/empty': page('', ''),
      '/probe': page(viewport, `<main><h1>Probe</h1><img src="http://127.0.0.1:${secret.port}/secret.png" alt="x"></main>`),
    };
    if (!pages[req.url]) {
      res.writeHead(404);
      return res.end('missing');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(pages[req.url]);
  });
  SITE = `http://site.test:${site.port}`;
});

afterAll(() => {
  site.close();
  secret.close();
});

const lighthouseOn = (path, options = {}, loaderOptions = {}) =>
  withSafePage(`${SITE}${path}`, ({ page: browserPage, proxyStats }) => runLighthouse(browserPage, `${SITE}${path}`, options).then((summary) => ({ summary, blocked: proxyStats().blocked })), {
    proxy: testProxy([site.port]),
    totalTimeoutMs: TOTAL_TIMEOUT_MS,
    ...loaderOptions,
  });

describe('Lighthouse in the safe browser', () => {
  test('measures a simple page: the metrics and the page size are numbers', async () => {
    const { summary } = await lighthouseOn('/fast');
    expect(summary).toMatchObject({ source: 'lighthouse', formFactor: 'mobile', throttling: 'simulate' });
    expect(summary.lighthouseVersion).toMatch(/^\d+\.\d+\.\d+/);
    for (const id of ['largest-contentful-paint', 'cumulative-layout-shift', 'total-blocking-time', 'first-contentful-paint', 'speed-index', 'total-byte-weight', 'resource-summary']) {
      expect(summary.audits[id]).toBeDefined();
    }
    expect(summary.audits['largest-contentful-paint'].numericValue).toBeGreaterThan(0);
    expect(summary.audits['cumulative-layout-shift'].numericValue).toBeGreaterThanOrEqual(0);
    expect(summary.audits['total-blocking-time'].numericValue).toBeGreaterThanOrEqual(0);
    expect(summary.audits['total-byte-weight'].numericValue).toBeGreaterThan(100);
  }, 120 * 1000);

  test('every audit that we ask for exists in this version of Lighthouse', async () => {
    const { summary } = await lighthouseOn('/image');
    expect(summary.missing).toEqual([]);
    expect(Object.keys(summary.audits).sort()).toEqual([...DEFAULT_AUDIT_IDS].sort());
  }, 120 * 1000);

  test('the size of the page includes its image', async () => {
    const { summary } = await lighthouseOn('/image');
    expect(summary.audits['total-byte-weight'].numericValue).toBeGreaterThan(60000);
  }, 120 * 1000);

  test('the kept result is small and can be saved as JSON', async () => {
    const { summary } = await lighthouseOn('/image');
    const text = JSON.stringify(summary);
    expect(JSON.parse(text)).toEqual(summary);
    expect(text.length).toBeLessThan(60 * 1024);
  }, 120 * 1000);

  test('the proxy still refuses an internal address while Lighthouse runs', async () => {
    const { summary, blocked } = await lighthouseOn('/probe');
    expect(summary.audits['largest-contentful-paint']).toBeDefined();
    expect(secret.hits).toEqual([]);
    expect(blocked.some((entry) => entry.host === '127.0.0.1' && entry.port === secret.port)).toBe(true);
  }, 120 * 1000);

  test('the desktop setting is used when it is asked for', async () => {
    const { summary } = await lighthouseOn('/fast', { formFactor: 'desktop', audits: ['largest-contentful-paint'] });
    expect(summary.formFactor).toBe('desktop');
    expect(Object.keys(summary.audits)).toEqual(['largest-contentful-paint']);
  }, 120 * 1000);

  test('a page that shows nothing gives a safe message, not an error of the program', async () => {
    const error = await lighthouseOn('/empty').catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe(MESSAGES.noContent);
  }, 120 * 1000);

  test('a Lighthouse test that is too slow is stopped, and Chrome is cleaned up', async () => {
    const before = chromeFolders().length;
    const started = Date.now();
    const error = await lighthouseOn('/fast', { limits: { timeoutMs: 800 } }).catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe(MESSAGES.timeout);
    expect(Date.now() - started).toBeLessThan(40 * 1000);
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 120 * 1000);

  test('a page that answers with an error is refused before Lighthouse starts', async () => {
    const error = await lighthouseOn('/missing').catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toContain('status 404');
  }, 120 * 1000);

  test('two tests one after the other give the same measured items', async () => {
    const first = await lighthouseOn('/image', { audits: ['total-byte-weight', 'resource-summary'] });
    const second = await lighthouseOn('/image', { audits: ['total-byte-weight', 'resource-summary'] });
    expect(second.summary.audits['total-byte-weight'].numericValue).toBe(first.summary.audits['total-byte-weight'].numericValue);
    expect(second.summary.audits['resource-summary'].details).toEqual(first.summary.audits['resource-summary'].details);
  }, 180 * 1000);
});