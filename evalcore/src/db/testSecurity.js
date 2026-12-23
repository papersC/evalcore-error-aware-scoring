// A full check that the Security module (A16 HTTPS and certificate, A17 security headers, A19 cookies) runs on every scan, that its result is saved
// in the database with the exact value, and that the status page shows it. It uses the real orchestrator, the real database
// and the real TLS and HTTP probes. Only the website is special: small TLS and HTTP servers on this computer (with test
// certificates) take the place of a real website, so no internet is needed. It takes a few seconds.
const path = require('path');
const https = require('https');
const ejs = require('ejs');
const { pool } = require('./pool');
const repo = require('./scanRepository');
const { createOrchestrator } = require('../services/orchestrator');
const { getPlaceholderModules } = require('../modules');
const { createSecurityModule } = require('../modules/securityModule');
const { presentResults } = require('../services/resultPresenter');
const { probeHeaders } = require('../services/headerProbe');
const { KEYS, MINORS } = require('../modules/privacyMeasures');
const { read, localLookup, allowAll, localProbeOptions, startTlsServer, startHttpServer, freePort } = require('../../tests/helpers/tlsServers');

const EMAIL = 'security-test@example.com';
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK     ' : 'PROBLEM'} ${label}`);
  if (!condition) failures += 1;
}

