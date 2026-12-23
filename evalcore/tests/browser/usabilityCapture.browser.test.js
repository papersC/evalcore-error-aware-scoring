// Tests of the screenshot and fact capture with a real Chrome. The pages are on this computer.
// Run them with: npm run test:browser
const { captureUsability, CAPTURE } = require('../../src/browser/usabilityCapture');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

let site;
let SITE;

const doc = (body, head = '') => `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Usability test</title><meta name="viewport" content="width=device-width,initial-scale=1">${head}</head><body style="margin:0">${body}</body></html>`;
const LONG = '<p style="font-family:sans-serif">Some readable text that makes the page long enough to look like a real page.</p>'.repeat(30);

const PAGES = {
  '/plain': doc(`<header><nav><a href="/a" aria-current="page">Home</a> <a href="/b">Services</a></nav></header><main><h1>Welcome</h1><a class="btn" href="/book" style="display:inline-block;padding:12px 20px;background:#036;color:#fff">Book a visit</a>${LONG}</main>`),
  '/form': doc(`<main><h1>Booking</h1><form action="/send" method="post">
    <label for="n">Name</label><input id="n" name="n" required>
    <label>Email <input type="email" name="e" required autocomplete="email"></label>
    <input name="u" placeholder="No label here">
    <input type="date" name="d" required min="2026-01-01">
    <button type="submit">Send booking</button></form>${LONG}</main>`),
  '/slider': doc(`<main><h1>Home</h1>
    <div class="carousel" data-ride="carousel" style="width:600px;height:200px;background:#ddd">
      <div class="carousel-item">One</div><div class="carousel-item">Two</div><div class="carousel-item">Three</div>
      <button class="carousel-control-prev" aria-label="Previous">&lt;</button><button class="carousel-control-next" aria-label="Next">&gt;</button>
    </div>${LONG}</main>`),
  '/slider-pause': doc(`<main><h1>Home</h1>
    <div class="swiper" data-autoplay="true" style="width:600px;height:200px;background:#ddd">
      <div class="swiper-slide">One</div><div class="swiper-slide">Two</div>
      <button aria-label="Pause slideshow">||</button>
    </div>${LONG}</main>`),
  '/nested-slider': doc('<main><h1>Home</h1><div class="slider-wrap" style="width:600px;height:200px"><div class="slider" style="width:600px;height:200px"><div class="slide">a</div><div class="slide">b</div></div></div></main>'),
  '/hidden-things': doc('<main><h1>Hi</h1><form style="display:none"><input name="x"></form><div class="carousel" style="display:none"><div class="carousel-item">1</div><div class="carousel-item">2</div></div><p>Visible text on the page.</p></main>'),
  '/empty': doc(''),
  '/huge': doc(`<main><h1>Huge</h1>${'<p style="font-family:sans-serif;margin:30px">A line of text on a very long page.</p>'.repeat(300)}</main>`),
};

