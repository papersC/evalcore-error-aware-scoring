// Tests of the A5 measurement (labels of buttons, links and form fields) with a real Chrome.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createAccessibilityModule } = require('../../src/modules/accessibilityModule');
const { startServer, testProxy, DOT, htmlPage } = require('./browserHelpers');

let site;
let accessibility;
let SITE;

const PAGES = {
  '/good': '<label for="a">Name</label><input id="a"><button>Send</button><a href="/x">Home</a><select aria-label="Choice"><option>1</option></select>',
  // An input, a button, a link and a select, all without a name.
  '/bad': '<input id="a"><button></button><a href="/x"></a><select><option>1</option></select>',
  '/arialabel': '<input aria-label="Search"><button aria-label="Close"></button>',
  '/title': '<input title="Search here"><a href="/x" title="Home page"></a>',
  '/imglink': `<a href="/x"><img src="${DOT}" alt="Home"></a><a href="/y"><img src="${DOT}"></a>`,
  // One field with two labels: it has a name, so it is not counted twice and not a failure.
  '/twolabels': '<label for="a">One</label><label for="a">Two</label><input id="a">',
  '/hidden': '<input style="display:none"><button hidden></button>',
  '/submit': '<input type="submit"><input type="submit" value="Go"><input type="button">',
  '/role': '<div role="button"></div><div role="button">OK</div><div role="checkbox"></div>',
  '/none': '<p>Only text</p>',
  '/many': Array.from({ length: 50 }, (_, i) => (i % 2 ? '<button></button>' : '<button>x</button>')).join(''),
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

async function a5(path) {
  const url = new URL(`${SITE}${path}`);
  const results = await accessibility.run({ scanId: 's', startUrl: url, finalUrl: url });
  return results.find((result) => result.criterionCode === 'A5');
}

describe('A5 on real pages', () => {
  test('fields, buttons and links with a name give 100 and no note', async () => {
    const result = await a5('/good');
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
    expect(result.details.measurement).toMatchObject({ total: 4, passed: 4, failed: 0 });
  });

  test('a field, a button, a link and a select without a name give 0', async () => {
    const result = await a5('/bad');
    expect(result.measuredValue).toBe(0);
    expect(result.details.measurement).toMatchObject({ total: 4, passed: 0, failed: 4 });
    expect(result.note).toBe('4 of 4 interactive elements have a missing or unclear label.');
  });

  test('the elements that failed are kept as evidence', async () => {
    const result = await a5('/bad');
    const html = result.details.violations.flatMap((rule) => rule.nodes.map((node) => node.html)).join(' ');
    expect(html).toContain('<button');
    expect(html).toContain('<select');
  });

  test('aria-label and the title attribute are accepted as names', async () => {
    expect((await a5('/arialabel')).measuredValue).toBe(100);
    expect((await a5('/title')).measuredValue).toBe(100);
  });

  test('a link that holds only an image needs alternative text on the image', async () => {
    const result = await a5('/imglink');
    expect(result.measuredValue).toBe(50);
    expect(result.note).toBe('1 of 2 interactive elements has a missing or unclear label.');
  });

  test('a field with two labels is counted once and does not lower the value', async () => {
    const result = await a5('/twolabels');
    expect(result.details.measurement).toMatchObject({ total: 1, passed: 1, failed: 0, needsReview: 0 });
    expect(result.measuredValue).toBe(100);
  });

  test('buttons of type submit need a value, and ARIA widgets need a name too', async () => {
    expect((await a5('/submit')).measuredValue).toBe(66.66);
    expect((await a5('/role')).measuredValue).toBe(33.33);
  });

  test('hidden elements are not counted', async () => {
    const result = await a5('/hidden');
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('The page has no buttons, links or form fields to label.');
  });

  test('a page without buttons, links and fields has no value and a note', async () => {
    const result = await a5('/none');
    expect(result.measuredValue).toBeUndefined();
    expect(result.details.measurement.applicable).toBe(false);
  });

  test('many elements give the right share', async () => {
    const result = await a5('/many');
    expect(result.measuredValue).toBe(50);
    expect(result.note).toBe('25 of 50 interactive elements have a missing or unclear label.');
  });
});