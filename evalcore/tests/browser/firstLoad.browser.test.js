// Every scan is a "first load". Lighthouse warns that stored data (for example IndexedDB) can change the loading
// time of a page. EvalCore starts every scan with a new, empty browser profile, so nothing from an earlier scan of the
// same website (storage, cookies, cache) can change a measurement. This test proves it with a real Chrome.
// Run it with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

let site;
let SITE;
const reports = [];
let staticHits = 0;

// The page reports what it finds when it loads, and then stores something in every place.
const PAGE = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>First load</title></head><body><main><h1>First load</h1><p>Some text.</p></main>
<script src="/static.js"></script>
<script>
(async () => {
  const found = {
    local: localStorage.getItem('seen'),
    session: sessionStorage.getItem('seen'),
    cookie: document.cookie,
    databases: indexedDB.databases ? (await indexedDB.databases()).map((d) => d.name) : [],
  };
  await fetch('/report?data=' + encodeURIComponent(JSON.stringify(found)));
  localStorage.setItem('seen', '1');
  sessionStorage.setItem('seen', '1');
  document.cookie = 'seen=1; path=/';
  await new Promise((resolve) => { const open = indexedDB.open('evalcore-first-load', 1); open.onupgradeneeded = () => open.result.createObjectStore('x'); open.onsuccess = resolve; open.onerror = resolve; });
  document.title = 'stored';
})();
</script></body></html>`;

beforeAll(async () => {
  site = await startServer((req, res) => {
    if (req.url.startsWith('/report')) {
      reports.push(JSON.parse(new URL(req.url, 'http://x').searchParams.get('data')));
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      return res.end('ok');
    }
    if (req.url === '/static.js') {
      staticHits += 1;
      // A file that the browser may keep for an hour. A second scan must still ask for it again.
      res.writeHead(200, { 'Content-Type': 'application/javascript', 'Cache-Control': 'public, max-age=3600' });
      return res.end('window.staticLoaded = true;');
    }
    if (req.url === '/') {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(PAGE);
    }
    res.writeHead(404);
    return res.end('missing');
  });
  SITE = `http://site.test:${site.port}/`;
});

afterAll(() => site.close());

const waitFor = async (condition, ms = 8000) => {
  const started = Date.now();
  while (!condition() && Date.now() - started < ms) await new Promise((resolve) => setTimeout(resolve, 50));
};

const EMPTY = { local: null, session: null, cookie: '', databases: [] };

describe('every scan starts from an empty browser', () => {
  test('control: inside one scan, a second load of the page finds what the first load stored (so the test page really stores)', async () => {
    reports.length = 0;
    await withSafePage(SITE, async ({ page }) => {
      await waitFor(() => reports.length >= 1);
      await page.waitForFunction(() => document.title === 'stored', { timeout: 8000 });
      await page.reload({ waitUntil: 'load' });
      await waitFor(() => reports.length >= 2);
    }, { proxy: testProxy([site.port]), totalTimeoutMs: 60000 });
    expect(reports[0]).toEqual(EMPTY);
    expect(reports[1]).toMatchObject({ local: '1', session: '1', cookie: 'seen=1' });
    expect(reports[1].databases).toContain('evalcore-first-load');
  }, 90000);

  test('a later scan of the same website finds no storage, no cookie and no database, and loads the files again', async () => {
    const before = chromeFolders().length;
    reports.length = 0;
    staticHits = 0;
    for (let i = 0; i < 2; i += 1) {
      await withSafePage(SITE, async ({ page }) => {
        await waitFor(() => reports.length >= i + 1);
        await page.waitForFunction(() => document.title === 'stored', { timeout: 8000 });
      }, { proxy: testProxy([site.port]), totalTimeoutMs: 60000 });
    }
    expect(reports).toEqual([EMPTY, EMPTY]);
    expect(staticHits).toBe(2);
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 120000);
});
