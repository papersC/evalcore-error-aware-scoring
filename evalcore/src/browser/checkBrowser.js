// checks that Puppeteer can start Chrome and that axe-core works.
// It opens a small page that is built inside this file, so it needs no internet.
// Run it with: node src/browser/checkBrowser.js
const puppeteer = require('puppeteer');
const { AxePuppeteer } = require('@axe-core/puppeteer');

// A page with two images: the first has a description (alt text), the second has none.
const DOT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const PAGE = `<!DOCTYPE html>
<html lang="en">
<head><title>EvalCore browser check</title></head>
<body>
  <main>
    <h1>Test page</h1>
    <img src="${DOT}" alt="A small dot">
    <img src="${DOT}">
  </main>
</body>
</html>`;

let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

async function main() {
  let browser;
  try {
    // 1. Start Chrome without a window.
    browser = await puppeteer.launch({ headless: true });
    check('1. Chrome starts', browser.connected);
    console.log(`     Browser: ${await browser.version()}`);

    // 2. Open the page and read its title.
    const page = await browser.newPage();
    await page.setContent(PAGE);
    check('2. A page opens and its title can be read', (await page.title()) === 'EvalCore browser check');

    // 3. Run axe-core on the page.
    const results = await new AxePuppeteer(page).analyze();
    check('3. axe-core runs on the page', Array.isArray(results.violations) && results.passes.length > 0);

    // 4. axe-core must find the image without alt text, and only that one.
    const imageAlt = results.violations.find((violation) => violation.id === 'image-alt');
    check('4. axe-core finds the image without alt text (and only one)', Boolean(imageAlt) && imageAlt.nodes.length === 1);
    console.log(`     axe-core version: ${results.testEngine.version}, rules that passed: ${results.passes.length}`);
  } finally {
    // 5. Always close Chrome, also after an error.
    if (browser) {
      await browser.close();
      check('5. Chrome is closed again', !browser.connected);
    }
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.error('The check stopped with an error:', err.message);
  process.exitCode = 1;
});