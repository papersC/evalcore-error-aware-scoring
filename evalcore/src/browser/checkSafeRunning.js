// checks safe running with real Chrome:
//   - only a few browsers run at the same time,
//   - a full line and a long wait give a clear message,
//   - the temporary folder of Chrome is always deleted,
//   - Chrome is closed after an error and after a time limit.
// It uses a small web server on this computer (the name "site.test" points to it).
//
// Run it with:  node src/browser/checkSafeRunning.js
// It takes about 30 to 60 seconds.
const fs = require('fs');
const os = require('os');
const http = require('http');
const { withSafePage } = require('./pageLoader');
const { createLimiter, BUSY_MESSAGE } = require('./limiter');
const { safeLookup } = require('../services/ssrfGuard');
const { UserError } = require('../services/errors');

let failures = 0;
function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

const leftoverFolders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('evalcore-chrome-'));
const isClosed = (browser) => !browser.connected && browser.process().exitCode !== null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function main() {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html');
    res.end('<!DOCTYPE html><html lang="en"><head><title>Safe running</title></head><body><main><h1>Hello</h1></main></body></html>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  const URL_TO_SCAN = `http://site.test:${port}/`;
  const proxy = {
    allowedPorts: [port],
    lookup: (hostname, options, callback) => {
      if (hostname !== 'site.test') return safeLookup(hostname, options, callback);
      return options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
    },
  };
  const before = leftoverFolders().length;

  try {
    // 1. Six scans at once, but only two browsers at the same time.
    const limiter = createLimiter({ maxConcurrent: 2, maxWaiting: 10 });
    let running = 0;
    let peak = 0;
    const browsers = [];
    const scans = Array.from({ length: 6 }, () =>
      withSafePage(
        URL_TO_SCAN,
        async ({ browser }) => {
          running += 1;
          peak = Math.max(peak, running);
          browsers.push(browser);
          await sleep(300);
          running -= 1;
          return 'done';
        },
        { proxy, limiter }
      )
    );
    const outcomes = await Promise.all(scans);
    check('1. Six scans at once all finish', outcomes.every((value) => value === 'done'));
    check(`2. At most 2 browsers ran at the same time (the highest number was ${peak})`, peak === 2);
    check('3. All six browsers are closed afterwards', browsers.length === 6 && browsers.every(isClosed));
    check('4. The temporary folders of Chrome were deleted', leftoverFolders().length === before);
    check('5. The limiter is empty again', limiter.stats().active === 0 && limiter.stats().waiting === 0);

    // 2. A full line: the extra scan gets a clear message.
    const small = createLimiter({ maxConcurrent: 1, maxWaiting: 1 });
    const slow = withSafePage(URL_TO_SCAN, () => sleep(1500), { proxy, limiter: small });
    const waiting = withSafePage(URL_TO_SCAN, async () => 'second', { proxy, limiter: small });
    await sleep(200);
    const refused = await withSafePage(URL_TO_SCAN, async () => 'third', { proxy, limiter: small }).catch((err) => err);
    check('6. When the line is full, a new scan gets a clear message', refused instanceof UserError && refused.message === BUSY_MESSAGE);
    check('7. The scans that were in the line still finish', (await waiting) === 'second' && (await slow.then(() => true)));

    // 3. An error inside the work: Chrome and the folder are cleaned up, the place is free.
    const errorLimiter = createLimiter({ maxConcurrent: 1 });
    let errorBrowser;
    const failed = await withSafePage(
      URL_TO_SCAN,
      async ({ browser }) => {
        errorBrowser = browser;
        throw new Error('the work failed');
      },
      { proxy, limiter: errorLimiter }
    ).catch((err) => err);
    check('8. An error in the work is passed on', failed instanceof Error && failed.message === 'the work failed');
    check('9. Chrome is closed and the place is free after the error', isClosed(errorBrowser) && errorLimiter.stats().active === 0);

    // 4. A time limit: the job stops, Chrome is closed.
    let slowBrowser;
    const stopped = await withSafePage(
      URL_TO_SCAN,
      async ({ browser }) => {
        slowBrowser = browser;
        await sleep(10000);
      },
      { proxy, limiter: createLimiter(), totalTimeoutMs: 4000 }
    ).catch((err) => err);
    check('10. A job that takes too long is stopped with a clear message', stopped instanceof UserError && stopped.message === 'The scan took too long and was stopped.');
    check('11. Chrome is closed after the time limit', slowBrowser && isClosed(slowBrowser));

    // 5. The line time is not part of the time limit of the job.
    const patient = createLimiter({ maxConcurrent: 1 });
    const blocker = withSafePage(URL_TO_SCAN, () => sleep(2500), { proxy, limiter: patient });
    await sleep(200);
    const late = await withSafePage(URL_TO_SCAN, async () => 'ok', { proxy, limiter: patient, totalTimeoutMs: 6000 }).catch((err) => err);
    await blocker;
    check('12. Time spent waiting in the line does not count against the time limit', late === 'ok');

    check('13. No temporary folder of Chrome is left at the end', leftoverFolders().length === before);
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