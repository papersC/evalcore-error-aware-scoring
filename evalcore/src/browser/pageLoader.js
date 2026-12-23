const fs = require('fs');
const os = require('os');
const path = require('path');
const { createSafeProxy, BLOCKED_HEADER } = require('./safeProxy');
const { createLimiter } = require('./limiter');
const { UserError } = require('../services/errors');

// opens a page of a website in Chrome, safely.
//
// Every scanning module that needs a browser uses withSafePage(). It gives the module
// a page that is already loaded, and it always cleans up afterwards (the browser, the
// proxy, the temporary folder of Chrome and every connection), also when something goes wrong.
// only a few browsers run at the same time (see limiter.js).

const DEFAULTS = {
  navigationTimeoutMs: 30000, // the most time to load the page
  settleMs: 5000, // after loading, wait up to this long for the page to become quiet
  totalTimeoutMs: 120000, // the most time for everything: starting Chrome, loading, and the work of the module (see tests/accessibilityBudget.test.js)
  closeTimeoutMs: 5000, // the most time to wait for Chrome to close, then it is stopped by force
  viewport: { width: 1280, height: 800 },
};

// Settings for Chrome. Each one has a reason.
const CHROME_ARGS = [
  // Nothing is saved or sent in the background.
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-sync',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-default-apps',
  '--mute-audio',
  // Everything must go through our proxy: no direct connections over UDP (QUIC, WebRTC).
  '--disable-quic',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
  // Even addresses on this computer (localhost) go through the proxy, so the proxy can refuse them.
  '--proxy-bypass-list=<-loopback>',
  // If something tries to look up a name without the proxy, the lookup fails (it "fails closed").
  '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1',
];

// One limiter for the whole program, so all scans share the same places.
const defaultLimiter = createLimiter();

// Deletes the temporary folder of Chrome. On Windows a folder can stay locked for a
// short time after Chrome closes, so the deletion is tried again a few times.
async function removeFolder(folder) {
  await fs.promises.rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

// Closes Chrome. If it does not close in time, it is stopped by force.
async function closeBrowser(browser, timeoutMs) {
  const processHandle = browser.process();
  let timer;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(resolve, timeoutMs, 'timeout');
  });
  const result = await Promise.race([browser.close().then(() => 'closed', () => 'error'), timeout]);
  clearTimeout(timer);
  if (result !== 'closed' && processHandle) processHandle.kill('SIGKILL');
}

// The address that failed is at the end of the message of Chrome:
// "net::ERR_TUNNEL_CONNECTION_FAILED at https://127.0.0.1/".
function failedHost(err) {
  const match = /\sat (\S+)$/.exec((err && err.message) || '');
  try {
    return match ? new URL(match[1]).hostname : null;
  } catch (parseError) {
    return null;
  }
}

// Chrome refuses a page with a bad certificate: "net::ERR_CERT_DATE_INVALID at https://...". We say so in plain words
// (the Security module explains the problem in detail). Chrome pages are never opened with a bad certificate,
// because a visitor could not see them either.
function certificateMessage(err) {
  return /net::ERR_CERT_|net::ERR_SSL_/.test((err && err.message) || '')
    ? 'The certificate of this website is not valid, so the page could not be opened. The HTTPS test shows the reason.'
    : null;
}

// Opens startUrl and calls work(context). The context holds the loaded page.
// options.proxy, options.launch and options.limiter are only for the tests (a proxy that
// allows the local test pages, extra settings for Chrome, and a limiter of their own).
// The real program never sets them.
async function withSafePage(startUrl, work, options = {}) {
  const limiter = options.limiter || defaultLimiter;
  return limiter.run(() => runWithBrowser(startUrl, work, options));
}

