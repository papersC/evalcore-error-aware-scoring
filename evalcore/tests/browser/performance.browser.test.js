// Tests of the Performance module with a real Chrome, the real Lighthouse and the INP test.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createPerformanceModule, AUDITS_BY_CRITERION } = require('../../src/modules/performanceModule');
const { assertValidResults } = require('../../src/modules/moduleContract');
const { MESSAGES } = require('../../src/browser/lighthouseRunner');
const zlib = require('zlib');
const crypto = require('crypto');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

// A real PNG. With noise it cannot be compressed (about 3 bytes for every pixel), so its size is known.
function makePng(width, height, noise) {
  const rows = [];
  for (let y = 0; y < height; y += 1) rows.push(Buffer.concat([Buffer.from([0]), noise ? crypto.randomBytes(width * 3) : Buffer.alloc(width * 3, 120)]));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(4 + body.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, 4 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const BIG_PNG = makePng(1200, 800, true); // about 2.9 MB
const SMALL_PNG = makePng(100, 60, false);

let site;
let secret;
let SITE;
let performance;

const viewport = '<meta name="viewport" content="width=device-width,initial-scale=1">';
const page = (head, body) => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">${head}<title>Performance test</title></head><body>${body}</body></html>`;
const BUTTON = 'style="display:block;width:200px;height:48px;margin:8px"';
const busy = (ms) => `const t=performance.now();while(performance.now()-t<${ms}){}`;

beforeAll(async () => {
  // A second server on this computer. A page that asks for it must be refused by our proxy.
  secret = await startServer((req, res) => res.end('secret'));
  site = await startServer((req, res) => {
    const pages = {
      // Three fast buttons: the INP test has something to use.
      '/fast': page(viewport, `<main><h1>Hello</h1><p>Some text.</p><button id="a" ${BUTTON}>One</button><button id="b" ${BUTTON}>Two</button><button id="c" ${BUTTON}>Three</button></main><script>for (const id of ['a','b','c']) document.getElementById(id).onclick = () => document.body.append('x');</script>`),
      // Nothing that can be used.
      '/text': page(viewport, '<main><h1>Hello</h1><p>Only text, nothing to click.</p></main>'),
      // One slow button.
      '/buttons': page(viewport, `<main><h1>Buttons</h1><button id="a" ${BUTTON}>Fast button</button><button id="s" ${BUTTON}>Slow button</button></main><script>document.getElementById('a').onclick = () => document.body.append('x'); document.getElementById('s').onclick = () => { ${busy(300)} document.body.append('y'); };</script>`),
      // A button that freezes the page for longer than the limit of the INP test.
      '/frozen': page(viewport, `<main><h1>Frozen</h1><button id="f" ${BUTTON}>Freeze</button></main><script>document.getElementById('f').onclick = () => { ${busy(9000)} };</script>`),
      // One large picture that is shown small, one small picture, and pictures without a width and a height.
      '/images': page(viewport, '<main><h1>Pictures</h1><img src="/big.png" style="width:200px" alt="Big picture"><img src="/small.png" width="100" height="60" alt="Small picture"><img src="/small.png?again" alt="No size"></main>'),
      '/big.png': BIG_PNG,
      '/small.png': SMALL_PNG,
      '/empty': page('', ''),
      '/probe': page(viewport, `<main><h1>Probe</h1><img src="http://127.0.0.1:${secret.port}/secret.png" alt="x"></main>`),
    };
    if (!pages[req.url.split('?')[0]] && !pages[req.url]) {
      res.writeHead(404);
      return res.end('missing');
    }
    const isPicture = req.url.split('?')[0].endsWith('.png');
    res.writeHead(200, { 'Content-Type': isPicture ? 'image/png' : 'text/html' });
    return res.end(pages[req.url] || pages[req.url.split('?')[0]]);
  });
  SITE = `http://site.test:${site.port}`;
  // The real module. Only the address rules are special for the test (the name "site.test" points to this computer).
  // The options of the module (the longer time limit) are passed on, as in the real scan.
  // The real visitor data is pretended: the tests never use the network or a Google key.
  performance = createPerformanceModule({
    withPage: (url, work, options) => withSafePage(url, work, { proxy: testProxy([site.port]), ...options }),
    field: async () => ({ available: false, reason: 'no-key', message: 'No Google key is set (CRUX_API_KEY), so the real visitor data was not asked for.' }),
  });
});

afterAll(() => {
  site.close();
  secret.close();
});

async function scan(path) {
  const url = new URL(`${SITE}${path}`);
  return performance.run({ scanId: 's', startUrl: url, finalUrl: url });
}

describe('the Performance module on real pages', () => {
  test('a normal page gives measured results for A11 to A13, and the audits of each criterion', async () => {
    const before = chromeFolders().length;
    const results = await scan('/fast');
    expect(() => assertValidResults(performance, results)).not.toThrow();
    expect(results.map((r) => r.criterionCode)).toEqual(['A11', 'A12', 'A13', 'A14', 'A15']);
    for (const result of results) {
      expect(result.details).toMatchObject({ source: { A13: 'event-timing', A14: 'mobile-layout' }[result.criterionCode] || 'lighthouse', measured: true });
      if (result.criterionCode === 'A13' || result.criterionCode === 'A14') continue;
      expect(result.details).toMatchObject({ missing: [], failedAudits: [] });
      expect(result.details.run).toMatchObject({ formFactor: 'mobile', throttling: 'simulate' });
      expect(result.details.run.lighthouseVersion).toMatch(/^\d+\.\d+\.\d+/);
      expect(result.details.run.timing.totalMs).toBeGreaterThan(0);
    }
    const byCode = Object.fromEntries(results.map((r) => [r.criterionCode, r]));
    for (const code of Object.keys(AUDITS_BY_CRITERION)) expect(Object.keys(byCode[code].details.audits).sort()).toEqual([...AUDITS_BY_CRITERION[code]].sort());
    expect(byCode.A11.details.audits['largest-contentful-paint'].numericValue).toBeGreaterThan(0);
    // The measured values of A11 (seconds) and A12 (no unit).
    expect(byCode.A11.measuredValue).toBeGreaterThan(0);
    expect(byCode.A11.measuredValue).toBeLessThan(60);
    expect(byCode.A11.details.measurement).toMatchObject({ unit: 'seconds', applicable: true, formFactor: 'mobile' });
    expect(byCode.A12.measuredValue).toBeGreaterThanOrEqual(0);
    expect(byCode.A12.details.measurement).toMatchObject({ unit: 'score', applicable: true });
    // A13 is measured by our own INP test: a fast page has a low value, after one run (or a few).
    expect(byCode.A13.measuredValue).toBeGreaterThanOrEqual(16);
    expect(byCode.A13.measuredValue).toBeLessThan(500);
    expect(byCode.A13.details.measurement).toMatchObject({ unit: 'milliseconds', metric: 'inp', source: 'lab', applicable: true, formFactor: 'mobile', cpuSlowdown: 4 });
    expect(byCode.A13.details.inp.runCount).toBeGreaterThanOrEqual(1);
    expect(byCode.A13.details.inp.runCount).toBeLessThanOrEqual(3);
    expect(byCode.A13.details.inp.runs).toHaveLength(byCode.A13.details.inp.runCount);
    // A14 is measured by the mobile layout test: the number of checks that passed (0 to 5). A15 has no value yet.
    expect(byCode.A14.measuredValue).toBe(5);
    expect(byCode.A14.details).toMatchObject({ source: 'mobile-layout', measured: true });
    expect(byCode.A14.details.measurement).toMatchObject({ unit: 'checks', metric: 'mobile-layout', source: 'lab', applicable: true, passed: 5, total: 5 });
    // A15 is the size of the page in megabytes, with the facts about the images next to it.
    expect(byCode.A15.measuredValue).toBeGreaterThan(0);
    expect(byCode.A15.measuredValue).toBeLessThan(1);
    expect(byCode.A15.details.measurement).toMatchObject({ unit: 'megabytes', metric: 'total-byte-weight', applicable: true });
    expect(byCode.A15.details.measurement.images).toMatchObject({ bytes: 0, requests: 0 });
    // A11, A12 and A15 come from three Lighthouse runs on a freshly loaded page each time: the value is the middle one.
    for (const code of ['A11', 'A12', 'A15']) {
      const runs = byCode[code].details.measurement.runs;
      expect(runs).toMatchObject({ count: 3, failed: 0, stopped: 'complete' });
      // a new tab for every run: Lighthouse could build its insight audits in all three runs (with one shared tab, 4 of 10 runs lost them)
      expect(runs.insightsLostRuns).toBe(0);
      expect(runs.chosenRunLostInsights).toBe(false);
      expect(runs.values).toHaveLength(3);
      expect(runs.values.every((value) => typeof value === 'number')).toBe(true);
      expect(runs.values[runs.chosenRun - 1]).toBe(byCode[code].measuredValue);
      expect([...runs.values].sort((a, b) => a - b)[1]).toBe(byCode[code].measuredValue);
    }
    expect(byCode.A12.details.audits['cumulative-layout-shift'].numericValue).toBeGreaterThanOrEqual(0);
    expect(byCode.A13.details.audits['total-blocking-time'].numericValue).toBeGreaterThanOrEqual(0);
    expect(byCode.A14.details.audits['viewport-insight']).toBeDefined();
    expect(byCode.A15.details.audits['total-byte-weight'].numericValue).toBeGreaterThan(100);
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 300 * 1000);

  test('a page with a large picture that is shown small: A15 is the size of the page and names the savings', async () => {
    const results = await scan('/images');
    const a15 = results[4];
    expect(a15.details).toMatchObject({ source: 'lighthouse', measured: true });
    // The large picture is about 2.9 MB, the small ones are tiny.
    expect(a15.measuredValue).toBeGreaterThan(2.5);
    expect(a15.measuredValue).toBeLessThan(3.5);
    const measurement = a15.details.measurement;
    expect(measurement.valueBytes).toBeGreaterThan(2500000);
    expect(measurement.images.bytes).toBeGreaterThan(2500000);
    expect(measurement.images.requests).toBeGreaterThanOrEqual(2);
    expect(measurement.images.shareOfPage).toBeGreaterThan(0.95);
    // A picture that is 1200 pixels wide and shown 200 pixels wide: almost everything can be saved.
    expect(measurement.images.possibleSavingBytes).toBeGreaterThan(2000000);
    expect(measurement.images.possibleSavingShareOfImages).toBeGreaterThan(0.7);
    expect(measurement.images.toImprove.count).toBeGreaterThanOrEqual(1);
    // The big picture and the picture without a size have no width and height.
    expect(measurement.images.withoutSize.count).toBeGreaterThanOrEqual(2);
    expect(JSON.stringify(a15)).not.toContain('secret');
  }, 300 * 1000);

  test('the results can be saved as JSON and are small', async () => {
    const results = await scan('/fast');
    const text = JSON.stringify(results);
    expect(JSON.parse(text)).toEqual(results);
    expect(text.length).toBeLessThan(100 * 1024);
  }, 300 * 1000);

  test('a page that shows nothing gives "could not be measured" for all five criteria, with a safe reason', async () => {
    const results = await scan('/empty');
    expect(results).toHaveLength(5);
    for (const result of results) {
      expect(result.details.measured).toBe(false);
      expect(result.measuredValue).toBeUndefined();
      // The INP test and the mobile layout test have their own reasons.
      if (result.criterionCode === 'A13') continue;
      if (result.criterionCode === 'A14') {
        expect(result.note).toBe(require('../../src/browser/mobileLayout').MESSAGES.noContent);
        continue;
      }
      expect(result.note).toBe(MESSAGES.noContent);
      expect(result.details).toMatchObject({ reason: MESSAGES.noContent });
    }
    expect(results[2].details.applicable).toBe(false);
    expect(results[3].details.applicable).toBe(false);
  }, 300 * 1000);

  test('a page with a slow button: A13 is the time of that button, from up to three runs, and the button is named', async () => {
    const results = await scan('/buttons');
    const a13 = results[2];
    expect(a13.measuredValue).toBeGreaterThanOrEqual(300);
    expect(a13.measuredValue).toBeLessThan(2000);
    expect(a13.details.measurement.runsMs.length).toBe(a13.details.inp.runCount);
    expect(a13.details.inp.runCount).toBeGreaterThanOrEqual(2);
    expect(a13.details.inp.slowest[0]).toMatchObject({ label: 'Slow button', kind: 'button' });
    expect(a13.details.measurement.lowerBound).toBe(false);
    for (const result of results.filter((r) => !['A13', 'A14'].includes(r.criterionCode))) expect(result.details.source).toBe('lighthouse');
    expect(results[0].measuredValue).toBeGreaterThan(0);
  }, 300 * 1000);

  test('a page with nothing to use: A13 is "not applicable", and the Lighthouse criteria are measured', async () => {
    const results = await scan('/text');
    expect(results[2].measuredValue).toBeUndefined();
    expect(results[2].details).toMatchObject({ source: 'event-timing', measured: false, applicable: false });
    expect(results[2].note).toBe('The page has no buttons, links or fields that can be used safely, so the INP could not be measured.');
    for (const index of [0, 1, 3, 4]) expect(results[index].details.measured).toBe(true);
    expect(results[3].measuredValue).toBeGreaterThanOrEqual(0);
  }, 300 * 1000);

  test('a page that freezes on a tap: A13 is 5000 ms "or more", the other criteria keep their values, and the scan ends', async () => {
    const before = chromeFolders().length;
    const started = Date.now();
    const results = await scan('/frozen');
    expect(results[2].measuredValue).toBe(5000);
    expect(results[2].details.measurement.lowerBound).toBe(true);
    expect(results[2].details.inp).toMatchObject({ runCount: 1, stopped: 'hung' });
    expect(results[2].note).toContain('5000 ms or more');
    expect(results[0].measuredValue).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(170 * 1000);
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 200 * 1000);

  test('a page that answers with an error gives "could not be measured" for all five criteria', async () => {
    const results = await scan('/missing');
    expect(results).toHaveLength(5);
    expect(results.every((r) => r.details.measured === false && r.note.includes('status 404'))).toBe(true);
  }, 300 * 1000);

  test('the proxy still refuses an internal address while the module runs', async () => {
    const results = await scan('/probe');
    // The page has nothing to click, so A13 is "not applicable"; the other four criteria are measured.
    expect(results.filter((r) => r.criterionCode !== 'A13').every((r) => r.details.measured === true)).toBe(true);
    expect(results[2].details).toMatchObject({ measured: false, applicable: false });
    expect(secret.hits).toEqual([]);
  }, 300 * 1000);
});
