// Tests of axe-core and the Accessibility module with a real Chrome browser.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { runAxe } = require('../../src/browser/axeRunner');
const { createAccessibilityModule } = require('../../src/modules/accessibilityModule');
const { assertValidResults } = require('../../src/modules/moduleContract');
const { startServer, testProxy, DOT, htmlPage } = require('./browserHelpers');

let site;
let proxy;
let accessibility;
let SITE;

const context = (path) => ({ scanId: 's', startUrl: new URL(`${SITE}${path}`), finalUrl: new URL(`${SITE}${path}`) });
const byCode = (results) => Object.fromEntries(results.map((result) => [result.criterionCode, result]));
const find = (list, id) => list.find((rule) => rule.id === id);

beforeAll(async () => {
  site = await startServer((req, res) => {
    const send = (body, lang, headers = {}) => {
      res.writeHead(200, { 'Content-Type': 'text/html', ...headers });
      res.end(htmlPage(body, lang));
    };
    switch (req.url) {
      case '/problems':
        return send(`<h1>Problems</h1>
          <img src="${DOT}" alt="Described image"><img src="${DOT}">
          <p style="color:#aaaaaa;background:#ffffff">This text is hard to read.</p>
          <input type="text" id="x">`);
      case '/clean':
        return send(`<h1>Clean</h1><img src="${DOT}" alt="Described image">
          <label for="n">Name</label><input type="text" id="n"><button>Send</button>`, undefined, {
          'Content-Security-Policy': "default-src 'none'; img-src data:; style-src 'unsafe-inline'",
        });
      case '/nolang':
        return send('<h1>No language</h1>', '');
      case '/badlang':
        return send('<h1>Bad language</h1>', ' lang="zz-invalid-code"');
      case '/thousands':
        return send(`<h1>Many</h1>${`<img src="${DOT}" data-note="${'x'.repeat(1000)}">`.repeat(2000)}`);
      case '/frame':
        return send(`<h1>Frame</h1><iframe title="inner" srcdoc="${htmlPage(`<img src='${DOT}'>`).replace(/"/g, '&quot;')}"></iframe>`);
      default:
        res.writeHead(404);
        return res.end('missing');
    }
  });
  SITE = `http://site.test:${site.port}`;
  proxy = testProxy([site.port]);
  accessibility = createAccessibilityModule({ withPage: (url, work) => withSafePage(url, work, { proxy }) });
});

afterAll(() => site.close());

describe('runAxe on a real page', () => {
  test('finds the known problems and keeps the elements as evidence', async () => {
    const result = await withSafePage(`${SITE}/problems`, ({ page }) => runAxe(page), { proxy });
    const alt = find(result.violations, 'image-alt');
    expect(alt.nodeCount).toBe(1);
    expect(alt.nodes[0].html).toContain('<img');
    expect(find(result.violations, 'color-contrast')).toBeDefined();
    expect(find(result.violations, 'label')).toBeDefined();
    expect(result.passes.every((rule) => rule.nodes === undefined)).toBe(true);
  });

  test('works on a page with a strict content policy', async () => {
    const result = await withSafePage(`${SITE}/clean`, ({ page }) => runAxe(page), { proxy });
    expect(find(result.passes, 'image-alt')).toBeDefined();
  });

  test('finds a problem inside a frame', async () => {
    const result = await withSafePage(`${SITE}/frame`, ({ page }) => runAxe(page), { proxy });
    expect(find(result.violations, 'image-alt')).toBeDefined();
  });

  test('a page with thousands of problems gives a small result with the real count', async () => {
    const result = await withSafePage(`${SITE}/thousands`, ({ page }) => runAxe(page), { proxy });
    const alt = find(result.violations, 'image-alt');
    expect(alt.nodeCount).toBe(2000);
    expect(alt.nodes).toHaveLength(10);
    expect(alt.nodes.every((node) => node.html.length <= 203)).toBe(true);
    expect(JSON.stringify(result).length).toBeLessThan(200 * 1024);
  });
});

describe('the Accessibility module on a real page', () => {
  test('gives the counts of A1, A2, A4 and A5, a keyboard result for A3, and follows the module contract', async () => {
    const results = await accessibility.run(context('/problems'));
    expect(() => assertValidResults(accessibility, results)).not.toThrow();
    const r = byCode(results);
    expect(Object.keys(r)).toEqual(['A1', 'A2', 'A3', 'A4', 'A5']);
    expect(r.A1.details.counts.failed).toBe(1);
    expect(r.A2.details.counts.failed).toBeGreaterThanOrEqual(1);
    expect(r.A4.details.counts).toMatchObject({ failed: 0 });
    expect(r.A4.details.counts.passed).toBeGreaterThanOrEqual(1);
    expect(r.A5.details.counts.failed).toBeGreaterThanOrEqual(1);
    expect(Object.values(r).every((result) => result.details.measured === true)).toBe(true);
  });

  test('a clean page has no failures for images, language and labels', async () => {
    const r = byCode(await accessibility.run(context('/clean')));
    expect(r.A1.details.counts.failed).toBe(0);
    expect(r.A4.details.counts.failed).toBe(0);
    expect(r.A5.details.counts.failed).toBe(0);
  });

  test('a missing language attribute fails A4', async () => {
    const r = byCode(await accessibility.run(context('/nolang')));
    expect(r.A4.details.counts.failed).toBe(1);
  });

  test('a language attribute that is not a real language fails A4', async () => {
    const r = byCode(await accessibility.run(context('/badlang')));
    expect(r.A4.details.counts.failed).toBe(1);
  });

  test('a page that cannot be loaded gives "could not be measured" for every criterion', async () => {
    const results = await accessibility.run(context('/missing'));
    expect(results).toHaveLength(5);
    for (const result of results) {
      expect(result.details.measured).toBe(false);
      expect(result.note).toBe('The website answered with an error (status 404). We can only scan pages that load.');
    }
  });
});