// The real work. The time limit starts here, after the scan has its place.
async function runWithBrowser(startUrl, work, options) {
  const settings = { ...DEFAULTS, ...options };
  const url = typeof startUrl === 'string' ? startUrl : startUrl.href;
  const startHost = new URL(url).hostname;

  // A temporary folder for the files of Chrome. It is deleted at the end.
  const userDataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'evalcore-chrome-'));
  const proxy = createSafeProxy(options.proxy);
  let browser = null;
  let finished = false; // true when the job is over, so a late browser is closed at once

  // The time limit for the whole job.
  let timer;
  const limit = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new UserError('The scan took too long and was stopped.')), settings.totalTimeoutMs);
  });

  async function job() {
    const { host, port } = await proxy.start();

    // Puppeteer is loaded here and not at the top of the file, so the tests that do not
    // need a browser never load it.
    const puppeteer = require('puppeteer');

    // options.launch can add settings, but it can never remove the proxy or the safety settings.
    const { args: extraArgs = [], ...otherLaunchOptions } = options.launch || {};
    const launched = await puppeteer.launch({
      ...otherLaunchOptions,
      headless: true,
      userDataDir,
      args: [...CHROME_ARGS, `--proxy-server=http://${host}:${port}`, ...extraArgs],
    });
    browser = launched;
    if (finished) throw new UserError('The scan was stopped.'); // the time ran out while Chrome was starting

    // A new, empty browser profile for this scan: no cookies or data from another scan.
    const context = await launched.createBrowserContext();
    // Every page of this scan gets the same settings and the same rules (also the extra pages, see newPage below).
    const preparePage = async (fresh) => {
      await fresh.setViewport(settings.viewport);
      // A phone or a desktop browser, for the tests of speed (see inpMeasure.js). Normal scans do not set it.
      if (settings.userAgent) await fresh.setUserAgent(settings.userAgent);
      fresh.setDefaultTimeout(settings.navigationTimeoutMs);
      // The website cannot open windows, ask questions, or start downloads.
      fresh.on('popup', (popup) => popup.close().catch(() => {}));
      fresh.on('dialog', (dialog) => dialog.dismiss().catch(() => {}));
      return fresh;
    };
    const page = await preparePage(await context.newPage());
    const browserSession = await launched.target().createCDPSession();
    await browserSession.send('Browser.setDownloadBehavior', { behavior: 'deny' });

    // Load the page. If our proxy refused an address, the user gets a clear message.
    const refusedMessage = (blockedHost) =>
      blockedHost === startHost ? 'This address is not allowed.' : 'The website redirects to an address that is not allowed.';

    let response;
    try {
      response = await page.goto(url, { waitUntil: 'load', timeout: settings.navigationTimeoutMs });
    } catch (err) {
      // A refused tunnel (https) makes Chrome stop with an error. The proxy knows why.
      const host = failedHost(err);
      if (host && proxy.stats().blocked.some((entry) => entry.host === host)) {
        throw new UserError(refusedMessage(host));
      }
      throw new UserError(certificateMessage(err) || 'We could not load this page.');
    }
    if (!response) throw new UserError('We could not load this page.');
    // A refused plain request (http) is an answer 403 that our proxy marked.
    if (response.headers()[BLOCKED_HEADER]) {
      throw new UserError(refusedMessage(new URL(response.url()).hostname));
    }
    if (response.status() >= 400) {
      throw new UserError(`The website answered with an error (status ${response.status()}). We can only scan pages that load.`);
    }

    // Many pages keep loading after the "load" event (scripts, images). Wait until it is quiet.
    await page.waitForNetworkIdle({ idleTime: 500, timeout: settings.settleMs }).catch(() => {});

    return work({
      page,
      browser: launched,
      finalUrl: page.url(),
      status: response.status(),
      proxyStats: () => proxy.stats(),
      // A new empty tab in the same browser profile (same proxy, same rules). The caller closes it.
      newPage: async () => preparePage(await context.newPage()),
    });
  }

  const running = job();
  running.catch(() => {}); // an error after the time limit must not crash the program
  try {
    return await Promise.race([running, limit]);
  } finally {
    finished = true;
    clearTimeout(timer);
    if (browser) await closeBrowser(browser, settings.closeTimeoutMs);
    await proxy.stop();
    await removeFolder(userDataDir);
  }
}

module.exports = { withSafePage, closeBrowser, failedHost, certificateMessage, DEFAULTS, CHROME_ARGS, defaultLimiter };
