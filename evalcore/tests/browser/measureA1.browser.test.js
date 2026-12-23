// Tests of the A1 measurement (alternative text for images) with a real Chrome.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createAccessibilityModule } = require('../../src/modules/accessibilityModule');
const { startServer, testProxy, DOT, htmlPage } = require('./browserHelpers');

let site;
let accessibility;
let SITE;

const IMG = (attributes = '') => `<img src="${DOT}" ${attributes}>`;
const PAGES = {
  // 4 images: described, decorative (alt=""), decorative (role), and one with no alt at all.
  '/mixed': IMG('alt="A small dot"') + IMG('alt=""') + IMG('role="presentation"') + IMG(),
  '/all': IMG('alt="A small dot"') + IMG('alt=""'),
  '/none': '<p>Only text on this page.</p>',
  // An alt that holds only a space does not describe anything.
  '/space': IMG('alt=" "') + IMG('alt="A small dot"'),
  // Other kinds of images: an image button, an svg with role img, a div with role img.
  '/kinds': `${IMG('alt="A small dot"')}<input type="image" src="${DOT}"><svg role="img" width="10" height="10"></svg><div role="img"></div>`,
  // Images that people cannot see are not counted.
  '/hidden': IMG('alt="A small dot"') + IMG('style="display:none"') + IMG('aria-hidden="true"'),
  // A picture made with CSS is not an image element.
  '/css': IMG('alt="A small dot"') + `<div style="background-image:url(${DOT});width:10px;height:10px"></div>`,
  // axe-core accepts aria-label and title as a text alternative.
  '/aria': IMG('aria-label="A small dot"') + IMG('title="A small dot"'),
  '/frame': `${IMG('alt="A small dot"')}<iframe title="inner" srcdoc="${htmlPage(IMG()).replace(/"/g, '&quot;')}"></iframe>`,
};

beforeAll(async () => {
  site = await startServer((req, res) => {
    const body = PAGES[req.url];
    if (!body) {
      res.writeHead(404);
      return res.end('missing');
    }
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(htmlPage(body));
  });
  SITE = `http://site.test:${site.port}`;
  const proxy = testProxy([site.port]);
  accessibility = createAccessibilityModule({ withPage: (url, work) => withSafePage(url, work, { proxy }) });
});

afterAll(() => site.close());

async function a1(path) {
  const url = new URL(`${SITE}${path}`);
  const results = await accessibility.run({ scanId: 's', startUrl: url, finalUrl: url });
  return results.find((result) => result.criterionCode === 'A1');
}

describe('A1 on real pages', () => {
  test('counts decorative images (empty alt, presentation role) as correct: 3 of 4 is 75', async () => {
    const result = await a1('/mixed');
    expect(result.measuredValue).toBe(75);
    expect(result.note).toBe('1 of 4 images has no alternative text.');
  });

  test('is 100 when every image is described or decorative', async () => {
    const result = await a1('/all');
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
  });

  test('has no value on a page without images', async () => {
    const result = await a1('/none');
    expect(result.measuredValue).toBeUndefined();
    expect(result.details.measurement.applicable).toBe(false);
    expect(result.note).toBe('The page has no images, so there is nothing to describe.');
  });

  test('an alt that holds only a space is a failure', async () => {
    expect((await a1('/space')).measuredValue).toBe(50);
  });

  test('image buttons, svg images and role img elements are counted', async () => {
    const result = await a1('/kinds');
    expect(result.details.measurement).toMatchObject({ total: 4, passed: 1, failed: 3 });
    expect(result.measuredValue).toBe(25);
  });

  test('hidden images are not counted', async () => {
    const result = await a1('/hidden');
    expect(result.details.measurement).toMatchObject({ total: 1, passed: 1, failed: 0 });
    expect(result.measuredValue).toBe(100);
  });

  test('CSS pictures are not counted', async () => {
    expect((await a1('/css')).details.measurement.total).toBe(1);
  });

  test('aria-label and title are accepted as a text alternative', async () => {
    expect((await a1('/aria')).measuredValue).toBe(100);
  });

  test('images inside a frame are counted', async () => {
    const result = await a1('/frame');
    expect(result.details.measurement).toMatchObject({ total: 2, passed: 1, failed: 1 });
    expect(result.measuredValue).toBe(50);
  });

  test('the evidence shows the element that has no alternative text', async () => {
    const result = await a1('/mixed');
    const [violation] = result.details.violations;
    expect(violation.id).toBe('image-alt');
    expect(violation.nodes[0].html).toContain('<img');
    expect(violation.nodes[0].target.length).toBeGreaterThan(0);
  });
});