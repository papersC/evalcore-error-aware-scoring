// A full check that the Accessibility module runs on every scan, that its
// results are saved in the database, and that the status page can show them. It uses the real orchestrator,
// the real database and real Chrome. Only the web address is special: the name "site.test" points to a small
// web server on this computer, so no internet is needed.
// It takes about 15 to 30 seconds.
const http = require('http');
const path = require('path');
const ejs = require('ejs');
const { pool } = require('./pool');
const repo = require('./scanRepository');
const { createOrchestrator } = require('../services/orchestrator');
const { getModules, getPlaceholderModules } = require('../modules');
const { createAccessibilityModule } = require('../modules/accessibilityModule');
const { withSafePage } = require('../browser/pageLoader');
const { safeLookup } = require('../services/ssrfGuard');
const { presentResults } = require('../services/resultPresenter');

const EMAIL = 'accessibility-test@example.com';
const DOT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const page = (body, lang = ' lang="en"') =>
  `<!DOCTYPE html><html${lang}><head><meta charset="utf-8"><title>Accessibility check</title></head><body><main>${body}</main></body></html>`;
const PAGES = {
  '/problems': page(`<h1>Problems</h1>
    <img src="${DOT}" alt="Described image"><img src="${DOT}">
    <p style="color:#aaaaaa;background:#ffffff">This text is hard to read.</p>
    <input type="text" id="x">`),
  '/nolang': page('<h1>No language</h1>', ''),
  // An Arabic page that is built correctly: language, direction, a label and a named button.
  '/arabic': page('<h1>مرحبا بكم</h1><label for="n">الاسم</label><input type="text" id="n"><button>إرسال</button>', ' lang="ar" dir="rtl"'),
  // Arabic text on a page that says it is English, and is shown from left to right.
  '/arabicbad': page('<h1>مرحبا بكم</h1>'),
};
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK     ' : 'PROBLEM'} ${label}`);
  if (!condition) failures += 1;
}

