// Tests of the safe page loader with a real Chrome browser.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { createLimiter } = require('../../src/browser/limiter');
const { UserError } = require('../../src/services/errors');
const { startServer, testProxy, chromeFolders, isClosed, sleep, htmlPage } = require('./browserHelpers');

let secret; // plays an internal service: it must never receive a request
let site; // plays a website
let proxy;
let SITE;
let SECRET;

beforeAll(async () => {
  secret = await startServer((req, res) => res.end('TOP SECRET'));
  SECRET = `http://127.0.0.1:${secret.port}`;
  site = await startServer((req, res) => {
    const send = (body, headers = {}) => {
      res.writeHead(200, { 'Content-Type': 'text/html', ...headers });
      res.end(htmlPage(body));
    };
    switch (req.url) {
      case '/plain':
        return send('<h1>Plain</h1>');
      case '/sneaky':
        return send(`<h1>Hello</h1>
          <img src="${SECRET}/secret.png">
          <iframe src="http://localhost:${secret.port}/frame"></iframe>
          <script>fetch('http://169.254.169.254/latest/meta-data/').catch(function () {});</script>`);
      case '/to-secret':
        res.writeHead(302, { Location: `${SECRET}/secret` });
        return res.end();
      case '/to-metadata':
        res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
        return res.end();
      case '/popup':
        return send('<h1>Popup</h1><script>window.open("/plain");</script>');
      case '/dialog':
        return send('<h1>Dialog</h1><script>alert("hello"); confirm("sure?"); document.title = "after-dialogs";</script>');
      case '/set':
        return send('<h1>Set</h1><script>localStorage.setItem("who", "visitor-one"); document.cookie = "who=visitor-one";</script>', {
          'Set-Cookie': 'session=visitor-one; Path=/',
        });
      case '/read':
        return send('<h1>Read</h1><script>document.title = "ls=" + localStorage.getItem("who") + ";cookie=" + document.cookie;</script>');
      default:
        res.writeHead(404);
        return res.end('missing');
    }
  });
  SITE = `http://site.test:${site.port}`;
  proxy = testProxy([site.port, secret.port]);
});

afterAll(() => {
  site.close();
  secret.close();
});

async function attempt(url, work, options) {
  try {
    return { value: await withSafePage(url, work, options) };
  } catch (err) {
    return { error: err };
  }
}

describe('a normal page', () => {
  test('opens, and its title, text, status and address can be read', async () => {
    const { value, error } = await attempt(
      `${SITE}/plain`,
      async ({ page, status, finalUrl }) => ({ title: await page.title(), h1: await page.$eval('h1', (h) => h.textContent), status, finalUrl }),
      { proxy }
    );
    expect(error).toBeUndefined();
    expect(value).toEqual({ title: 'Test page', h1: 'Plain', status: 200, finalUrl: `${SITE}/plain` });
  });

  test('a page that answers with an error is refused with a clear message', async () => {
    const { error } = await attempt(`${SITE}/missing`, async () => 'loaded', { proxy });
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('The website answered with an error (status 404). We can only scan pages that load.');
  });
});

describe('a page that tries to reach internal addresses', () => {
  test('loads itself, but its requests to internal addresses are refused', async () => {
    const { value, error } = await attempt(`${SITE}/sneaky`, async ({ page, proxyStats }) => ({ title: await page.title(), blocked: proxyStats().blocked.map((b) => b.host) }), { proxy });
    expect(error).toBeUndefined();
    expect(value.title).toBe('Test page');
    expect(value.blocked).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost', '169.254.169.254']));
    expect(secret.hits).toHaveLength(0);
  });

  test.each([
    ['/to-secret', 'an internal service'],
    ['/to-metadata', 'the cloud metadata address'],
  ])('a redirect from the page to %2$s is refused', async (path) => {
    const { error } = await attempt(`${SITE}${path}`, async () => 'loaded', { proxy });
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('The website redirects to an address that is not allowed.');
    expect(secret.hits).toHaveLength(0);
  });

  test.each([
    ['an internal service by number', () => SECRET],
    ['localhost by name', () => `http://localhost:${secret.port}/`],
    ['the cloud metadata address', () => 'http://169.254.169.254/latest/meta-data/'],
    ['a private network address', () => 'http://10.0.0.1/'],
  ])('%s typed directly is refused, with the real rules', async (label, address) => {
    const { error } = await attempt(address(), async () => 'loaded');
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('This address is not allowed.');
    expect(secret.hits).toHaveLength(0);
  });
});

describe('what a page cannot do', () => {
  test('a window that the page opens is closed at once', async () => {
    const { value, error } = await attempt(
      `${SITE}/popup`,
      async ({ page }) => {
        await sleep(800);
        return (await page.browserContext().pages()).length;
      },
      { proxy }
    );
    expect(error).toBeUndefined();
    expect(value).toBe(1);
  });

  test('questions of the page (alert, confirm) do not stop it', async () => {
    const { value, error } = await attempt(`${SITE}/dialog`, async ({ page }) => page.title(), { proxy });
    expect(error).toBeUndefined();
    expect(value).toBe('after-dialogs');
  });

  test('a second scan does not see the cookies or the data of the first scan', async () => {
    const first = await attempt(`${SITE}/set`, async ({ page }) => page.title(), { proxy });
    expect(first.error).toBeUndefined();
    const second = await attempt(`${SITE}/read`, async ({ page }) => page.title(), { proxy });
    expect(second.error).toBeUndefined();
    expect(second.value).toBe('ls=null;cookie=');
  });
});

