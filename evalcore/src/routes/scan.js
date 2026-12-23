const express = require('express');
const { validateUrlFormat } = require('../services/urlValidator');
const { followRedirects } = require('../services/redirectChecker');
const { UserError } = require('../services/errors');
const defaultOrchestrator = require('../services/orchestrator');
const defaultRepository = require('../db/scanRepository');
const { requireLogin } = require('../middleware/requireLogin');
const { verifyCsrf } = require('../middleware/csrf');
const { presentResults, presentSummary, presentPages } = require('../services/resultPresenter');
const { buildReport } = require('../report/reportModel');
const { renderHtml, reportFileName } = require('../report/renderHtml');
const { renderPdf: defaultRenderPdf } = require('../report/renderPdf');
const { deletionText, RETENTION_DAYS } = require('../services/retention');
const { scanCard, resultsView, findingsView, recommendationsView } = require('../services/pageData');

// The scan belongs to the person who is logged in.
const sessionUserId = (req) => req.session.userId;

// The parts can be replaced, so the tests can use fake ones.
function createScanRouter({
  followRedirectsFn = followRedirects,
  orchestrator = defaultOrchestrator,
  repository = defaultRepository,
  getUserId = sessionUserId,
  renderPdf = defaultRenderPdf,
  logger = console,
} = {}) {
  const router = express.Router();

  // The latest scans of the person, for the home page. A problem here must never break the page.
  async function recentScans(req, limit) {
    if (typeof repository.listScansForUser !== 'function') return [];
    try {
      const userId = await getUserId(req);
      return (await repository.listScansForUser(userId, limit)).slice(0, limit).map(scanCard);
    } catch (err) {
      logger.error(err);
      return [];
    }
  }

  // The home page. A logged-in person sees the form and the recent scans.
  // Anyone else sees a short text with the links to log in or register.
  router.get('/', async (req, res) => {
    const recent = req.session && req.session.userId ? await recentScans(req, 2) : [];
    res.render('index', { error: null, url: '', recent, notice: req.query.deleted === '1' ? 'The scan was deleted.' : null });
  });

  // All the scans of the person.
  router.get('/scans', requireLogin(), async (req, res) => {
    const scans = await recentScans(req, 100);
    res.render('scans', { scans, retentionDays: RETENTION_DAYS });
  });

  // The user submits an address. Only a logged-in person can do this, and the form
  // must carry its token (protection against CSRF).
  router.post('/scan', requireLogin(), verifyCsrf, async (req, res) => {
    const input = typeof req.body.url === 'string' ? req.body.url.slice(0, 2048) : '';

    // Check the shape of the address.
    const format = validateUrlFormat(input);
    if (!format.ok) {
      return res.status(400).render('index', { error: format.error, url: input, recent: [], notice: null });
    }

    try {
      // Check the address and every redirect.
      const finalUrl = await followRedirectsFn(format.url);

      // Save the scan, for the logged-in person, and start it in the background.
      const userId = await getUserId(req);
      const scan = await orchestrator.startScan({ userId, startUrl: format.url, finalUrl });

      // Redirect to the status page. If the user refreshes that page,
      // the form is not sent again.
      return res.redirect(303, `/scan/${scan.id}`);
    } catch (err) {
      if (err instanceof UserError) {
        return res.status(400).render('index', { error: err.message, url: input, recent: [], notice: null });
      }
      logger.error(err);
      return res
        .status(500)
        .render('index', { error: 'Something went wrong. Please try again.', url: input, recent: [], notice: null });
    }
  });

  // Opens the scan of the logged-in person. Returns { scan, rows } or null after it has answered (not found, or not finished yet).
  async function openScan(req, res, { needDone = false } = {}) {
    const userId = await getUserId(req);
    const scan = await repository.getScanForUser(req.params.id, userId);
    if (!scan) {
      res.status(404).render('not-found');
      return null;
    }
    if (needDone && scan.status !== 'done') {
      res.redirect(303, `/scan/${scan.id}`);
      return null;
    }
    const rows = scan.status === 'done' ? await repository.getResults(scan.id) : [];
    if (needDone && rows.length === 0) {
      res.redirect(303, `/scan/${scan.id}`);
      return null;
    }
    return { scan, rows };
  }

  // The page of one scan. Only the owner can open it. While the scan runs it shows the progress, when it is finished it shows the results.
  router.get('/scan/:id', requireLogin(), async (req, res) => {
    const opened = await openScan(req, res);
    if (!opened) return undefined;
    const { scan, rows } = opened;
    const card = scanCard(scan);
    if (scan.status !== 'done') {
      return res.render('scan-progress', { scan, card, deleteOn: deletionText(scan), retentionDays: RETENTION_DAYS });
    }
    const model = rows.length > 0 ? buildReport({ scan, rows }) : null;
    return res.render('results', {
      scan,
      card,
      view: model ? resultsView(model) : null,
      results: presentResults(rows),
      summary: presentSummary(rows),
      pages: presentPages(scan),
      deleteOn: deletionText(scan),
      retentionDays: RETENTION_DAYS,
    });
  });

  // The findings of a finished scan, grouped by severity. "?category=Security" shows one area.
  router.get('/scan/:id/findings', requireLogin(), async (req, res) => {
    const opened = await openScan(req, res, { needDone: true });
    if (!opened) return undefined;
    const model = buildReport({ scan: opened.scan, rows: opened.rows });
    const evidence = new Map();
    for (const row of presentResults(opened.rows)) {
      if (row.evidence.length > 0) evidence.set(row.code, { groups: row.evidence, count: row.evidenceCount });
    }
    return res.render('findings', { scan: opened.scan, card: scanCard(opened.scan), view: findingsView(model, req.query.category, evidence) });
  });

  // The recommendations of a finished scan.
  router.get('/scan/:id/recommendations', requireLogin(), async (req, res) => {
    const opened = await openScan(req, res, { needDone: true });
    if (!opened) return undefined;
    const model = buildReport({ scan: opened.scan, rows: opened.rows });
    return res.render('recommendations', { scan: opened.scan, card: scanCard(opened.scan), items: recommendationsView(model) });
  });

  // The page where the person chooses PDF or HTML. The downloads themselves are below.
  router.get('/scan/:id/report', requireLogin(), async (req, res) => {
    const opened = await openScan(req, res, { needDone: true });
    if (!opened) return undefined;
    const model = buildReport({ scan: opened.scan, rows: opened.rows });
    return res.render('report', { scan: opened.scan, card: scanCard(opened.scan), model, view: resultsView(model), retentionDays: RETENTION_DAYS, deleteOn: deletionText(opened.scan) });
  });

  // The report of a finished scan, as a download (HTML or PDF). Only the owner can get it.
  // Returns the report model, or null after it has answered with an error.
  async function reportModelFor(req, res) {
    const userId = await getUserId(req);
    const scan = await repository.getScanForUser(req.params.id, userId);
    if (!scan) {
      res.status(404).render('not-found');
      return null;
    }
    const rows = scan.status === 'done' ? await repository.getResults(scan.id) : [];
    if (scan.status !== 'done' || rows.length === 0) {
      res.status(409).render('error', {
        title: 'The report is not ready',
        message: 'The report can be downloaded when the scan is finished and has results.',
      });
      return null;
    }
    return buildReport({ scan, rows });
  }

  router.get('/scan/:id/report.html', requireLogin(), async (req, res) => {
    const model = await reportModelFor(req, res);
    if (!model) return undefined;
    res.set({
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Disposition': `attachment; filename="${reportFileName(model, 'html')}"`,
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
    });
    return res.send(renderHtml(model));
  });

  router.get('/scan/:id/report.pdf', requireLogin(), async (req, res) => {
    const model = await reportModelFor(req, res);
    if (!model) return undefined;
    try {
      const pdf = await renderPdf(renderHtml(model));
      res.set({
        'Content-Type': 'application/pdf',
        'Content-Disposition': `attachment; filename="${reportFileName(model, 'pdf')}"`,
        'Cache-Control': 'no-store',
      });
      return res.send(pdf);
    } catch (err) {
      if (err instanceof UserError) {
        return res.status(503).render('error', { title: 'The PDF could not be made', message: err.message });
      }
      logger.error(err);
      return res.status(500).render('error', {
        title: 'The PDF could not be made',
        message: 'Something went wrong while making the PDF. You can still download the HTML report.',
      });
    }
  });

  // The user deletes a scan. Only the owner can do it (another person gets "not found"), the form must carry its token, and a scan
  // that is still running cannot be deleted.
  router.post('/scan/:id/delete', requireLogin(), verifyCsrf, async (req, res) => {
    const userId = await getUserId(req);
    const scan = await repository.getScanForUser(req.params.id, userId);
    if (!scan) {
      return res.status(404).render('not-found');
    }
    if (scan.status === 'queued' || scan.status === 'running') {
      return res.status(409).render('error', { title: 'The scan is still running', message: 'A scan can be deleted when it is finished.' });
    }
    try {
      await repository.deleteScanForUser(scan.id, userId);
    } catch (err) {
      logger.error(err);
      return res.status(500).render('error', { title: 'The scan could not be deleted', message: 'Something went wrong. Please try again.' });
    }
    return res.redirect(303, '/?deleted=1');
  });

  // The small answer that the status page asks for while the scan is running.
  router.get('/scan/:id/status', requireLogin({ json: true }), async (req, res) => {
    const userId = await getUserId(req);
    const scan = await repository.getScanForUser(req.params.id, userId);
    res.set('Cache-Control', 'no-store');
    if (!scan) {
      return res.status(404).json({ error: 'Not found' });
    }
    return res.json({ status: scan.status, errorMessage: scan.error_message });
  });

  return router;
}

module.exports = { createScanRouter };