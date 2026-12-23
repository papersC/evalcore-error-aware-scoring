// Tests of the A4 measurement (language attributes, Arabic text) with a real Chrome.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createAccessibilityModule } = require('../../src/modules/accessibilityModule');
const { scanLanguage } = require('../../src/browser/languageScan');
const { measureLanguage } = require('../../src/modules/languageMeasure');
const { startServer, testProxy } = require('./browserHelpers');

let site;
let accessibility;
let SITE;

const AR = 'هذا نص عربي كامل';
const EN = 'This is English text';

// Every page: the lang attribute of <html> and the body.
const PAGES = {
  '/english': [' lang="en"', `<p>${EN}</p>`],
  '/arabic-good': [' lang="ar" dir="rtl"', `<p>${AR}</p>`],
  '/arabic-ltr': [' lang="ar"', `<p>${AR}</p>`],
  '/arabic-in-english': [' lang="en"', `<p dir="rtl">${AR}</p>`],
  '/english-in-arabic': [' lang="ar" dir="rtl"', `<p>${EN}</p>`],
  '/nolang-arabic': ['', `<p dir="rtl">${AR}</p>`],
  '/badlang': [' lang="zz-invalid-code"', `<p>${EN}</p>`],
  '/partlang': [' lang="en"', `<p lang="ar" dir="rtl">${AR}</p><p>${EN}</p>`],
  '/badelement': [' lang="en"', `<p lang="xx-bogus">${EN}</p>`],
  '/hidden': [' lang="en"', `<p>${EN}</p><p style="display:none">${AR}</p><script>var s = "${AR}";</script><style>/* ${AR} */</style>`],
  '/autodir': [' lang="ar"', `<p dir="auto">${AR}</p>`],
  '/shadow': [' lang="en"', `<div id="h"></div><script>document.getElementById('h').attachShadow({mode:'open'}).innerHTML='<p>${AR}</p>';</script>`],
  '/short': [' lang="ar" dir="rtl"', '<p>١٢٣ ٤٥٦</p><p lang="ar">Hello</p>'],
  // A brand name (one Latin word) in an Arabic page is not counted. A Latin phrase of two words is.
  '/brandname': [' lang="ar" dir="rtl"', `<p>${AR}</p><p>reCAPTCHA</p><p>Navigation menu</p>`],
  '/many': [' lang="en"', Array.from({ length: 300 }, () => '<p>abcdefg</p>').join('')],
  '/manyarabic': [' lang="en"', Array.from({ length: 30 }, () => `<p>${AR}</p>`).join('')],
};

beforeAll(async () => {
  site = await startServer((req, res) => {
    const page = PAGES[req.url];
    if (!page) {
      res.writeHead(404);
      return res.end('missing');
    }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(`<!DOCTYPE html><html${page[0]}><head><meta charset="utf-8"><title>Language test</title></head><body><main>${page[1]}</main></body></html>`);
  });
  SITE = `http://site.test:${site.port}`;
  const proxy = testProxy([site.port]);
  accessibility = createAccessibilityModule({ withPage: (url, work) => withSafePage(url, work, { proxy }) });
});

afterAll(() => site.close());

async function a4(path) {
  const url = new URL(`${SITE}${path}`);
  const results = await accessibility.run({ scanId: 's', startUrl: url, finalUrl: url });
  return results.find((result) => result.criterionCode === 'A4');
}

