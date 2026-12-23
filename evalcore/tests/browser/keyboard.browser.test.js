// Tests of the A3 keyboard measurement with a real Chrome.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createAccessibilityModule } = require('../../src/modules/accessibilityModule');
const { startServer, testProxy, htmlPage } = require('./browserHelpers');

let site;
let accessibility;
let SITE;

const PAGES = {
  '/good': '<a href="/a">Link</a><button>Button</button><input type="text" aria-label="x"><textarea aria-label="t"></textarea>',
  // Tabbable: a, button, input, select, div tabindex=0. Not tabbable: a without href, tabindex=-1.
  '/basic': '<a href="/a">One</a><button>Two</button><input type="text" aria-label="x"><a>nohref</a><div tabindex="0">div0</div><div tabindex="-1">divm1</div><select aria-label="s"><option>a</option></select>',
  '/nofocus': '<style>a,button,input{outline:none}</style><a href="/a">Link</a><button>Button</button><input type="text" aria-label="x">',
  '/custom': '<style>a,button{outline:none}a:focus{box-shadow:0 0 0 3px blue}button:focus{background:#ff0}</style><a href="/a">Link</a><button>Button</button>',
  '/trap': '<button>One</button><input aria-label="trap" onkeydown="if(event.key===\'Tab\'){event.preventDefault()}"><button>After</button>',
  '/frame': '<button>Before</button><iframe title="f" srcdoc="<button>In frame 1</button><button>In frame 2</button>"></iframe><button>After</button>',
  '/mouseonly': '<button>Real</button><div onclick="1" style="cursor:pointer;width:80px;height:20px">Fake</div><div role="button" style="width:80px;height:20px">Role</div>',
  '/radio': '<input type="radio" name="g" aria-label="a"><input type="radio" name="g" aria-label="b" checked><input type="radio" name="g" aria-label="c"><input type="checkbox" aria-label="cb">',
  '/hidden': '<button style="display:none">Hidden</button><button disabled>Disabled</button><button>Real</button>',
  '/autofocus': '<button>One</button><button autofocus>Two</button><button>Three</button>',
  '/none': '<p>Only text</p>',
  // Like a news site with a cookie notice: the notice is at the end of the page, but its buttons take the focus first.
  '/dialogfirst': `${Array.from({ length: 40 }, (_, i) => `<a href="/p${i}">Link ${i}</a>`).join(' ')}<div role="dialog" aria-label="Cookies"><button tabindex="1">Accept</button><button tabindex="2">Settings</button><button tabindex="3">Close</button></div>`,
  '/many': Array.from({ length: 200 }, (_, i) => `<button>Button ${i}</button>`).join(''),
  // The page changes the address or content on key presses: the test must not click or press Enter.
  '/noaction': '<button onclick="document.title=\'clicked\'">Do not click</button><form action="/submitted" method="post"><button>Send</button></form>',
};

