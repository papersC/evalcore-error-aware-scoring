// Tests of the mobile layout test (A14) with a real Chrome. The pages are on this computer.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { runMobileLayout, MESSAGES } = require('../../src/browser/mobileLayout');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

let site;
let SITE;

const VP = '<meta name="viewport" content="width=device-width,initial-scale=1">';
const doc = (head, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Mobile test</title>${head}</head><body>${body}</body></html>`;
const GOOD_BODY = '<main><h1>Hello</h1><p style="font-size:16px">Some readable text for a phone, long enough to count as real content on the page.</p><button style="display:block;width:200px;height:48px;margin:8px">Buy</button></main>';

beforeAll(async () => {
  site = await startServer((req, res) => {
    const pages = {
      '/good': doc(VP, `${GOOD_BODY}<p>An <a href="/x">inline link</a> inside a sentence is fine.</p>`),
      '/tiny': doc(VP, `<main><p>${'tiny text '.repeat(40)}</p><button style="width:20px;height:20px">x</button><button style="width:20px;height:20px;margin-top:2px">y</button></main><style>p{font-size:9px}</style>`),
      '/spaced': doc(VP, '<main><p>Some text that is readable on the phone screen.</p><button style="width:20px;height:20px;margin:40px">x</button></main>'),
      '/checkbox': doc(VP, '<main><p>Some text that is readable on the phone screen.</p><input type="checkbox"><input type="checkbox"><input type="radio"><select><option>One</option></select></main>'),
      '/hidden': doc(VP, '<main><p>Some text that is readable on the phone screen.</p><button style="display:none;width:5px;height:5px">x</button><button style="visibility:hidden;width:5px;height:5px">y</button></main>'),
      '/offcanvas': doc(VP, '<main><p>Some text that is readable on the phone screen.</p></main><div style="position:fixed;left:-2000px;top:0"><button style="width:10px;height:10px">m</button><button style="width:10px;height:10px">n</button></div>'),
      '/noviewport': doc('', '<main><p>Hello world, this is a page without a viewport tag at all.</p></main>'),
      '/zoomoff': doc('<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no">', GOOD_BODY),
      '/wide': doc(VP, '<main><p>x</p><div style="width:900px;height:30px;background:#ccc">wide box</div></main>'),
      '/clipped': doc(VP, '<main><div style="overflow-x:auto;width:100%"><div style="width:900px;height:30px;background:#ccc">scroll box</div></div><p>text text text text</p></main>'),
      '/bodyhidden': doc(VP, '<main style="overflow-x:hidden"><div style="width:900px;height:30px;background:#ccc">cut</div></main><style>body{overflow-x:hidden}</style>'),
      '/responsive': doc(`${VP}<style>.b{width:900px;height:30px;background:#ccc}@media(max-width:800px){.b{width:100%}}</style>`, '<main><div class="b">resp</div><p>text text text text</p></main>'),
      '/empty': doc('', ''),
      '/hung': doc(VP, `${GOOD_BODY}<script>setTimeout(()=>{const t=Date.now();while(Date.now()-t<60000){}},1500)</script>`),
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

afterAll(() => site.close());

const measure = (path, limits) =>
  withSafePage(new URL(`${SITE}${path}`), ({ page }) => runMobileLayout(page, `${SITE}${path}`, limits ? { limits } : {}), { proxy: testProxy([site.port]), totalTimeoutMs: 60000 });

const failed = (result) => Object.entries(result.checks).filter(([, check]) => !check.passed).map(([name]) => name);

describe('the mobile layout test on real pages', () => {
  test('a good page passes all five checks', async () => {
    const before = chromeFolders().length;
    const result = await measure('/good');
    expect(result).toMatchObject({ measured: true, passed: 5, total: 5 });
    expect(result.widths.map((w) => w.width)).toEqual([320, 412, 768]);
    expect(result.widths.every((w) => !w.scrollsSideways)).toBe(true);
    expect(result.tap.violations).toBe(0);
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 90000);

  test('the layout width is the width of the phone, not 980', async () => {
    const result = await measure('/good');
    expect(result.widths.map((w) => w.layoutWidth)).toEqual([320, 412, 768]);
  }, 90000);

  test('buttons that are too small fail the tap check, and small text fails the text check', async () => {
    const result = await measure('/tiny');
    expect(failed(result).sort()).toEqual(['tap', 'text']);
    expect(result.tap.violations).toBeGreaterThanOrEqual(2);
    expect(result.tap.examples[0]).toMatchObject({ tag: 'button' });
    expect(result.text.smallCharacters / result.text.characters).toBeGreaterThan(0.4);
  }, 90000);

  test('a small button with enough space around it is allowed', async () => {
    const result = await measure('/spaced');
    expect(result.checks.tap.passed).toBe(true);
    expect(result.tap.exempt.spacing).toBeGreaterThanOrEqual(1);
  }, 90000);

  test('a link inside a sentence is allowed', async () => {
    const result = await measure('/good');
    expect(result.tap.exempt.inline).toBeGreaterThanOrEqual(1);
  }, 90000);

  test('a native checkbox and select (drawn by the browser) are allowed', async () => {
    const result = await measure('/checkbox');
    expect(result.checks.tap.passed).toBe(true);
  }, 90000);

  test('hidden elements and elements outside the screen are not counted', async () => {
    for (const path of ['/hidden', '/offcanvas']) {
      const result = await measure(path);
      expect(result.checks.tap.passed).toBe(true);
    }
  }, 120000);

  test('no viewport tag fails only the viewport check', async () => {
    const result = await measure('/noviewport');
    expect(failed(result)).toEqual(['viewport']);
    expect(result.viewport).toMatchObject({ present: false });
  }, 90000);

  test('zooming switched off fails only the zoom check', async () => {
    const result = await measure('/zoomoff');
    expect(failed(result)).toEqual(['zoom']);
  }, 90000);

  test('a page that is wider than the screen makes the visitor scroll sideways, and the wide element is named', async () => {
    const result = await measure('/wide');
    expect(result.checks.reflow.passed).toBe(false);
    expect(result.checks.reflow.widthsWithSidewaysScrolling).toEqual(expect.arrayContaining([320, 412]));
    const at320 = result.widths.find((w) => w.width === 320);
    expect(at320.culprits.length).toBeGreaterThanOrEqual(1);
    expect(at320.culprits[0]).toMatchObject({ tag: 'div', label: 'wide box' });
  }, 90000);

  test('a wide part inside its own scrolling box is not a problem for the page', async () => {
    const result = await measure('/clipped');
    expect(result.checks.reflow.passed).toBe(true);
  }, 90000);

  test('a page that cuts the extra width off (overflow-x hidden) is recorded but is not a failure', async () => {
    const result = await measure('/bodyhidden');
    expect(result.checks.reflow.passed).toBe(true);
    expect(result.widths.find((w) => w.width === 320)).toMatchObject({ clipsSideways: true, scrollsSideways: false });
  }, 90000);

  test('a responsive page that is wide only on large screens passes at all three widths', async () => {
    const result = await measure('/responsive');
    expect(result.checks.reflow.passed).toBe(true);
  }, 90000);

  test('a page that shows nothing gives no value and is "not applicable"', async () => {
    const result = await measure('/empty');
    expect(result).toMatchObject({ measured: false, applicable: false, note: MESSAGES.noContent });
  }, 90000);

  test('a page that freezes is stopped by the time limit and the result says so', async () => {
    const started = Date.now();
    const result = await measure('/hung', { phaseMs: 6000 });
    expect(Date.now() - started).toBeLessThan(40000);
    expect(result.measured === false || result.passed >= 0).toBe(true);
    if (result.measured === false) expect(['stalled', 'error']).toContain(result.stopped);
  }, 90000);

  test('the result is small and can be saved as JSON', async () => {
    const result = await measure('/wide');
    const text = JSON.stringify(result);
    expect(JSON.parse(text)).toEqual(result);
    expect(text.length).toBeLessThan(20 * 1024);
  }, 90000);
});
