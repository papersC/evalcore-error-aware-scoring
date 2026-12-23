// Tests of the A2 measurement (colour contrast) with a real Chrome.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createAccessibilityModule } = require('../../src/modules/accessibilityModule');
const { startServer, testProxy, DOT, htmlPage } = require('./browserHelpers');

let site;
let accessibility;
let SITE;

const text = (style, words = 'Some sample text') => `<p style="${style}">${words}</p>`;
const GOOD = text('color:#000000;background:#ffffff');
const OVER_IMAGE = `<div style="background-image:url(${DOT});width:300px;height:50px;color:#aaaaaa">Text over a picture</div>`;

const PAGES = {
  // The limit is 4.5 to 1: #767676 on white is 4.54, and #777777 on white is 4.48.
  '/limits': text('color:#767676;background:#ffffff') + text('color:#777777;background:#ffffff'),
  // Large text (24 px, or 19 px bold) only needs 3 to 1. #909090 on white is 3.19.
  '/large': text('color:#909090;background:#ffffff;font-size:24px') + text('color:#909090;background:#ffffff;font-size:19px;font-weight:bold') + text('color:#909090;background:#ffffff;font-size:16px'),
  // Text that people cannot see, and disabled buttons, are not counted.
  '/excluded': GOOD + text('color:#eeeeee;background:#ffffff;display:none') + '<button disabled style="color:#cccccc;background:#ffffff">Disabled</button>',
  // Text over a picture cannot be measured automatically.
  '/image': GOOD + OVER_IMAGE,
  '/onlyimage': OVER_IMAGE,
  '/nothing': '<div></div>',
  // Text far below the first screen is still checked.
  '/belowfold': GOOD + '<div style="height:3000px"></div>' + text('color:#aaaaaa;background:#ffffff'),
  '/opacity': GOOD + text('color:#000000;background:#ffffff;opacity:0.3'),
  '/inherited': '<div style="background:#000000"><p style="color:#ffffff">White text on a black parent</p></div>',
  '/many': Array.from({ length: 300 }, (_, i) => text(i % 3 === 0 ? 'color:#aaaaaa;background:#ffffff' : 'color:#000000;background:#ffffff', `Line ${i}`)).join(''),
  '/frame': GOOD + `<iframe title="inner" srcdoc="${htmlPage(text('color:#aaaaaa;background:#ffffff')).replace(/"/g, '&quot;')}"></iframe>`,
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

async function a2(path) {
  const url = new URL(`${SITE}${path}`);
  const results = await accessibility.run({ scanId: 's', startUrl: url, finalUrl: url });
  return results.find((result) => result.criterionCode === 'A2');
}

describe('A2 on real pages', () => {
  test('the limit is 4.5 to 1: 4.54 passes, 4.48 fails', async () => {
    const result = await a2('/limits');
    expect(result.details.measurement).toMatchObject({ total: 2, passed: 1, failed: 1 });
    expect(result.measuredValue).toBe(50);
    expect(result.note).toBe('1 of 2 text elements has too little contrast.');
  });

  test('large text only needs 3 to 1', async () => {
    const result = await a2('/large');
    expect(result.details.measurement).toMatchObject({ total: 3, passed: 2, failed: 1 });
    expect(result.measuredValue).toBe(66.66);
  });

  test('hidden text and disabled buttons are not counted', async () => {
    const result = await a2('/excluded');
    expect(result.details.measurement).toMatchObject({ total: 1, passed: 1, failed: 0 });
    expect(result.measuredValue).toBe(100);
  });

  test('text over a picture is named as not checked, and does not change the percentage', async () => {
    const result = await a2('/image');
    expect(result.measuredValue).toBe(100);
    expect(result.details.measurement.needsReview).toBe(1);
    expect(result.note).toBe('1 text element could not be checked automatically.');
  });

  test('a page where all text is over pictures has no value', async () => {
    const result = await a2('/onlyimage');
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('1 text element could not be checked automatically.');
  });

  test('a page without text has no value', async () => {
    const result = await a2('/nothing');
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('The page has no visible text to check.');
  });

  test('text far below the first screen is checked', async () => {
    const result = await a2('/belowfold');
    expect(result.details.measurement).toMatchObject({ total: 2, passed: 1, failed: 1 });
  });

  test('faded text (opacity) is measured as people see it', async () => {
    const result = await a2('/opacity');
    expect(result.details.measurement).toMatchObject({ total: 2, passed: 1, failed: 1 });
  });

  test('the colour of a parent element is used for the background', async () => {
    const result = await a2('/inherited');
    expect(result.measuredValue).toBe(100);
  });

  test('text inside a frame is checked', async () => {
    const result = await a2('/frame');
    expect(result.details.measurement).toMatchObject({ total: 2, passed: 1, failed: 1 });
  });

  test('300 text elements: the count is exact and the evidence is limited to 10', async () => {
    const result = await a2('/many');
    expect(result.details.measurement).toMatchObject({ total: 300, passed: 200, failed: 100 });
    expect(result.measuredValue).toBe(66.66);
    expect(result.details.violations[0].nodes).toHaveLength(10);
  });

  test('the evidence tells the contrast of a failed element', async () => {
    const result = await a2('/limits');
    const [violation] = result.details.violations;
    expect(violation.id).toBe('color-contrast');
    expect(violation.nodes[0].html).toContain('<p');
    expect(violation.nodes[0].summary.toLowerCase()).toContain('contrast');
  });
});