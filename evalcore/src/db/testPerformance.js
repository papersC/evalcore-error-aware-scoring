// A full check that the Performance module runs on every scan, that its five results are saved in the database
// with exact values, and that the status page can show them with their units. It uses the real orchestrator, the real
// database and real Chrome (and the real Lighthouse). Only the web address is special: the name "site.test" points to a
// small web server on this computer, so no internet is needed. The real visitor data of Google is not asked for.
// It takes about 2 to 6 minutes (up to three Lighthouse runs).
const http = require('http');
const path = require('path');
const zlib = require('zlib');
const crypto = require('crypto');
const ejs = require('ejs');
const { pool } = require('./pool');
const repo = require('./scanRepository');
const { createOrchestrator } = require('../services/orchestrator');
const { getPlaceholderModules } = require('../modules');
const { createPerformanceModule } = require('../modules/performanceModule');
const { withSafePage } = require('../browser/pageLoader');
const { safeLookup } = require('../services/ssrfGuard');
const { presentResults } = require('../services/resultPresenter');

const EMAIL = 'performance-test@example.com';
const NO_FIELD = async () => ({ available: false, reason: 'no-key', message: 'No Google key is set (CRUX_API_KEY), so the real visitor data was not asked for.' });

// A real picture that cannot be compressed (about 3 bytes for every pixel).
function makePng(width, height) {
  const rows = [];
  for (let y = 0; y < height; y += 1) rows.push(Buffer.concat([Buffer.from([0]), crypto.randomBytes(width * 3)]));
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(4 + body.length + 4);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body) >>> 0, 4 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', header), chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), chunk('IEND', Buffer.alloc(0))]);
}
const PICTURE = makePng(500, 400); // about 600 KB

const BUTTON = 'style="display:block;width:200px;height:48px;margin:8px"';
const head = '<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">';
const PAGES = {
  '/good': `<!DOCTYPE html><html lang="en"><head>${head}<title>Performance check</title></head><body><main><h1>Hello</h1><p>Some readable text for a phone.</p>
    <img src="/picture.png" style="width:150px" alt="A picture"><button id="a" ${BUTTON}>One</button><button id="b" ${BUTTON}>Two</button><button id="c" ${BUTTON}>Three</button></main>
    <script>for (const id of ['a','b','c']) document.getElementById(id).onclick = () => document.body.append('x');</script></body></html>`,
  '/empty': '<!DOCTYPE html><html lang="en"><head><title>Empty</title></head><body></body></html>',
};
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK     ' : 'PROBLEM'} ${label}`);
  if (!condition) failures += 1;
}

