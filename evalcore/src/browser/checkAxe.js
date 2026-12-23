// checks axe-core on pages loaded through the safe page loader (real Chrome).
// It starts one small web server on this computer. The name "site.test" points to it.
//
// Run it with:  node src/browser/checkAxe.js
// To also test a real website:  node src/browser/checkAxe.js https://example.com
const http = require('http');
const { withSafePage } = require('./pageLoader');
const { runAxe } = require('./axeRunner');
const { safeLookup } = require('../services/ssrfGuard');

let failures = 0;
function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

const DOT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const page = (body, lang = ' lang="en"') =>
  `<!DOCTYPE html><html${lang}><head><title>Axe check</title></head><body><main>${body}</main></body></html>`;

const PAGES = {
  // One problem of each kind: image without alt, weak contrast, input without label.
  '/problems': page(`<h1>Problems</h1>
    <img src="${DOT}" alt="Described image"><img src="${DOT}">
    <p style="color:#aaaaaa;background:#ffffff">This text is hard to read.</p>
    <input type="text" id="x">`),
  // A clean page.
  '/clean': page(`<h1>Clean</h1><img src="${DOT}" alt="Described image">
    <label for="n">Name</label><input type="text" id="n">`),
  // No lang attribute.
  '/nolang': page('<h1>No language</h1>', ''),
  // 30 images without alt, each with a very long attribute.
  '/many': page(`<h1>Many</h1>${Array.from({ length: 30 }, () => `<img src="${DOT}" data-x="${'a'.repeat(2000)}">`).join('')}`),
  // A frame with its own problem.
  '/frame': page('<h1>Frame</h1><iframe title="inner" srcdoc="&lt;html lang=&quot;en&quot;&gt;&lt;head&gt;&lt;title&gt;t&lt;/title&gt;&lt;/head&gt;&lt;body&gt;&lt;main&gt;&lt;img src=&quot;' + DOT + '&quot;&gt;&lt;/main&gt;&lt;/body&gt;&lt;/html&gt;"></iframe>'),
};

async function main() {
  const server = http.createServer((req, res) => {
    const body = PAGES[req.url];
    if (!body) {
      res.writeHead(404);
      return res.end('missing');
    }
    res.setHeader('Content-Type', 'text/html');
    // A strict policy: no scripts of the page at all. axe-core must still work.
    if (req.url === '/clean') res.setHeader('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    return res.end(body);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const SITE = `http://site.test:${port}`;
  const proxy = {
    allowedPorts: [port],
    lookup: (hostname, options, callback) => {
      if (hostname !== 'site.test') return safeLookup(hostname, options, callback);
      return options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
    },
  };
  const scan = (path, extra = {}) => withSafePage(`${SITE}${path}`, async ({ page: p, browser }) => ({ result: await runAxe(p), browser }), { proxy, ...extra });
  const find = (list, id) => list.find((rule) => rule.id === id);

  try {
    // 1. A page with known problems.
    const problems = await scan('/problems');
    const r = problems.result;
    const alt = find(r.violations, 'image-alt');
    check('1. axe-core runs and reports the image without alt text (one element)', Boolean(alt) && alt.nodeCount === 1 && alt.nodes.length === 1);
    check('2. The evidence holds the element and its selector', alt && alt.nodes[0].html.includes('<img') && alt.nodes[0].target.length > 0);
    check('3. Weak colour contrast is found', Boolean(find(r.violations, 'color-contrast')));
    check('4. An input without a label is found', Boolean(find(r.violations, 'label')));
    check('5. Rules that passed are listed with counts only (no elements)', r.passes.length > 0 && r.passes.every((rule) => rule.nodes === undefined && rule.nodeCount > 0));
    check('6. The axe-core version is stored', /^\d+\.\d+\.\d+/.test(r.axeVersion));
    check('7. Chrome is closed after the test', !problems.browser.connected);
    const text = JSON.stringify(r);
    check('8. The result can be saved as JSON and is small', text.length < 200 * 1024);
    console.log(`     violations: ${r.violations.length}, passes: ${r.passes.length}, incomplete: ${r.incomplete.length}, size: ${text.length} characters`);

    // 2. A clean page, and a page with a strict content policy.
    const clean = (await scan('/clean')).result;
    check('9. A clean page has no image, label or language violations',
      ['image-alt', 'label', 'html-has-lang'].every((id) => !find(clean.violations, id)));
    check('10. A page with a strict content policy can still be tested', Boolean(find(clean.passes, 'image-alt')));

    // 3. Missing language.
    check('11. A missing lang attribute is found', Boolean(find((await scan('/nolang')).result.violations, 'html-has-lang')));

    // 4. Many elements: the evidence is limited, the count is not.
    const many = find((await scan('/many')).result.violations, 'image-alt');
    check('12. 30 bad images are counted, but only 10 are kept as evidence', many && many.nodeCount === 30 && many.nodes.length === 10);
    check('13. Long HTML is cut', many && many.nodes.every((node) => node.html.length <= 203));

    // 5. A problem inside a frame.
    const frame = find((await scan('/frame')).result.violations, 'image-alt');
    check('14. A problem inside a frame is found', Boolean(frame));

    // 6. Time limit.
    let slowError;
    try {
      await withSafePage(`${SITE}/clean`, ({ page: p }) => runAxe(p, { limits: { timeoutMs: 1 } }), { proxy });
    } catch (err) {
      slowError = err;
    }
    check('15. A too long test stops with a clear message', slowError && slowError.message === 'The accessibility test took too long and was stopped.');

    // 7. a real website.
    if (process.argv[2]) {
      const real = await withSafePage(process.argv[2], ({ page: p }) => runAxe(p));
      check(`16. A real website was tested (${process.argv[2]})`, real.passes.length + real.violations.length > 0);
      console.log(`     violations: ${real.violations.map((rule) => `${rule.id} (${rule.nodeCount})`).join(', ') || 'none'}`);
    } else {
      console.log('Check 16 was skipped. Add a web address to test a real website.');
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('The check stopped with an error:', err.message);
  process.exitCode = 1;
});