// Shared parts of the benchmark: local web server, seed normalisation, EvalCore measurement.
const fs = require('fs'), http = require('http'), path = require('path');
for (const ev of ['unhandledRejection', 'uncaughtException']) process.on(ev, (e) => console.error('late error', String(e && e.message).slice(0, 120))); // an error of a closed tab must not end the whole run
const puppeteer = require('puppeteer');
const E = process.env.EVALCORE; // folder of the EvalCore source (EvalCore_Submission)
const { createAccessibilityModule } = require(E + '/src/modules/accessibilityModule.js');
const { scoreCriterion } = require(E + '/src/scoring/scoreCriterion.js');
const { runLighthouse } = require(E + '/src/browser/lighthouseRunner.js');
const { runMobileLayout } = require(E + '/src/browser/mobileLayout.js');
const perf = require(E + '/src/modules/performanceMeasures.js');
const { analyzeHeaders } = require(E + '/src/modules/headerMeasures.js');
const { analyzeCookies } = require(E + '/src/modules/cookieMeasures.js');
const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.svg': 'image/svg+xml', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.eot': 'application/vnd.ms-fontobject', '.ico': 'image/x-icon', '.webp': 'image/webp' };
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
// pages: Map(id -> { html, headers: {name: value}, cookies: [text] }); assets come from root.
function serve(root, pages) {
  const server = http.createServer((q, r) => {
    const url = new URL(q.url, 'http://x'); const p = decodeURIComponent(url.pathname);
    const pad = /\/__pad\/(\d+)\//.exec(p);
    if (pad) { const n = Number(pad[1]); r.writeHead(200, { 'content-type': 'image/png', 'content-length': Math.max(n, PNG.length), 'cache-control': 'no-store' }); return r.end(Buffer.concat([PNG, Buffer.alloc(Math.max(n - PNG.length, 0), 7)])); }
    const m = /^\/site\/([^/]+)\/(.*)$/.exec(p);
    if (m) {
      const page = pages.get(m[1]);
      if (!page) { r.writeHead(404); return r.end(); }
      if (m[2] === '' ) { const h = { 'content-type': TYPES['.html'], ...(page.headers || {}) }; if ((page.cookies || []).length) h['set-cookie'] = page.cookies; r.writeHead(200, h); return r.end(page.html); }
      const f = path.normalize(path.join(root, page.seed, m[2]));
      if (!f.startsWith(root) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { r.writeHead(404); return r.end(); }
      r.writeHead(200, { 'content-type': TYPES[path.extname(f).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }); return fs.createReadStream(f).pipe(r);
    }
    r.writeHead(404); r.end();
  });
  return new Promise((ok) => server.listen(0, '127.0.0.1', () => ok({ server, base: 'http://127.0.0.1:' + server.address().port })));
}
const launch = () => puppeteer.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--disable-background-networking', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'] });
async function withPage(browser, fn, viewport = { width: 1366, height: 900 }) {
  const page = await browser.newPage();
  try { await page.setViewport(viewport); return await fn(page); } finally { await page.close().catch(() => {}); }
}
const pick = (r) => { const s = scoreCriterion(r); return { status: s.status, score: s.score ?? null, value: r.measuredValue ?? null, review: r.details && r.details.counts ? r.details.counts.needsReview : null, total: r.details && r.details.measurement ? r.details.measurement.total ?? r.details.measurement.interactive ?? null : null, m: r.details && r.details.measurement ? r.details.measurement : null }; };
// Runs the EvalCore measurements that need no public website. what: subset of ['acc','lh','mob','sec']
async function measure(browser, url, what = ['acc', 'lh', 'mob', 'sec']) {
  const out = {};
  if (what.includes('acc')) {
    const mod = createAccessibilityModule({ withPage: (u, fn) => withPage(browser, async (page) => { await page.goto(u, { waitUntil: 'load', timeout: 20000 }); return fn({ page }); }) });
    try { for (const r of await mod.run({ finalUrl: new URL(url) })) out[r.criterionCode] = pick(r); } catch (e) { for (const c of ['A1', 'A2', 'A3', 'A4', 'A5']) out[c] = { status: 'not-measured', score: null, why: String(e.message).slice(0, 120) }; }
  }
  if (what.includes('lh')) {
    try {
      const run = await withPage(browser, (page) => runLighthouse(page, url, { audits: ['cumulative-layout-shift', 'total-byte-weight', 'resource-summary'], limits: { timeoutMs: 60000 } }));
      for (const [c, f] of [['A12', perf.measureCls], ['A15', perf.measureImages]]) { const r = f(run.audits, run); out[c] = r ? pick({ criterionCode: c, measuredValue: r.measuredValue, details: { measurement: r.measurement } }) : { status: 'not-measured', score: null }; }
    } catch (e) { for (const c of ['A12', 'A15']) out[c] = { status: 'not-measured', score: null, why: String(e.message).slice(0, 120) }; }
  }
  if (what.includes('mob')) {
    const layout = await withPage(browser, (page) => runMobileLayout(page, url)); const r = perf.measureMobileLayout(layout);
    out.A14 = r ? pick({ criterionCode: 'A14', measuredValue: r.measuredValue, details: { measurement: r.measurement } }) : { status: 'not-measured', score: null, why: layout.note };
  }
  if (what.includes('sec')) {
    const probe = await new Promise((ok, no) => http.get(url, (res) => { res.resume(); const h = {}; for (let i = 0; i < res.rawHeaders.length; i += 2) (h[res.rawHeaders[i].toLowerCase()] ||= []).push(res.rawHeaders[i + 1]); ok({ kind: 'ok', status: res.statusCode, headers: h, cookies: h['set-cookie'] || [] }); }).on('error', no));
    const https = new URL(url.replace('http:', 'https:')); // transport is local; the header rules are judged as for an HTTPS page
    const a = analyzeHeaders({ finalUrl: https, probe }); out.A17 = pick({ criterionCode: 'A17', measuredValue: a.measuredValue, details: { measurement: a.measurement } });
    const c = analyzeCookies({ finalUrl: https, probe }); out.A19 = pick({ criterionCode: 'A19', measuredValue: c.measuredValue, details: { measurement: c.measurement } });
  }
  return out;
}
module.exports = { serve, launch, withPage, measure, E };