describe('an extra tab (newPage) has the same rules as the first tab', () => {
  test('its requests to internal addresses are refused, and its size and settings are the same', async () => {
    const { value, error } = await attempt(
      `${SITE}/plain`,
      async ({ page, newPage, proxyStats }) => {
        const tab = await newPage();
        await tab.goto(`${SITE}/sneaky`, { waitUntil: 'load' });
        const result = { title: await tab.title(), size: await tab.evaluate(() => [innerWidth, innerHeight]), firstSize: await page.evaluate(() => [innerWidth, innerHeight]), blocked: proxyStats().blocked.map((b) => b.host) };
        await tab.close();
        result.pagesAfter = (await page.browserContext().pages()).length;
        return result;
      },
      { proxy }
    );
    expect(error).toBeUndefined();
    expect(value.title).toBe('Test page');
    expect(value.size).toEqual(value.firstSize);
    expect(value.size).toEqual([1280, 800]);
    expect(value.blocked).toEqual(expect.arrayContaining(['127.0.0.1', 'localhost', '169.254.169.254']));
    expect(value.pagesAfter).toBe(1);
    expect(secret.hits).toHaveLength(0);
  });

  test('windows and questions of a page in the extra tab are handled as in the first tab', async () => {
    const { value, error } = await attempt(
      `${SITE}/plain`,
      async ({ page, newPage }) => {
        const tab = await newPage();
        await tab.goto(`${SITE}/popup`, { waitUntil: 'load' });
        await sleep(800);
        const open = (await page.browserContext().pages()).length;
        const dialogTab = await newPage();
        await dialogTab.goto(`${SITE}/dialog`, { waitUntil: 'load' });
        return { open, title: await dialogTab.title() };
      },
      { proxy }
    );
    expect(error).toBeUndefined();
    expect(value.open).toBe(2);
    expect(value.title).toBe('after-dialogs');
  });

  test('the extra tab is in the same browser profile, so no other scan can reach it', async () => {
    const { value, error } = await attempt(`${SITE}/plain`, async ({ page, newPage }) => {
      const tab = await newPage();
      return tab.browserContext() === page.browserContext();
    }, { proxy });
    expect(error).toBeUndefined();
    expect(value).toBe(true);
  });
});

describe('clean-up and limits', () => {
  test('Chrome is closed and the temporary folder is deleted, after success and after an error', async () => {
    const before = chromeFolders().length;
    const browsers = [];
    await attempt(`${SITE}/plain`, async ({ browser }) => browsers.push(browser), { proxy });
    await attempt(`${SITE}/plain`, async ({ browser }) => {
      browsers.push(browser);
      throw new Error('the work failed');
    }, { proxy });
    await attempt(`${SITE}/missing`, async () => 'never', { proxy });
    expect(browsers).toHaveLength(2);
    expect(browsers.every(isClosed)).toBe(true);
    expect(chromeFolders().length).toBe(before);
  });

  test('a job that takes too long is stopped, and Chrome is closed', async () => {
    let browser;
    const { error } = await attempt(
      `${SITE}/plain`,
      async (context) => {
        browser = context.browser;
        await sleep(10000);
      },
      { proxy, totalTimeoutMs: 3000 }
    );
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('The scan took too long and was stopped.');
    expect(isClosed(browser)).toBe(true);
  });

  test('scans share the places of the limiter: one place means one browser at a time', async () => {
    const limiter = createLimiter({ maxConcurrent: 1 });
    let running = 0;
    let peak = 0;
    const work = async () => {
      running += 1;
      peak = Math.max(peak, running);
      await sleep(200);
      running -= 1;
    };
    await Promise.all([1, 2, 3].map(() => withSafePage(`${SITE}/plain`, work, { proxy, limiter })));
    expect(peak).toBe(1);
  });
});

describe('a page with a bad certificate', () => {
  const https = require('https');
  const { read } = require('../helpers/tlsServers');
  let secure;
  let securePort;
  beforeAll(async () => {
    secure = https.createServer({ key: read('expired.key'), cert: read('expired.pem') }, (req, res) => res.end('hello'));
    await new Promise((resolve) => secure.listen(0, '127.0.0.1', resolve));
    securePort = secure.address().port;
  });
  afterAll(() => secure.close());

  test('is refused with a message about the certificate, and Chrome is closed', async () => {
    const before = chromeFolders().length;
    const { error } = await attempt(`https://site.test:${securePort}/`, async () => 'loaded', { proxy: testProxy([securePort]) });
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('The certificate of this website is not valid, so the page could not be opened. The HTTPS test shows the reason.');
    expect(chromeFolders().length).toBe(before);
  });
});