async function main() {
  const server = http.createServer((req, res) => {
    if (req.url === '/picture.png') {
      res.writeHead(200, { 'Content-Type': 'image/png' });
      return res.end(PICTURE);
    }
    const body = PAGES[req.url];
    if (!body) {
      res.writeHead(404);
      return res.end('missing');
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const proxy = {
    allowedPorts: [port],
    lookup: (hostname, options, callback) => {
      if (hostname !== 'site.test') return safeLookup(hostname, options, callback);
      return options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
    },
  };
  // The real module, with the test setting for the address only (and without the network call to Google).
  const performance = createPerformanceModule({ withPage: (url, work, options) => withSafePage(url, work, { proxy, ...options }), field: NO_FIELD });
  const [accessibility, usability, , security] = getPlaceholderModules();
  const orchestrator = createOrchestrator({
    repository: repo,
    // This check is about Performance only, so the other three modules are the placeholders.
    getModulesFn: () => [accessibility, usability, performance, security],
    logger: { error: () => {} },
  });

  let userId;
  async function scan(urlPath) {
    const url = new URL(`http://site.test:${port}${urlPath}`);
    const created = await repo.createScan({ userId, url: url.href });
    const outcome = await orchestrator.runScan({ scanId: created.id, startUrl: url, finalUrl: url });
    return { outcome, saved: await repo.getScanForUser(created.id, userId), results: await repo.getResults(created.id) };
  }

  try {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    userId = (await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAIL, 'x'])).rows[0].id;

    // 1. A normal page.
    const good = await scan('/good');
    const byCode = Object.fromEntries(good.results.map((row) => [row.code, row]));
    check('1. The scan finishes as done, with no error note', good.saved.status === 'done' && good.saved.error_message === null);
    check('2. Results are saved for A11 to A15, and only for them', good.results.map((row) => row.code).join(',') === 'A11,A12,A13,A14,A15' && good.results.every((row) => row.dimension === 'Performance'));
    check('3. All five results have a value and no score', good.results.every((row) => row.measured_value !== null && row.score === null));
    const a11 = byCode.A11 && byCode.A11.details.measurement;
    check('4. A11 is saved in seconds, exactly the milliseconds of the test divided by 1000',
      a11 && a11.unit === 'seconds' && Number(byCode.A11.measured_value) === a11.valueMs / 1000 && a11.valueMs > 0);
    const layoutShift = byCode.A12 && byCode.A12.details.audits['cumulative-layout-shift'].numericValue;
    check('5. A12 is saved with four decimals and is not rounded to two (the column keeps what the module gives)',
      byCode.A12 && Number(byCode.A12.measured_value) === Math.round(layoutShift * 10000) / 10000 && byCode.A12.details.measurement.unit === 'score');
    const a13 = byCode.A13 && byCode.A13.details;
    check('6. A13 is the lab INP in milliseconds, and it is saved that the real visitor data was not available, with the reason',
      a13 && a13.measurement.unit === 'milliseconds' && a13.measurement.source === 'lab' && Number(byCode.A13.measured_value) === a13.measurement.valueMs &&
        a13.field && a13.field.available === false && a13.field.reason === 'no-key' && a13.inp.runCount >= 1);
    const a14 = byCode.A14 && byCode.A14.details;
    check('7. A14 is the number of mobile checks that passed (a good page passes all five), saved with the checks behind it',
      a14 && Number(byCode.A14.measured_value) === 5 && a14.measurement.passed === 5 && a14.measurement.unit === 'checks' && a14.layout.widths.length === 3 && byCode.A14.note === null);
    const a15 = byCode.A15 && byCode.A15.details;
    check('8. A15 is the page size in megabytes: at least the 0.5 MB picture, exactly the saved bytes divided by 1,000,000 (3 decimals)',
      a15 && a15.measurement.unit === 'megabytes' && Number(byCode.A15.measured_value) === Math.round(a15.measurement.valueBytes / 1000) / 1000 && Number(byCode.A15.measured_value) > 0.5);
    check('9. A15 keeps the facts about the images (a picture of 500 pixels shown 150 pixels wide: savings are possible; the picture has no size)',
      a15 && a15.measurement.images.bytes > 500000 && a15.measurement.images.shareOfPage > 0.9 && a15.measurement.images.possibleSavingBytes > 0 && a15.measurement.images.withoutSize.count === 1);
    check('10. The audits are saved with each criterion, and every result is small', good.results.every((row) => row.details && JSON.stringify(row.details).length < 100 * 1024));

    // The status page, drawn from the real saved results.
    const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'scan-status.ejs'), {
      scan: { ...good.saved, status: 'done' },
      results: presentResults(good.results),
      currentUser: { email: EMAIL },
      csrfToken: 'test',
    });
    check('11. The status page shows each value with its unit: seconds, milliseconds (lab test), checks and megabytes',
      html.includes(`${byCode.A11.details.measurement.valueMs / 1000} s`) && html.includes(`${a13.measurement.valueMs} ms (lab test)`) && html.includes('5 of 5 checks passed') && html.includes(`${Number(byCode.A15.measured_value)} MB`));

    // 2. A page that answers with an error.
    const missing = await scan('/missing');
    const reason = 'The website answered with an error (status 404). We can only scan pages that load.';
    check('12. A page that answers with an error still gives a finished scan, without an error note', missing.saved.status === 'done' && missing.saved.error_message === null);
    check('13. All five criteria say "could not be measured" and give the reason, with no value',
      missing.results.map((row) => row.code).join(',') === 'A11,A12,A13,A14,A15' && missing.results.every((row) => row.measured_value === null && row.note === reason && row.details.measured === false));

    // 3. A page that shows nothing.
    const empty = await scan('/empty');
    check('14. A page that shows nothing gives a finished scan; no criterion has a value; each says why',
      empty.saved.status === 'done' && empty.results.length === 5 && empty.results.every((row) => row.measured_value === null && typeof row.note === 'string' && row.note.length > 0));
    check('15. For an empty page the mobile layout is "not applicable" and the others are not measured', empty.results.find((row) => row.code === 'A14').details.applicable === false);
    check('16. The scans did not change each other', (await repo.getResults(good.saved.id)).find((row) => row.code === 'A15').details.measurement.valueBytes === a15.measurement.valueBytes);
  } finally {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    server.closeAllConnections();
    server.close();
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