describe('A4 on real pages', () => {
  test('an English page with lang="en" gives 100 and no note', async () => {
    const result = await a4('/english');
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
    expect(result.details.languageScan).toEqual({ measured: true });
    expect(result.details.measurement.text).toMatchObject({ scanned: true, arabicBlocks: 0, latinBlocks: 1 });
  });

  test('an Arabic page with lang="ar" and dir="rtl" gives 100', async () => {
    const result = await a4('/arabic-good');
    expect(result.measuredValue).toBe(100);
    expect(result.details.measurement.text).toMatchObject({ arabicBlocks: 1 });
    expect(result.details.measurement.text.arabicDirection).toEqual({ checked: 1, failed: 0 });
  });

  test('Arabic text shown from left to right fails the direction check', async () => {
    const result = await a4('/arabic-ltr');
    expect(result.measuredValue).toBe(75);
    expect(result.note).toBe('1 of 1 Arabic text block is not shown from right to left.');
    expect(result.details.evidence.arabicNotRightToLeft).toHaveLength(1);
    expect(result.details.evidence.arabicNotRightToLeft[0]).toMatchObject({ tag: 'p', direction: 'ltr' });
  });

  test('Arabic text on a page with lang="en" fails the language check', async () => {
    const result = await a4('/arabic-in-english');
    expect(result.measuredValue).toBe(75);
    expect(result.note).toBe('1 of 1 Arabic text block is not marked with an Arabic language (lang).');
    expect(result.details.evidence.arabicWithoutArabicLanguage[0]).toMatchObject({ tag: 'p', lang: 'en' });
  });

  test('English text on a page with lang="ar" fails the language check', async () => {
    const result = await a4('/english-in-arabic');
    expect(result.measuredValue).toBe(66.66);
    expect(result.note).toBe('1 of 1 Latin text block is marked with an Arabic language.');
    expect(result.details.evidence.latinMarkedArabic).toHaveLength(1);
  });

  test('a page without lang is counted once, not once for each text block', async () => {
    const result = await a4('/nolang-arabic');
    expect(result.details.measurement.axe).toMatchObject({ failed: 1 });
    expect(result.details.measurement.text.arabicLanguage).toEqual({ checked: 0, failed: 0 });
    expect(result.measuredValue).toBe(50);
    expect(result.note).toBe('The page has no language attribute (lang).');
  });

  test('a language code that does not exist fails and is named', async () => {
    const result = await a4('/badlang');
    expect(result.note).toBe('The language code of the page is not valid.');
    expect(result.measuredValue).toBeLessThan(100);
  });

  test('a part of the page in another language, marked correctly, passes', async () => {
    const result = await a4('/partlang');
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
  });

  test('an invalid lang attribute on an element fails', async () => {
    const result = await a4('/badelement');
    expect(result.note).toBe('1 element has an invalid lang attribute.');
    expect(result.measuredValue).toBeLessThan(100);
  });

  test('hidden text, scripts and styles are not read', async () => {
    const result = await a4('/hidden');
    expect(result.details.measurement.text.arabicBlocks).toBe(0);
    expect(result.measuredValue).toBe(100);
  });

  test('dir="auto" counts as right to left for Arabic text', async () => {
    const result = await a4('/autodir');
    expect(result.measuredValue).toBe(100);
  });

  test('Arabic text inside a shadow tree is read and uses the lang of its host', async () => {
    const result = await a4('/shadow');
    expect(result.details.measurement.text.arabicBlocks).toBe(1);
    expect(result.note).toContain('1 of 1 Arabic text block is not marked with an Arabic language (lang).');
  });

  test('numbers and very short Latin text are not counted as text blocks', async () => {
    const result = await a4('/short');
    expect(result.details.measurement.text).toMatchObject({ arabicBlocks: 0, latinBlocks: 0 });
    expect(result.measuredValue).toBe(100);
  });

  test('one Latin word (a brand or technical name) on an Arabic page is not counted, a Latin phrase is', async () => {
    const result = await a4('/brandname');
    expect(result.details.measurement.text).toMatchObject({ latinBlocks: 1, latinLanguage: { checked: 1, failed: 1 } });
    expect(result.details.evidence.latinMarkedArabic).toHaveLength(1);
    expect(result.details.evidence.latinMarkedArabic[0].text).toContain('Navigation menu');
  });

  test('many problems give a small result: the counts are complete, the examples are limited to ten', async () => {
    const result = await a4('/manyarabic');
    expect(result.details.measurement.text.arabicLanguage).toEqual({ checked: 30, failed: 30 });
    expect(result.details.evidence.arabicWithoutArabicLanguage).toHaveLength(10);
    expect(JSON.stringify(result).length).toBeLessThan(100 * 1024);
  });

  test('a page with more text than the limit is checked in part, and the note says so', async () => {
    // The limit is made small for this test. The real limit is 20000 text nodes.
    const scan = await withSafePage(`${SITE}/many`, ({ page }) => scanLanguage(page, { limits: { maxTextNodes: 100 } }), { proxy: testProxy([site.port]) });
    expect(scan.truncated).toBe(true);
    expect(scan.latin.blocks).toBeLessThanOrEqual(100);
    const result = measureLanguage({ counts: { failed: 0, needsReview: 0, passed: 2 }, scan });
    expect(result.measurement.text.truncated).toBe(true);
    expect(result.note).toBe('The page has a lot of text, so only the first part was checked.');
  });

  test('a scan that cannot run gives a safe message, not a program error', async () => {
    await expect(scanLanguage({ evaluate: async () => { throw new Error('page crashed'); } })).rejects.toThrow('The language check could not run on this page.');
  });
});