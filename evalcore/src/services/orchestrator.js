const defaultRepository = require('../db/scanRepository');
const { getModules } = require('../modules');
const { assertValidModule, assertValidResults } = require('../modules/moduleContract');
const { scoreSite } = require('../scoring/siteScore');

// The most time one module may take. Real scanners (Lighthouse, ZAP) are slow,
// so this is generous. The Performance module needs the most: up to 2 minutes of waiting for a free browser, and
// then up to 488 seconds for the scan itself (with up to three Lighthouse runs and three INP runs) (see tests/performanceBudget.test.js).
const DEFAULT_MODULE_TIMEOUT_MS = 12 * 60 * 1000;

// Stops waiting for a promise after some time.
function withTimeout(promise, ms, message) {
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// The orchestrator controls one scan from start to finish.
// The repository, the module list and the logger can be replaced, so the tests
// can use fake ones.
function createOrchestrator({
  repository = defaultRepository,
  getModulesFn = getModules,
  // Finds the other pages of the website (see pageDiscovery.js). null = only the submitted page is evaluated.
  discoverPagesFn = null,
  moduleTimeoutMs = DEFAULT_MODULE_TIMEOUT_MS,
  logger = console,
} = {}) {
  // Runs one module. A module that fails, is too slow or returns wrong data
  // does not stop the other modules.
  async function runModule(mod, context) {
    try {
      const results = await withTimeout(
        Promise.resolve().then(() => mod.run(context)),
        moduleTimeoutMs,
        `Module "${mod.name}" took too long.`
      );
      assertValidResults(mod, results);
      return { ok: true, results };
    } catch (err) {
      // The details go to our log. The user only sees which part failed.
      logger.error(`Module "${mod.name}" failed:`, err.message);
      return { ok: false };
    }
  }

  // Runs all modules on one page, one after the other. Returns the results and the names of the modules that failed.
  async function runPage(modules, context) {
    const results = [];
    const failed = [];
    for (const mod of modules) {
      const outcome = await runModule(mod, context);
      if (outcome.ok) results.push(...outcome.results);
      else failed.push(mod.name);
    }
    return { results, failed };
  }

  // Finds the other pages of the website. A problem here never stops the scan: the submitted page is evaluated anyway.
  async function findOtherPages(startUrl, finalUrl) {
    if (!discoverPagesFn) return { pages: [], skipped: [], note: null };
    try {
      const found = await discoverPagesFn({ startUrl, finalUrl });
      return { pages: found.pages || [], skipped: found.skipped || [], note: found.note || null };
    } catch (err) {
      logger.error('Finding the other pages failed:', err.message);
      return { pages: [], skipped: [], note: 'The other pages of the website could not be searched for, so only the submitted page was evaluated.' };
    }
  }

  // Runs the whole scan. startUrl and finalUrl are URL objects that already
  // passed the safety checks (format, SSRF and redirects).
  async function runScan({ scanId, startUrl, finalUrl }) {
    // Only a scan that is still "queued" can start. This prevents a second run.
    const started = await repository.markRunning(scanId);
    if (!started) return { status: 'skipped' };

    try {
      const modules = getModulesFn();
      modules.forEach(assertValidModule);

      // 1. The submitted page, with all tests.
      const context = Object.freeze({ scanId, startUrl, finalUrl, pageRole: 'main' });
      const main = await runPage(modules, context);
      const failedModules = main.failed;
      if (modules.length > 0 && failedModules.length === modules.length) {
        await repository.markFailed(scanId, 'All parts of the scan failed. Please try again.');
        return { status: 'failed', failedModules };
      }

      // 2. The other pages of the website, with lighter tests. A page whose tests all fail is listed as not evaluated.
      const other = await findOtherPages(startUrl, finalUrl);
      const pageRuns = [{ url: finalUrl.href, role: 'main', results: main.results }];
      const skipped = [...other.skipped];
      for (const pageUrl of other.pages) {
        const extraContext = Object.freeze({ scanId, startUrl: pageUrl, finalUrl: pageUrl, pageRole: 'extra' });
        // eslint-disable-next-line no-await-in-loop
        const extra = await runPage(modules, extraContext);
        if (extra.results.length === 0) {
          skipped.push({ url: pageUrl.href, reason: 'The tests on this page did not finish.' });
        } else {
          pageRuns.push({ url: pageUrl.href, role: 'extra', results: extra.results });
        }
      }

      // 3. The Scoring Engine scores every page, and the score of the website is made from the pages.
      let overallScore = null;
      let pagesInfo = null;
      if (main.results.length > 0) {
        const scoring = scoreSite(pageRuns);
        overallScore = scoring.summary.overall;
        await repository.saveResults(scanId, scoring.results);
        pagesInfo = { evaluated: scoring.pages, skipped, note: other.note };
      }

      const note =
        failedModules.length > 0
          ? `These parts could not be completed: ${failedModules.join(', ')}.`
          : null;
      await repository.markDone(scanId, { finalUrl: finalUrl.href, overallScore, errorMessage: note, pages: pagesInfo });
      return { status: 'done', failedModules, resultCount: main.results.length, pageCount: pageRuns.length };
    } catch (err) {
      logger.error('Scan failed:', err.message);
      await repository.markFailed(scanId, 'Something went wrong while scanning. Please try again.');
      return { status: 'failed', failedModules: [] };
    }
  }

  // Saves the scan and starts it in the background. It returns at once with
  // the new scan, so the user does not wait for the scan to finish.
  async function startScan({ userId, startUrl, finalUrl }) {
    const scan = await repository.createScan({ userId, url: startUrl.href });
    runScan({ scanId: scan.id, startUrl, finalUrl }).catch((err) => {
      logger.error('Scan crashed:', err.message);
    });
    return scan;
  }

  return { runScan, startScan };
}

module.exports = { createOrchestrator, DEFAULT_MODULE_TIMEOUT_MS, ...createOrchestrator() };