async function main() {
  const server = http.createServer((req, res) => {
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
  // The real module, with the test setting for the address only.
  const accessibility = createAccessibilityModule({ withPage: (url, work) => withSafePage(url, work, { proxy }) });
  const orchestrator = createOrchestrator({
    repository: repo,
    // This check is about Accessibility only, so Performance is the placeholder here (it has its own tests).
    getModulesFn: () => getModules({ accessibility, usability: getPlaceholderModules()[1], performance: getPlaceholderModules()[2], security: getPlaceholderModules()[3] }),
    logger: { error: () => {} },
  });

  let userId;
  async function scan(path) {
    const url = new URL(`http://site.test:${port}${path}`);
    const created = await repo.createScan({ userId, url: url.href });
    const outcome = await orchestrator.runScan({ scanId: created.id, startUrl: url, finalUrl: url });
    return { outcome, saved: await repo.getScanForUser(created.id, userId), results: await repo.getResults(created.id) };
  }

  try {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    userId = (await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAIL, 'x'])).rows[0].id;

    // 1. A page with known problems.
    const first = await scan('/problems');
    const byCode = Object.fromEntries(first.results.map((row) => [row.code, row]));
    check('1. The scan finishes as done, with no error note', first.saved.status === 'done' && first.saved.error_message === null);
    check('2. Results are saved for A1 to A5', first.results.map((row) => row.code).join(',') === 'A1,A2,A3,A4,A5');
    check('3. The other three modules saved nothing yet', first.results.every((row) => row.dimension === 'Accessibility'));
    check('4. A1: one image without alt text is saved, with the element as evidence',
      byCode.A1 && byCode.A1.details.counts.failed === 1 && byCode.A1.details.violations[0].nodes[0].html.includes('<img'));
    check('5. A2: the weak contrast is saved', byCode.A2 && byCode.A2.details.counts.failed >= 1);
    check('6. A4: the page has a language, so nothing failed', byCode.A4 && byCode.A4.details.counts.failed === 0 && byCode.A4.details.counts.passed >= 1);
    check('7. A5: the input without a label is saved', byCode.A5 && byCode.A5.details.counts.failed >= 1);
    check('8. The axe-core version and source are saved', byCode.A1 && byCode.A1.details.source === 'axe-core' && /^\d+\.\d+\.\d+/.test(byCode.A1.details.axeVersion));
    check('9. A1: one of two images has a text alternative, so the measured value 50 and a note are saved',
      byCode.A1 && Number(byCode.A1.measured_value) === 50 && byCode.A1.note === '1 of 2 images has no alternative text.' && byCode.A1.details.measurement.total === 2);
    // The heading and the empty text field have enough contrast, the grey paragraph does not: 2 of 3.
    check('9b. A2: two of three text elements have enough contrast, so the measured value 66.66 and a note are saved',
      byCode.A2 && Number(byCode.A2.measured_value) === 66.66 && byCode.A2.note === '1 of 3 text elements has too little contrast.');
    // The page has a valid lang attribute and only English text: every language check passes.
    check('9c. A4: the page language is valid and there is no Arabic text, so the measured value 100 is saved with no note',
      byCode.A4 && Number(byCode.A4.measured_value) === 100 && byCode.A4.note === null && byCode.A4.details.languageScan.measured === true);
    // The only field of the page (the text input) has no label.
    check('9c2. A5: the one text field has no label, so the measured value 0 and a note are saved',
      byCode.A5 && Number(byCode.A5.measured_value) === 0 && byCode.A5.note === '1 of 1 interactive element has a missing or unclear label.');
    // The only interactive element of the page is the text field: it can be reached and shows the browser's focus ring.
    check('9d. A3: the one text field can be reached with the Tab key, so the measured value 100 is saved with the keyboard-test source',
      byCode.A3 && Number(byCode.A3.measured_value) === 100 && byCode.A3.details.source === 'keyboard-test' &&
        byCode.A3.details.measurement.interactive === 1 && byCode.A3.details.measurement.reachable === 1);

    // The status page, drawn from the real saved results.
    const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'scan-status.ejs'), {
      scan: { ...first.saved, status: 'done' },
      results: presentResults(first.results),
      currentUser: { email: EMAIL },
      csrfToken: 'test',
    });
    check('9e. The status page shows the values with the % sign, the notes and the evidence',
      html.includes('50%') && html.includes('66.66%') && html.includes('1 of 2 images has no alternative text.') &&
        html.includes('Show evidence') && html.includes('Images must have alternative text'));
    check('9f. The status page escapes the html of the elements from the website', html.includes('&lt;img') && !html.includes('<img src='));

    // 2. A second scan of another page: a missing language is found, and scans do not mix.
    const second = await scan('/nolang');
    const a4 = second.results.find((row) => row.code === 'A4');
    check('10. A page without a language attribute gives an A4 failure', a4 && a4.details.counts.failed === 1);
    check('10a. A page without a language attribute: A4 is 0 and the note says so',
      a4 && Number(a4.measured_value) === 0 && a4.note === 'The page has no language attribute (lang).');
    const noImages = second.results.find((row) => row.code === 'A1');
    check('10b. A page without images: A1 has no value, but a note that says why',
      noImages && noImages.measured_value === null && noImages.note === 'The page has no images, so there is nothing to describe.');
    const noText = second.results.find((row) => row.code === 'A2');
    check('10c. A page with only a heading and a good contrast: A2 is 100 with no note',
      noText && Number(noText.measured_value) === 100 && noText.note === null);
    const noControls = second.results.find((row) => row.code === 'A3');
    check('10d. A page with only a heading: A3 has no value, but a note that says why',
      noControls && noControls.measured_value === null && noControls.note === 'The page has no interactive elements to test with the keyboard.');
    const noFields = second.results.find((row) => row.code === 'A5');
    check('10e. A page without buttons, links and fields: A5 has no value, but a note that says why',
      noFields && noFields.measured_value === null && noFields.note === 'The page has no buttons, links or form fields to label.');
    // 2b. Arabic pages: the measurements are saved with the evidence.
    const arabic = await scan('/arabic');
    const arabicByCode = Object.fromEntries(arabic.results.map((row) => [row.code, row]));
    check('10f. A correct Arabic page: A3, A4 and A5 are 100 and the scan has no problem notes',
      ['A3', 'A4', 'A5'].every((code) => Number(arabicByCode[code].measured_value) === 100 && arabicByCode[code].note === null) &&
        arabicByCode.A4.details.measurement.text.arabicBlocks >= 3);
    const arabicBad = await scan('/arabicbad');
    const badA4 = arabicBad.results.find((row) => row.code === 'A4');
    check('10g. Arabic text on an English page from left to right: A4 is 50, with both problems named and the elements kept as evidence',
      badA4 && Number(badA4.measured_value) === 50 &&
        badA4.note === '1 of 1 Arabic text block is not marked with an Arabic language (lang). 1 of 1 Arabic text block is not shown from right to left.' &&
        badA4.details.evidence.arabicWithoutArabicLanguage.length === 1 && badA4.details.evidence.arabicNotRightToLeft.length === 1);

    // 2c. The same page gives the same measurements every time (the tests press keys and take pictures,
    // so this makes sure nothing in them depends on chance).
    const again = await scan('/problems');
    const summary = (rows) => rows.map((row) => `${row.code}:${row.measured_value}:${row.note}`).join('|');
    check('10h. The same page scanned again gives exactly the same values and notes', summary(again.results) === summary(first.results));

    // 2d. Several scans at the same time: the browser limit makes the third one wait, and all of them finish.
    const together = await Promise.all([scan('/problems'), scan('/arabic'), scan('/nolang')]);
    check('10i. Three scans at the same time all finish with five results each, and the values are the same as when they ran alone',
      together.every((one) => one.saved.status === 'done' && one.results.length === 5) &&
        summary(together[0].results) === summary(first.results) && summary(together[1].results) === summary(arabic.results));
    check('11. The first scan was not changed by the second', (await repo.getResults(first.saved.id)).find((row) => row.code === 'A4').details.counts.failed === 0);

    // 3. A page that cannot be tested: "could not be measured", and the scan goes on.
    const missing = await scan('/missing');
    const reason = 'The website answered with an error (status 404). We can only scan pages that load.';
    check('12. A page that answers with an error still gives a finished scan, without an error note',
      missing.saved.status === 'done' && missing.saved.error_message === null);
    check('13. Every criterion says "could not be measured" and gives the reason',
      missing.results.map((row) => row.code).join(',') === 'A1,A2,A3,A4,A5' &&
      missing.results.every((row) => row.measured_value === null && row.note === reason && row.details.measured === false));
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