beforeAll(async () => {
  site = await startServer((req, res) => {
    if (!PAGES[req.url]) {
      res.writeHead(404);
      return res.end('missing');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(PAGES[req.url]);
  });
  SITE = `http://site.test:${site.port}`;
});

afterAll(() => site.close());

const capture = (path, extra = {}) => captureUsability(new URL(`${SITE}${path}`), { pageOptions: { proxy: testProxy([site.port]) }, ...extra });
const pngOrJpeg = (data) => Buffer.from(data, 'base64').subarray(0, 3).toString('hex') === 'ffd8ff';

describe('the pictures', () => {
  test('gives three real JPEG pictures with labels, and the final address', async () => {
    const before = chromeFolders().length;
    const result = await capture('/plain');
    expect(result.ok).toBe(true);
    expect(result.finalUrl).toBe(`${SITE}/plain`);
    expect(result.images.map((image) => image.label)).toEqual(['desktop-first-screen', 'desktop-full-page', 'mobile-first-screen']);
    for (const image of result.images) {
      expect(image.mimeType).toBe('image/jpeg');
      expect(pngOrJpeg(image.data)).toBe(true);
      expect(image.bytes).toBeGreaterThan(500);
      expect(image.bytes).toBeLessThanOrEqual(CAPTURE.maxImageBytes);
      expect(image.description.length).toBeGreaterThan(10);
    }
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 90000);

  test('the pictures have the sizes of a desktop and of a phone', async () => {
    const result = await capture('/plain');
    const size = (image) => {
      // The size of a JPEG is in its "start of frame" marker.
      const bytes = Buffer.from(image.data, 'base64');
      for (let i = 2; i < bytes.length - 9; ) {
        if (bytes[i] !== 0xff) { i += 1; continue; }
        const marker = bytes[i + 1];
        if (marker >= 0xc0 && marker <= 0xc3) return { height: bytes.readUInt16BE(i + 5), width: bytes.readUInt16BE(i + 7) };
        i += 2 + bytes.readUInt16BE(i + 2);
      }
      return null;
    };
    const [first, full, mobile] = result.images.map(size);
    expect(first).toEqual({ width: 1366, height: 768 });
    expect(full.width).toBe(1366);
    expect(full.height).toBeGreaterThan(768);
    expect(mobile).toEqual({ width: 390, height: 844 });
  }, 90000);

  test('a very long page is cut at the maximum height, and the facts say so', async () => {
    const result = await capture('/huge');
    expect(result.ok).toBe(true);
    expect(result.facts.truncated).toBe(true);
    expect(result.facts.page.height).toBeGreaterThan(CAPTURE.fullPageMaxHeight);
  }, 90000);

  test('a page without content gives a clear message and no pictures', async () => {
    const result = await capture('/empty');
    expect(result).toMatchObject({ ok: false, reason: 'empty' });
    expect(result.images).toBeUndefined();
  }, 90000);
});

describe('the facts', () => {
  test('a plain page has no forms and no sliders, and shows its navigation and button', async () => {
    const { facts } = await capture('/plain');
    expect(facts.forms.count).toBe(0);
    expect(facts.sliders.count).toBe(0);
    expect(facts.navigation).toMatchObject({ navElements: 1, h1: 1, currentMarked: 1 });
    expect(facts.navigation.buttonsInFirstScreen).toBeGreaterThanOrEqual(1);
  }, 90000);

  test('a form is counted with its fields, labels, required fields and submit button', async () => {
    const { facts } = await capture('/form');
    expect(facts.forms).toMatchObject({ count: 1, fields: 4, labelled: 2, required: 3, typed: 2, submitButtons: 1, hasDateField: true, withAutocomplete: 1 });
    expect(facts.forms.withPattern).toBeGreaterThanOrEqual(1);
  }, 90000);

  test('a slider without a pause control is found, with its arrows', async () => {
    const { facts } = await capture('/slider');
    expect(facts.sliders).toMatchObject({ count: 1, withPauseControl: 0, withArrows: 1 });
    expect(facts.sliders.withAutoplayHint).toBe(1);
  }, 90000);

  test('a slider with a pause control is found with it', async () => {
    const { facts } = await capture('/slider-pause');
    expect(facts.sliders).toMatchObject({ count: 1, withPauseControl: 1, withAutoplayHint: 1 });
  }, 90000);

  test('a slider inside another slider-like element is counted once', async () => {
    const { facts } = await capture('/nested-slider');
    expect(facts.sliders.count).toBe(1);
  }, 90000);

  test('hidden forms and hidden sliders are not counted', async () => {
    const { facts } = await capture('/hidden-things');
    expect(facts.forms.count).toBe(0);
    expect(facts.sliders.count).toBe(0);
  }, 90000);

  test('the facts hold only numbers and yes/no values, never text of the page', async () => {
    const { facts } = await capture('/form');
    const walk = (value) => (value && typeof value === 'object' ? Object.values(value).every(walk) : typeof value === 'number' || typeof value === 'boolean');
    expect(walk(facts)).toBe(true);
    expect(JSON.stringify(facts)).not.toContain('Booking');
  }, 90000);
});

describe('problems', () => {
  test('a page that does not exist gives a message and never throws', async () => {
    const result = await capture('/nothing-here');
    expect(result.ok).toBe(false);
    expect(typeof result.message).toBe('string');
  }, 90000);

  test('an address that is not allowed is refused with the normal message', async () => {
    const result = await captureUsability(new URL('http://127.0.0.1:9/'), { pageOptions: { totalTimeoutMs: 30000 } });
    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/not allowed|could not/i);
  }, 90000);

  test('a failing browser gives the safe message', async () => {
    const result = await captureUsability(new URL(`${SITE}/plain`), { withPage: async () => { throw new Error('secret detail'); } });
    expect(result).toEqual({ ok: false, reason: 'error', message: 'The screenshots of this page could not be taken.' });
  });
});