async function main() {
  const good = await startTlsServer('good');
  const expired = await startTlsServer('expired');
  const toHttps = await startHttpServer((req, res) => { res.writeHead(301, { Location: 'https://site.test/' }); res.end(); });
  const plain = await startHttpServer((req, res) => { res.writeHead(200); res.end('hello'); });
  // Two small HTTPS websites for the header test: one with good headers and two cookies, one with an expired certificate and nothing.
  const site = (name, handler) => new Promise((resolve) => {
    const server = https.createServer({ key: read(`${name}.key`), cert: read(`${name}.pem`) }, handler);
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
  const secured = await site('good', (req, res) => {
    res.setHeader('Content-Security-Policy', "default-src 'self'");
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Strict-Transport-Security', 'max-age=31536000');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Set-Cookie', ['sid=SECRETVALUE1; Secure; HttpOnly; SameSite=Lax', 'theme=dark']);
    res.end('page');
  });
  const bare = await site('expired', (req, res) => res.end('page'));
  let headerPort = secured.address().port;
  let tlsPort = good.port;
  let httpPort = toHttps.port;
  // A made-up ZAP answer takes the place of ZAP (no real ZAP is needed). The test changes it between the scans.
  const passiveAnswer = {
    ok: true, zapVersion: '2.15.0', mode: 'passive', spider: { status: 'complete', passiveComplete: true, urls: 3, urlsWithParameters: 1 }, active: { ran: false, complete: false, skipped: null },
    alerts: [{ pluginId: '10020', name: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', cweId: 1021, url: 'https://site.test/', param: '' }],
    safety: { proxyApi: 'network', proxyRequests: 1, blocked: [], limitHit: null, applied: [], notApplied: [] },
  };
  let zapAnswer = passiveAnswer;
  // A made-up answer of the privacy policy check takes the place of the browser and the AI (no key is needed). Policies in English and
  // Arabic; the English one lacks the right to delete and the cookies section.
  const sections = (missing) => Object.fromEntries([...KEYS, ...MINORS].map((name) => [name, { present: !missing.includes(name), quote: missing.includes(name) ? '' : `quote ${name}` }]));
  const policy = (language, missing = []) => ({ url: `https://site.test/${language}/privacy`, language, chars: 4000, truncated: false, isPolicy: true, sections: sections(missing) });
  const privacyBoth = { ok: true, linkOnPage: true, inFooter: true, candidates: 2, opened: 2, skipped: 0, analyses: [policy('en', ['rights', 'cookies']), policy('ar')], failures: [], ai: { provider: 'gemini', model: 'test-model' } };
  let privacyAnswer = privacyBoth;
  // The real module; only the ports and the address lookup are set for the test.
  const security = createSecurityModule({
    tlsOptions: { ...localProbeOptions(0), get port() { return tlsPort; } },
    httpOptions: { get port() { return httpPort; }, lookup: localLookup, isBlocked: allowAll },
    // The page itself is on the port of the small HTTPS website of the moment.
    headers: (url, options) => probeHeaders(new URL(`https://site.test:${headerPort}/`), options),
    headerOptions: { lookup: localLookup, isBlocked: allowAll },
    zap: async () => zapAnswer,
    privacy: async () => privacyAnswer,
  });
  const [accessibility, usability, performance] = getPlaceholderModules();
  const orchestrator = createOrchestrator({
    repository: repo,
    getModulesFn: () => [accessibility, usability, performance, security],
    logger: { error: () => {} },
  });

  let userId;
  async function scan() {
    const url = new URL('https://site.test/');
    const created = await repo.createScan({ userId, url: url.href });
    const outcome = await orchestrator.runScan({ scanId: created.id, startUrl: url, finalUrl: url });
    return { outcome, saved: await repo.getScanForUser(created.id, userId), results: await repo.getResults(created.id) };
  }

  try {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    userId = (await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAIL, 'x'])).rows[0].id;

    // 1. A website with everything right.
    const ok = await scan();
    const a16 = ok.results.find((row) => row.code === 'A16');
    check('1. The scan finishes as done, with no error note', ok.saved.status === 'done' && ok.saved.error_message === null);
    check('2. A16, A17, A18, A19 and A20 are saved by the Security module, and only they',ok.results.map((row) => row.code).join(',') === 'A16,A17,A18,A19,A20' && ok.results.every((row) => row.dimension === 'Security'));
    check('3. A16 is saved as 4 (of 4 checks), with no score', a16 && Number(a16.measured_value) === 4 && a16.score === null && a16.note === null);
    const m = a16 && a16.details.measurement;
    check('4. The measurement keeps the unit, the totals, the gate, the four counted checks and the two extra ones',
      m && m.unit === 'checks' && m.passed === 4 && m.total === 4 && m.gate === 'ok' && Object.keys(m.checks).length === 4 && Object.values(m.checks).every((c) => c.passed === true) && Object.keys(m.extras).join(',') === 'protocol,strength');
    check('5. The certificate and the connection are saved', a16 && a16.details.certificate.key.type === 'rsa' && a16.details.tls.protocol === 'TLSv1.3' && a16.details.redirect.kind === 'redirects-to-https');
    check('6. The saved result is small', a16 && JSON.stringify(a16.details).length < 100 * 1024);

    const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'scan-status.ejs'), {
      scan: { ...ok.saved, status: 'done' },
      results: presentResults(ok.results),
      currentUser: { email: EMAIL },
      csrfToken: 'test',
    });
    check('7. The status page shows "4 of 4 checks passed" for A16', html.includes('4 of 4 checks passed'));
    const a17 = ok.results.find((row) => row.code === 'A17');
    const a19 = ok.results.find((row) => row.code === 'A19');
    check('7a. A17 is saved as 4 (of 4 header checks), exactly, with no score, and keeps the headers that were found',
      a17 && Number(a17.measured_value) === 4 && a17.score === null && a17.details.measurement.passed === 4 && a17.details.measurement.total === 4 && a17.details.headers['x-frame-options'][0] === 'DENY');
    check('7b. A19 is saved as 1 (of 2 cookies), with the attributes of each cookie, and the value of a cookie is not saved anywhere',
      a19 && Number(a19.measured_value) === 1 && a19.details.measurement.total === 2 && a19.details.measurement.cookies.length === 2 && !JSON.stringify(ok.results).includes('SECRETVALUE1'));
    check('7c. The status page shows both, and the cookie that misses protections',
      html.includes('4 of 4 checks passed') && html.includes('1 of 2 cookies have all three protections') && html.includes('theme') && html.includes('Missing: Secure, HttpOnly'));

    const a18 = ok.results.find((row) => row.code === 'A18');
    check('7d. A18 (passive scan only) is saved with no value and no score, a note that says it is only partly measured, and the problems that were found',
      a18 && a18.measured_value === null && a18.score === null && /only partly measured/.test(a18.note) && a18.details.source === 'zap' && a18.details.measurement.mode === 'passive' && a18.details.groups.length === 1);
    check('7e. The status page shows the A18 note and the passive scan problems', html.includes('only partly measured') && html.includes('Other problems found by the passive scan') && html.includes('Missing Anti-clickjacking Header'));

    const a20 = ok.results.find((row) => row.code === 'A20');
    check('7f. A20 is saved as 3 (the English policy lacks the right to delete), with no score, and keeps both policies and the missing sections',
      a20 && Number(a20.measured_value) === 3 && a20.score === null && a20.details.source === 'privacy-policy' && Object.keys(a20.details.measurement.languages).sort().join(',') === 'ar,en' && a20.details.measurement.languages.en.keyMissing.join(',') === 'rights' && a20.details.measurement.languages.en.minorMissing.join(',') === 'cookies' && a20.details.measurement.provider === 'gemini');
    check('7g. The status page shows the A20 level, the two policies and the missing sections', html.includes('3 of 5 (privacy policy level)') && html.includes('Privacy policies found') && html.includes('the right to delete data') && html.includes('how long data is kept') === false);

    // 2. An expired certificate and a website that stays on HTTP.
    tlsPort = expired.port;
    httpPort = plain.port;
    headerPort = bare.address().port;
    const bad = await scan();
    const badA16 = bad.results.find((row) => row.code === 'A16');
    const bm = badA16 && badA16.details.measurement;
    check('8. An expired certificate and no redirect: 1 of 4 checks, the gate is "invalid-certificate", and a note says why',
      badA16 && Number(badA16.measured_value) === 1 && bm.gate === 'invalid-certificate' && typeof badA16.note === 'string' && badA16.note.length > 0);
    const badA17 = bad.results.find((row) => row.code === 'A17');
    const badA19 = bad.results.find((row) => row.code === 'A19');
    check('8a. The headers of a page with an expired certificate are still read: A17 is 0 of 4, and A19 says there is nothing to check',
      badA17 && Number(badA17.measured_value) === 0 && badA19 && badA19.measured_value === null && badA19.details.applicable === false && /no cookies/.test(badA19.note));
    check('9. The failed checks are the certificate, expiry and redirect checks', bm && Object.entries(bm.checks).filter(([, c]) => !c.passed).map(([k]) => k).sort().join(',') === "certificate,expiry,redirect");
    const badHtml = await ejs.renderFile(path.join(__dirname, '..', 'views', 'scan-status.ejs'), {
      scan: { ...bad.saved, status: 'done' }, results: presentResults(bad.results), currentUser: { email: EMAIL }, csrfToken: 'test',
    });
    check('10. The status page shows the failed checks and the reason', badHtml.includes('1 of 4 checks passed') && badHtml.includes('The certificate has expired.'));

    // 3. A website that does not answer on HTTPS, a ZAP that is not running, and a page without a privacy policy link.
    privacyAnswer = { ok: true, linkOnPage: false, inFooter: false, candidates: 0, opened: 0, skipped: 0, analyses: [], failures: [], ai: null };
    zapAnswer = { ok: false, reason: 'not-running', message: 'ZAP is not running.' };
    tlsPort = await freePort();
    headerPort = await freePort();
    const none = await scan();
    const noneA16 = none.results.find((row) => row.code === 'A16');
    check('11. A website without HTTPS still gives a finished scan, with 0 or 1 checks passed and the gate "no-https"',
      none.saved.status === 'done' && noneA16 && noneA16.details.measurement.gate === 'no-https' && Number(noneA16.measured_value) <= 1);
    const noneRows = Object.fromEntries(none.results.map((row) => [row.code, row]));
    check('11a. When the page cannot be reached, A17 and A19 say so and why, with no value; A16 is still saved',
      noneRows.A17 && noneRows.A19 && noneRows.A17.measured_value === null && noneRows.A19.measured_value === null && noneRows.A17.details.measured === false && /did not answer/.test(noneRows.A17.note) && noneRows.A16.details.measured === true);
    const noneA18 = noneRows.A18;
    check('11b. When ZAP is not running, A18 says so with no value, and the other results are still saved', noneA18 && noneA18.measured_value === null && noneA18.details.measured === false && noneA18.note === 'ZAP is not running.' && noneRows.A16 && noneRows.A17);
    const noneA20 = noneRows.A20;
    check('11c. A page without a privacy policy link gets level 0 with a note about the search limit, and is still a measured result',
      noneA20 && Number(noneA20.measured_value) === 0 && noneA20.details.measured === true && /No link to a privacy policy/.test(noneA20.note));
    privacyAnswer = { ok: false, message: 'No AI key is set (AI_API_KEY in the .env file), so the AI check was not done.' };
    const failed = await scan();
    const failedA20 = failed.results.find((row) => row.code === 'A20');
    check('11d. When the privacy check fails, A20 says why with no value, and the other results are saved', failedA20 && failedA20.measured_value === null && failedA20.details.measured === false && /No AI key/.test(failedA20.note) && failed.results.find((row) => row.code === 'A16'));
    check('12. The scans did not change each other', (await repo.getResults(ok.saved.id)).find((row) => row.code === 'A16').measured_value === a16.measured_value);
  } finally {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    await Promise.all([good.close(), expired.close(), toHttps.close(), plain.close(), new Promise((done) => { secured.closeAllConnections(); secured.close(done); }), new Promise((done) => { bare.closeAllConnections(); bare.close(done); })]);
    await pool.end();
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch(async (err) => {
  console.error('The check stopped with an error:', err.message);
  process.exitCode = 1;
  await pool.end().catch(() => {});
});
