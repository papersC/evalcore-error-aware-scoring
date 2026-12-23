// Makes the PDF of a report from its HTML (renderHtml.js), with Chrome.
//
// The HTML contains text that comes from other websites, so Chrome is locked down:
//   - JavaScript is off, so nothing in the text can run;
//   - every request is refused, so the page cannot load images or ask any server for anything
//     (the report is self-contained and needs no network);
//   - names cannot be looked up, and nothing is downloaded or saved (see CHROME_ARGS).
// A PDF starts a Chrome, so it uses the same limiter as the scans: only a few browsers run at the same time.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { CHROME_ARGS, closeBrowser, defaultLimiter } = require('../browser/pageLoader');
const { UserError } = require('../services/errors');

const DEFAULTS = {
  timeoutMs: 60000, // the most time for everything, starting Chrome and printing
  closeTimeoutMs: 5000,
};

const FOOTER = `<div style="width:100%;font-size:8px;font-family:Arial,sans-serif;color:#555;text-align:center;">EvalCore report - page <span class="pageNumber"></span> of <span class="totalPages"></span></div>`;

async function renderPdf(html, options = {}) {
  const settings = { ...DEFAULTS, ...options };
  const limiter = settings.limiter || defaultLimiter;
  return limiter.run(() => printHtml(html, settings));
}

async function printHtml(html, settings) {
  const userDataDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'evalcore-pdf-'));
  let browser = null;
  let finished = false;
  let timer;
  const limit = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new UserError('The PDF took too long to make. Please try again.')), settings.timeoutMs);
  });

  async function job() {
    // Puppeteer is loaded here and not at the top of the file, so the tests that do not need a browser never load it.
    const launch = settings.launch || ((launchOptions) => require('puppeteer').launch(launchOptions));
    const launched = await launch({
      headless: true,
      userDataDir,
      args: [...CHROME_ARGS, '--proxy-server=http://127.0.0.1:9', '--disable-gpu'],
    });
    browser = launched;
    if (finished) throw new UserError('The PDF was stopped.');

    const context = await launched.createBrowserContext();
    const page = await context.newPage();
    await page.setJavaScriptEnabled(false);
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      if (settings.onRequest) settings.onRequest(request.url());
      request.abort('blockedbyclient').catch(() => {});
    });
    page.on('popup', (popup) => popup.close().catch(() => {}));

    await page.setContent(html, { waitUntil: 'domcontentloaded', timeout: settings.timeoutMs });
    const pdf = await page.pdf({
      format: 'A4',
      printBackground: true,
      preferCSSPageSize: false,
      displayHeaderFooter: true,
      headerTemplate: '<span></span>',
      footerTemplate: FOOTER,
      margin: { top: '18mm', bottom: '20mm', left: '16mm', right: '16mm' },
    });
    return Buffer.from(pdf);
  }

  const running = job();
  running.catch(() => {});
  try {
    return await Promise.race([running, limit]);
  } finally {
    finished = true;
    clearTimeout(timer);
    if (browser) await closeBrowser(browser, settings.closeTimeoutMs);
    await fs.promises.rm(userDataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
  }
}

module.exports = { renderPdf, DEFAULTS };