beforeAll(async () => {
  site = await startServer((req, res) => {
    const body = PAGES[req.url];
    if (!body) {
      res.writeHead(req.url === '/submitted' ? 500 : 404);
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

async function a3(path) {
  const url = new URL(`${SITE}${path}`);
  const results = await accessibility.run({ scanId: 's', startUrl: url, finalUrl: url });
  return results.find((result) => result.criterionCode === 'A3');
}

describe('A3 on real pages', () => {
  test('a normal page gives 100 and no note', async () => {
    const result = await a3('/good');
    expect(result.measuredValue).toBe(100);
    expect(result.note).toBeUndefined();
    expect(result.details).toMatchObject({ source: 'keyboard-test', measured: true });
    expect(result.details.measurement).toMatchObject({ interactive: 4, reachable: 4, focusVisible: 4 });
  });

  test('counts only elements a person can reach with the Tab key', async () => {
    const result = await a3('/basic');
    expect(result.details.measurement).toMatchObject({ interactive: 5, reachable: 5 });
    expect(result.measuredValue).toBe(100);
  });

  test('removing the outline without a replacement gives 0', async () => {
    const result = await a3('/nofocus');
    expect(result.measuredValue).toBe(0);
    expect(result.details.measurement.missingIndicator).toBe(3);
    expect(result.note).toBe('3 of 3 reached elements show no visible focus indicator.');
    expect(result.details.evidence.noFocusIndicator).toHaveLength(3);
  });

  test('a custom focus style (shadow or background) counts as a visible indicator', async () => {
    const result = await a3('/custom');
    expect(result.measuredValue).toBe(100);
  });

  test('a keyboard trap is found and named', async () => {
    const result = await a3('/trap');
    expect(result.details.measurement.trap).toBe(true);
    expect(result.note).toContain('Keyboard trap');
    expect(result.details.evidence.trap.tag).toBe('input');
    expect(result.measuredValue).toBeLessThan(100);
  });

  test('content inside a frame is not tested, and the note says so', async () => {
    const result = await a3('/frame');
    expect(result.note).toContain('Content inside frames was not tested.');
    expect(result.details.measurement.frames).toBeGreaterThanOrEqual(1);
  });

  test('a clickable div without keyboard access is found as not reachable', async () => {
    const result = await a3('/mouseonly');
    expect(result.details.measurement).toMatchObject({ interactive: 3, reachable: 1 });
    expect(result.measuredValue).toBe(33.33);
    expect(result.details.evidence.unreachable).toHaveLength(2);
  });

  test('a group of radio buttons is one stop', async () => {
    const result = await a3('/radio');
    expect(result.details.measurement).toMatchObject({ interactive: 2, reachable: 2 });
  });

  test('hidden and disabled elements are not counted', async () => {
    const result = await a3('/hidden');
    expect(result.details.measurement.interactive).toBe(1);
    expect(result.measuredValue).toBe(100);
  });

  test('an element with autofocus does not hide the elements before it', async () => {
    const result = await a3('/autofocus');
    expect(result.details.measurement).toMatchObject({ interactive: 3, reachable: 3 });
  });

  test('a page with no interactive elements has no value and a note', async () => {
    const result = await a3('/none');
    expect(result.measuredValue).toBeUndefined();
    expect(result.note).toBe('The page has no interactive elements to test with the keyboard.');
    expect(result.details.measured).toBe(true);
  });

  test('a page with 200 buttons stops early, within the limits, and says so', async () => {
    const started = Date.now();
    const result = await a3('/many');
    expect(Date.now() - started).toBeLessThan(40 * 1000);
    expect(result.details.measurement.truncated).toBe(true);
    expect(result.details.measurement.presses).toBeLessThanOrEqual(151);
    expect(result.note).toContain('The test stopped early');
    expect(result.measuredValue).toBe(100);
  }, 60 * 1000);

  test('the test only presses Tab: it does not click or send forms', async () => {
    const posts = [];
    const url = new URL(`${SITE}/noaction`);
    const results = await withSafePage(url.href, async ({ page }) => {
      page.on('request', (request) => {
        if (request.method() === 'POST') posts.push(request.url());
      });
      const { testKeyboard } = require('../../src/browser/keyboardTest');
      const summary = await testKeyboard(page);
      return { summary, title: await page.title() };
    }, { proxy: testProxy([site.port]) });
    expect(posts).toEqual([]);
    expect(results.title).not.toBe('clicked');
    expect(results.summary.measurement.reachable).toBe(2);
  });

  test('a test stopped after the focus jumped to a notice measures only what it reached, and does not call the rest unreachable', async () => {
    const url = new URL(`${SITE}/dialogfirst`);
    const summary = await withSafePage(url.href, async ({ page }) => {
      const { testKeyboard } = require('../../src/browser/keyboardTest');
      return testKeyboard(page, { limits: { maxPresses: 5 } });
    }, { proxy: testProxy([site.port]) });
    expect(summary.measurement).toMatchObject({ truncated: true, scattered: true, totalInteractive: 43, interactive: 5, reachable: 5 });
    expect(summary.evidence.unreachable).toEqual([]);
    expect(summary.measuredValue).toBe(100);
    expect(summary.note).toContain('Only 5 of 43 interactive elements were tested');
  }, 60 * 1000);
});