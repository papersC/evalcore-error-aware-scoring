// checks the safe page loader with real Chrome.
// It starts two small web servers on this computer:
//   - a "page server" that plays the part of a website (and of an attacker's website),
//   - a "secret server" that plays the part of an internal service.
// The secret server must NEVER receive a request.
//
// Run it with:  node src/browser/checkLoader.js
// To also test a real website:  node src/browser/checkLoader.js https://example.com
const http = require('http');
const { withSafePage } = require('./pageLoader');
const { safeLookup } = require('../services/ssrfGuard');
const { UserError } = require('../services/errors');

let failures = 0;
function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

function startServer(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    handler(req, res);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () =>
      resolve({
        port: server.address().port,
        hits,
        close: () => {
          server.closeAllConnections();
          server.close();
        },
      })
    );
  });
}

// Runs withSafePage and returns { value } or { error } (so the checks can look at both).
async function attempt(url, work, options) {
  try {
    return { value: await withSafePage(url, work, options) };
  } catch (err) {
    return { error: err };
  }
}

const isClosed = (browser) => !browser.connected && browser.process().exitCode !== null;

async function main() {
  const secret = await startServer((req, res) => res.end('TOP SECRET'));
  const SECRET = `http://127.0.0.1:${secret.port}`;

  const site = await startServer((req, res) => {
    const html = (body) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!DOCTYPE html><html lang="en"><head><title>Test site</title></head><body>${body}</body></html>`);
    };
    if (req.url === '/') {
      // A page that tries to reach internal addresses by itself: an image, a request, a frame.
      return html(`<h1>Hello</h1>
        <img src="${SECRET}/secret.png">
        <iframe src="http://localhost:${secret.port}/frame"></iframe>
        <script>fetch('http://169.254.169.254/latest/meta-data/').catch(function () {});</script>`);
    }
    if (req.url === '/to-secret') {
      res.writeHead(302, { Location: `${SECRET}/secret` });
      return res.end();
    }
    if (req.url === '/to-metadata') {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      return res.end();
    }
    if (req.url === '/download') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': 'attachment; filename=file.bin' });
      return res.end('data');
    }
    if (req.url === '/popup') return html('<h1>Popup</h1><script>window.open("/");</script>');
    if (req.url === '/plain') return html('<h1>Plain</h1>');
    res.writeHead(404);
    return res.end('missing');
  });

  // For the tests only: the name "site.test" points to the page server on this computer.
  // Every other name and every number is still checked by the real rules.
  const proxy = {
    allowedPorts: [site.port, secret.port],
    lookup: (hostname, options, callback) => {
      if (hostname !== 'site.test') return safeLookup(hostname, options, callback);
      return options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
    },
  };
  const SITE = `http://site.test:${site.port}`;

  try {
    // 1. A normal page opens and can be read.
    const normal = await attempt(`${SITE}/plain`, async ({ page, status }) => [await page.title(), await page.$eval('h1', (h) => h.textContent), status], { proxy });
    check('1. A normal page opens, and its title and text can be read', !normal.error && normal.value[0] === 'Test site' && normal.value[1] === 'Plain' && normal.value[2] === 200);

    // 2. A page that tries to reach internal addresses by itself.
    const sneaky = await attempt(`${SITE}/`, async ({ page, proxyStats }) => ({ title: await page.title(), stats: proxyStats() }), { proxy });
    const blockedHosts = sneaky.error ? [] : sneaky.value.stats.blocked.map((entry) => entry.host);
    check('2. The page itself loads, although it contains requests to internal addresses', !sneaky.error && sneaky.value.title === 'Test site');
    check('3. Its image, frame and request to internal addresses were refused',
      ['127.0.0.1', 'localhost', '169.254.169.254'].every((host) => blockedHosts.includes(host)));
    check('4. The secret server received no request', secret.hits.length === 0);

    // 3. Redirects to internal addresses.
    for (const [path, name] of [['/to-secret', 'the secret server'], ['/to-metadata', 'the cloud metadata address']]) {
      const redirected = await attempt(`${SITE}${path}`, async () => 'loaded', { proxy });
      check(`5. A redirect to ${name} is refused with a clear message`,
        redirected.error instanceof UserError && redirected.error.message === 'The website redirects to an address that is not allowed.');
    }
    check('6. The secret server still received no request', secret.hits.length === 0);

    // 4. Internal addresses typed directly, with the real rules (no test settings).
    const direct = [
      SECRET,
      `http://localhost:${secret.port}/`,
      'http://[::1]/',
      'http://169.254.169.254/latest/meta-data/',
      'http://10.0.0.1/',
      'http://192.168.1.1/',
      'https://127.0.0.1/',
      'https://169.254.169.254/',
    ];
    let allRefused = true;
    for (const address of direct) {
      const result = await attempt(address, async () => 'loaded');
      const refused = result.error instanceof UserError && result.error.message === 'This address is not allowed.';
      if (!refused) {
        allRefused = false;
        console.log(`     not refused: ${address} -> ${result.error ? result.error.message : 'LOADED'}`);
      }
    }
    check('7. Internal addresses typed directly are all refused (http and https)', allRefused);
    check('8. The secret server received no request', secret.hits.length === 0);

    // 5. Pages that must not be scanned.
    const missing = await attempt(`${SITE}/missing`, async () => 'loaded', { proxy });
    check('9. A page with an error status (404) is refused with a clear message', missing.error instanceof UserError && /status 404/.test(missing.error.message));

    const download = await attempt(`${SITE}/download`, async () => 'loaded', { proxy });
    check('10. A link that starts a file download is refused with a clear message', download.error instanceof UserError && download.error.message === 'We could not load this page.');

    // 6. A page cannot open extra windows.
    const countPages = async ({ browser }) => {
      await new Promise((resolve) => setTimeout(resolve, 700));
      return (await browser.pages()).length;
    };
    const withPopup = await attempt(`${SITE}/popup`, countPages, { proxy });
    const withoutPopup = await attempt(`${SITE}/plain`, countPages, { proxy });
    check('11. A window opened by the page is closed again', !withPopup.error && !withoutPopup.error && withPopup.value === withoutPopup.value);

    // 7. Time limit and clean-up. Chrome must be closed after a success, an error and a timeout.
    let browserAfterSuccess;
    await attempt(`${SITE}/plain`, async ({ browser }) => { browserAfterSuccess = browser; return 'done'; }, { proxy });
    check('12. Chrome is closed after a normal scan', Boolean(browserAfterSuccess) && isClosed(browserAfterSuccess));

    let browserAfterError;
    const failed = await attempt(`${SITE}/plain`, async ({ browser }) => { browserAfterError = browser; throw new Error('the module failed'); }, { proxy });
    check('13. Chrome is closed after an error in the module, and the error is passed on', failed.error && failed.error.message === 'the module failed' && isClosed(browserAfterError));

    let browserAfterTimeout;
    const started = Date.now();
    const slow = await attempt(`${SITE}/plain`, async ({ browser }) => { browserAfterTimeout = browser; return new Promise(() => {}); }, { proxy, totalTimeoutMs: 4000 });
    check('14. A job that never ends is stopped by the time limit, and Chrome is closed',
      slow.error instanceof UserError && slow.error.message === 'The scan took too long and was stopped.' && isClosed(browserAfterTimeout) && Date.now() - started < 15000);

    // 8. A real website (only if an address is given).
    const publicUrl = process.argv[2];
    if (publicUrl) {
      const publicPage = await attempt(publicUrl, async ({ page }) => page.title());
      check(`15. The real website ${publicUrl} opens (title: "${publicPage.value}")`, !publicPage.error && typeof publicPage.value === 'string');
      if (publicPage.error) console.log(`     ${publicPage.error.message}`);
    } else {
      console.log('     (Check 15 was skipped. Add a website address to test a real site.)');
    }
  } finally {
    site.close();
    secret.close();
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('The check stopped with an error:', err.message);
  process.exitCode = 1;
});