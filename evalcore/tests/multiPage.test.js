// The scan of a whole website (up to five pages): page discovery, the score of the website, the lighter tests of the other pages,
// and the orchestrator that puts it together. No browser and no network are used.
const { discoverPages, pickCandidates, DISCOVERY } = require('../src/services/pageDiscovery');
const { scoreSite, roundScore, SITE_WIDE } = require('../src/scoring/siteScore');
const { createOrchestrator } = require('../src/services/orchestrator');
const { createSecurityModule } = require('../src/modules/securityModule');
const { createPerformanceModule } = require('../src/modules/performanceModule');
const { UserError } = require('../src/services/errors');

const start = new URL('https://www.shop.example/');
const link = (href, area = 'other', text = '') => ({ href, area, text });

describe('pickCandidates', () => {
  const pick = (links) => pickCandidates(links, { startUrl: start, finalUrl: start }).map((url) => url.href);

  test('keeps only normal pages of the same website, once each, and never the submitted page itself', () => {
    const result = pick([
      link('/'), link('/index'), link('#top'), link('mailto:a@b.c'), link('tel:123'), link('javascript:void(0)'),
      link('https://other.example/contact'), link('/files/report.pdf'), link('/logo.png'),
      link('/contact'), link('/contact/'), link('/contact#form'), link('https://shop.example/about'),
    ]);
    expect(result).toEqual(expect.arrayContaining(['https://www.shop.example/contact', 'https://shop.example/about']));
    expect(result.filter((href) => href.includes('/contact'))).toHaveLength(1);
    expect(result.some((href) => href.includes('other.example') || href.endsWith('.pdf') || href.endsWith('.png'))).toBe(false);
    expect(result).not.toContain('https://www.shop.example/');
  });

  test('prefers the menu and the footer, and pages like contact and services', () => {
    const result = pick([link('/random-page', 'other'), link('/team', 'footer'), link('/services', 'nav', 'Our services'), link('/contact', 'footer', 'Contact us')]);
    expect(result[0]).toBe('https://www.shop.example/services');
    expect(result.indexOf('https://www.shop.example/contact')).toBeLessThan(result.indexOf('https://www.shop.example/random-page'));
  });

  test('leaves out login, cart and search pages, and handles bad input', () => {
    const result = pick([link('/login', 'nav'), link('/cart', 'nav'), link('/search?q=x', 'nav'), link('/about', 'nav'), null, { href: 5 }, link('http://')]);
    expect(result).toEqual(['https://www.shop.example/about']);
    expect(pickCandidates(undefined, { startUrl: start, finalUrl: start })).toEqual([]);
  });

  test('is limited to the most candidates', () => {
    const many = Array.from({ length: 40 }, (_, i) => link(`/p${i}`, 'nav'));
    expect(pick(many)).toHaveLength(DISCOVERY.maxCandidates);
  });
});

describe('discoverPages', () => {
  const links = [link('/contact', 'nav'), link('/services', 'nav'), link('/privacy', 'footer'), link('/about', 'nav'), link('/news', 'footer'), link('/broken', 'nav')];
  const deps = (over = {}) => ({
    withPage: async () => links,
    resolve: async (url) => url,
    request: async () => ({ status: 200 }),
    ...over,
  });

  test('returns at most four other pages, and skips none when all work', async () => {
    const found = await discoverPages({ startUrl: start, finalUrl: start }, deps());
    expect(found.pages).toHaveLength(4);
    expect(found.skipped).toEqual([]);
  });

  test('lists a page that cannot be used with the reason, and takes the next one', async () => {
    const found = await discoverPages({ startUrl: start, finalUrl: start }, deps({
      resolve: async (url) => {
        if (url.pathname === '/contact') throw new UserError('This address is not allowed.');
        if (url.pathname === '/services') return new URL('https://elsewhere.example/services');
        return url;
      },
      request: async (url) => ({ status: url.pathname === '/privacy' ? 404 : 200 }),
    }));
    expect(found.pages.map((url) => url.pathname)).toEqual(['/about', '/news', '/broken']);
    expect(found.skipped).toEqual([
      { url: 'https://www.shop.example/contact', reason: 'This address is not allowed.' },
      { url: 'https://www.shop.example/services', reason: 'The page leads to another website.' },
      { url: 'https://www.shop.example/privacy', reason: 'The page answered with an error (status 404).' },
    ]);
  });

  test('shows a safe reason, not the text of an unknown error', async () => {
    const found = await discoverPages({ startUrl: start, finalUrl: start }, deps({ resolve: async () => { throw new Error('ECONNRESET 10.0.0.1'); } }));
    expect(found.pages).toEqual([]);
    expect(found.skipped.every((entry) => entry.reason === 'The page could not be reached.')).toBe(true);
    expect(JSON.stringify(found)).not.toContain('10.0.0.1');
  });

  test('a page that redirects to a page that is already used is counted once', async () => {
    const found = await discoverPages({ startUrl: start, finalUrl: start }, deps({
      withPage: async () => [link('/a', 'nav'), link('/b', 'nav')],
      resolve: async () => new URL('https://www.shop.example/same'),
    }));
    expect(found.pages).toHaveLength(1);
  });

  test('when the links cannot be read, the scan continues with the submitted page', async () => {
    const found = await discoverPages({ startUrl: start, finalUrl: start }, deps({ withPage: async () => { throw new Error('browser crashed'); } }));
    expect(found.pages).toEqual([]);
    expect(found.note).toMatch(/only the submitted page/);
  });

  test('says so when the page has no other links', async () => {
    const found = await discoverPages({ startUrl: start, finalUrl: start }, deps({ withPage: async () => [] }));
    expect(found.note).toMatch(/No other pages/);
  });
});

describe('scoreSite', () => {
  const run = (url, role, scores, extra = {}) => ({
    url, role,
    results: Object.entries(scores).map(([code, value]) => (value === 'na'
      ? { criterionCode: code, details: { measured: true, applicable: false } }
      : { criterionCode: code, measuredValue: value, details: { measured: true, ...(extra[code] || {}) } })),
  });

  test('one page gives the same result as the Scoring Engine', () => {
    const only = scoreSite([run('https://a.example/', 'main', { A1: 100, A2: 40 })]);
    expect(only.results.map((r) => [r.criterionCode, r.score])).toEqual([['A1', 5], ['A2', 2]]);
    expect(only.results[0].details.worstPage).toBeUndefined();
    expect(only.pages).toHaveLength(1);
  });

  test('the score of the website is the average of the pages, rounded, and the lowest page is named', () => {
    const site = scoreSite([
      run('https://a.example/', 'main', { A1: 100 }), // 5
      run('https://a.example/x', 'extra', { A1: 60 }), // 2 or so
      run('https://a.example/y', 'extra', { A1: 100 }), // 5
    ]);
    const a1 = site.results.find((r) => r.criterionCode === 'A1');
    const scores = site.pages.map((p) => p.scores.A1);
    expect(a1.score).toBe(roundScore(scores.reduce((a, b) => a + b, 0) / 3));
    expect(a1.details.worstPage).toEqual({ url: 'https://a.example/x', score: Math.min(...scores) });
    expect(a1.details.pageCount).toBe(3);
    expect(a1.details.scoring.basis).toMatch(/Average of 3 pages/);
    expect(site.summary.overall).not.toBeNull();
  });

  test('a page where the criterion is not applicable or not measured is left out, never counted as 0', () => {
    const site = scoreSite([
      run('https://a.example/', 'main', { A1: 100 }),
      run('https://a.example/x', 'extra', { A1: 'na' }),
      { url: 'https://a.example/y', role: 'extra', results: [{ criterionCode: 'A1', note: 'could not be measured', details: { measured: false, reason: 'x' } }] },
    ]);
    const a1 = site.results.find((r) => r.criterionCode === 'A1');
    expect(a1.score).toBe(5);
    expect(a1.details.worstPage).toBeUndefined();
    expect(a1.details.pageCount).toBeUndefined();
  });

  test('site-wide criteria come from the submitted page only', () => {
    expect(SITE_WIDE).toEqual(['A16', 'A18', 'A19', 'A20']);
    const site = scoreSite([
      run('https://a.example/', 'main', { A19: 'na', A16: 100 }),
      run('https://a.example/x', 'extra', { A16: 0 }),
    ]);
    expect(site.results.find((r) => r.criterionCode === 'A16').details.worstPage).toBeUndefined();
    expect(site.results.find((r) => r.criterionCode === 'A16').score).toBe(site.pages[0].scores.A16);
  });

  test('when the submitted page has no score for a criterion, another page can give it', () => {
    const site = scoreSite([
      { url: 'https://a.example/', role: 'main', results: [{ criterionCode: 'A2', details: { measured: false, reason: 'x' } }] },
      run('https://a.example/x', 'extra', { A2: 90 }),
    ]);
    expect(typeof site.results.find((r) => r.criterionCode === 'A2').score).toBe('number');
  });

  test('rounds half up', () => {
    expect([roundScore(2.5), roundScore(2.49), roundScore(3.5)]).toEqual([3, 2, 4]);
  });
});

describe('the lighter tests of the other pages', () => {
  const extra = (address) => ({ scanId: 's', startUrl: new URL(address), finalUrl: new URL(address), pageRole: 'extra' });
  const goodHeaders = { 'content-security-policy': ["default-src 'self'"], 'x-frame-options': ['DENY'], 'strict-transport-security': ['max-age=31536000'], 'x-content-type-options': ['nosniff'], 'referrer-policy': ['no-referrer'], 'permissions-policy': ['camera=()'] };

  test('Security reads only the headers (A17) of another page: no HTTPS test, no ZAP, no privacy check', async () => {
    const calls = [];
    const mod = createSecurityModule({
      tls: async () => { calls.push('tls'); return {}; },
      http: async () => { calls.push('http'); return {}; },
      headers: async (url) => { calls.push(url.href); return { kind: 'ok', status: 200, headers: goodHeaders, cookies: [] }; },
      zap: async () => { calls.push('zap'); return {}; },
      privacy: async () => { calls.push('privacy'); return {}; },
    });
    const results = await mod.run(extra('https://shop.example/contact'));
    expect(calls).toEqual(['https://shop.example/contact']);
    expect(results.map((r) => r.criterionCode)).toEqual(['A17']);
    expect(typeof results[0].measuredValue).toBe('number');
  });

  test('Security says "could not be measured" when another page does not answer', async () => {
    const mod = createSecurityModule({ headers: async () => ({ kind: 'unreachable' }), zap: false, privacy: false });
    const [a17] = await mod.run(extra('https://shop.example/contact'));
    expect(a17.criterionCode).toBe('A17');
    expect(a17.details.measured).toBe(false);
  });

  test('Performance runs one Lighthouse run and one INP run on another page, and the usual number on the submitted page', async () => {
    const seen = [];
    const summary = { finalUrl: 'https://shop.example/', audits: {}, categories: {} };
    const make = () => createPerformanceModule({
      withPage: async (address, work) => work({ page: {}, newPage: async () => ({ close: async () => {} }) }),
      lighthouse: async () => summary,
      mobile: async () => ({ ok: false }),
      inp: async (page, address, options) => { seen.push(options); return { runs: [] }; },
      field: async () => null,
    });
    await make().run(extra('https://shop.example/x')).catch(() => {});
    await make().run({ scanId: 's', startUrl: start, finalUrl: start, pageRole: 'main' }).catch(() => {});
    expect(seen[0]).toMatchObject({ limits: { maxRuns: 1 } });
    expect(seen[1].limits).toBeUndefined();
  });
});

describe('the orchestrator with several pages', () => {
  const urls = { startUrl: new URL('https://shop.example/'), finalUrl: new URL('https://shop.example/') };
  const fakeRepository = () => {
    const repo = { saved: null, done: null, failed: null,
      async markRunning() { return true; },
      async saveResults(id, results) { repo.saved = results; },
      async markDone(id, data) { repo.done = data; return true; },
      async markFailed(id, message) { repo.failed = message; return true; } };
    return repo;
  };
  const logger = { error: jest.fn() };
  // A module whose A1 measured value depends on the page: the submitted page 100, /bad 40, others 100.
  const seenContexts = [];
  const pageModule = {
    name: 'Accessibility', dimension: 'Accessibility', criteria: ['A1', 'A16'].filter(Boolean),
    async run(context) {
      seenContexts.push([context.finalUrl.pathname, context.pageRole]);
      if (context.finalUrl.pathname === '/dead') throw new Error('crashed');
      const value = context.finalUrl.pathname === '/bad' ? 40 : 100;
      return context.pageRole === 'main'
        ? [{ criterionCode: 'A1', measuredValue: value, details: { measured: true } }]
        : [{ criterionCode: 'A1', measuredValue: value, details: { measured: true } }];
    },
  };
  const orchestrator = (repo, discover) => createOrchestrator({ repository: repo, getModulesFn: () => [pageModule], discoverPagesFn: discover, logger });

  test('without discovery, only the submitted page is evaluated (as before)', async () => {
    const repo = fakeRepository();
    const outcome = await orchestrator(repo, null).runScan({ scanId: 's', ...urls });
    expect(outcome).toMatchObject({ status: 'done', pageCount: 1 });
    expect(repo.done.pages.evaluated).toHaveLength(1);
    expect(repo.done.pages.skipped).toEqual([]);
  });

  test('evaluates the other pages, scores the website from all pages, and saves the page list', async () => {
    const repo = fakeRepository();
    seenContexts.length = 0;
    const discover = async () => ({ pages: [new URL('https://shop.example/bad'), new URL('https://shop.example/dead'), new URL('https://shop.example/ok')], skipped: [{ url: 'https://shop.example/gone', reason: 'The page answered with an error (status 404).' }], note: null });
    const outcome = await orchestrator(repo, discover).runScan({ scanId: 's', ...urls });
    expect(outcome).toMatchObject({ status: 'done', pageCount: 3 });
    expect(seenContexts).toEqual([['/', 'main'], ['/bad', 'extra'], ['/dead', 'extra'], ['/ok', 'extra']]);
    expect(repo.done.pages.evaluated.map((p) => p.url)).toEqual(['https://shop.example/', 'https://shop.example/bad', 'https://shop.example/ok']);
    expect(repo.done.pages.skipped).toEqual([
      { url: 'https://shop.example/gone', reason: 'The page answered with an error (status 404).' },
      { url: 'https://shop.example/dead', reason: 'The tests on this page did not finish.' },
    ]);
    const a1 = repo.saved.find((r) => r.criterionCode === 'A1');
    expect(a1.details.worstPage).toEqual({ url: 'https://shop.example/bad', score: expect.any(Number) });
    expect(repo.done.overallScore).not.toBeNull();
  });

  test('a problem while finding the other pages does not stop the scan', async () => {
    const repo = fakeRepository();
    const outcome = await orchestrator(repo, async () => { throw new Error('boom'); }).runScan({ scanId: 's', ...urls });
    expect(outcome.status).toBe('done');
    expect(repo.done.pages.note).toMatch(/only the submitted page/);
  });

  test('the other pages are only searched for after the submitted page was evaluated, and not at all when everything failed', async () => {
    const repo = fakeRepository();
    const discover = jest.fn(async () => ({ pages: [], skipped: [] }));
    const failing = { ...pageModule, async run() { throw new Error('x'); } };
    const outcome = await createOrchestrator({ repository: repo, getModulesFn: () => [failing], discoverPagesFn: discover, logger }).runScan({ scanId: 's', ...urls });
    expect(outcome.status).toBe('failed');
    expect(discover).not.toHaveBeenCalled();
  });
});

describe('the pages in the report and on the status page', () => {
  const { buildReport } = require('../src/report/reportModel');
  const { renderHtml } = require('../src/report/renderHtml');
  const { presentPages, presentResult } = require('../src/services/resultPresenter');
  const pages = {
    evaluated: [
      { url: 'https://shop.example/', role: 'main', overall: 4, scores: { A1: 5, A17: 4 } },
      { url: 'https://shop.example/<b>x', role: 'extra', overall: 2, scores: { A1: 1, A17: 3 } },
    ],
    skipped: [{ url: 'https://shop.example/gone', reason: 'The page answered with an error (status 404).' }],
    note: null,
  };
  const row = { code: 'A1', dimension: 'Accessibility', name: 'Alternative text for all images', measured_value: 50, score: 3, note: null,
    details: { measured: true, pageCount: 2, worstPage: { url: 'https://shop.example/<b>x', score: 1 }, scoring: { status: 'scored', basis: 'Average of 2 pages (5, 1), rounded to 3.' } } };
  const scan = { url: 'https://shop.example/', final_url: 'https://shop.example/', status: 'done', created_at: new Date(), pages };

  test('the report lists the pages, the pages that could not be opened, the table of scores and the lowest page', () => {
    const model = buildReport({ scan, rows: [row] });
    expect(model.pages).toMatchObject({ multi: true, count: 2 });
    const html = renderHtml(model);
    expect(html).toContain('Pages Evaluated');
    expect(html).toContain('(the submitted page)');
    expect(html).toContain('Pages That Could Not Be Evaluated');
    expect(html).toContain('status 404');
    expect(html).toContain('Table 1A: Score of Each Page');
    expect(html).toContain('The lowest score was 1 / 5');
    expect(html).not.toContain('<b>x'); // the text of another website is escaped
  });

  test('a scan of one page (or an older scan) says that one page was evaluated', () => {
    const model = buildReport({ scan: { ...scan, pages: null }, rows: [row] });
    expect(model.pages).toMatchObject({ multi: false, count: 1 });
    const html = renderHtml(model);
    expect(html).toContain('One page was evaluated');
    expect(html).toContain('Only the submitted page was evaluated');
    expect(html).not.toContain('Table 1A');
  });

  test('the status page gets the same list, and the note of a criterion names the lowest page', () => {
    expect(presentPages(scan)).toMatchObject({ multi: true, count: 2, skipped: [{ reason: expect.stringContaining('404') }] });
    expect(presentPages({ pages: null })).toMatchObject({ multi: false, count: 0 });
    expect(presentResult(row).scoreNote).toContain('Lowest: 1 of 5 on https://shop.example/<b>x');
  });
});

describe('the status page uses the same clear sentences as the report', () => {
  const { presentResult } = require('../src/services/resultPresenter');
  const base = { dimension: 'Usability', name: 'Visibility of system status and feedback' };

  test('A6 to A10 show the description of the level, without "AI rubric level"', () => {
    const view = presentResult({ ...base, code: 'A6', measured_value: 3, score: 3, note: null,
      details: { measurement: { unit: 'rubric' }, reason: 'The search box shows no message after a search.', scoring: { status: 'scored', basis: 'AI rubric level 3' } } });
    expect(view.finding).toContain('The search box shows no message after a search.');
    expect(JSON.stringify(view)).not.toMatch(/AI rubric level/i);
    expect(view.scoreNote).toBe('');
    expect(view.valueText).toBe('3 of 5 (AI assessment)');
  });

  test('a measured criterion gets a sentence, and the raw note is dropped when the sentence says it', () => {
    const view = presentResult({ dimension: 'Performance', code: 'A11', name: 'LCP', measured_value: 5.1, score: 2, note: 'Measured on a slow connection.', details: { measurement: { unit: 'seconds' }, scoring: { status: 'scored', basis: '5.1 s' } } });
    expect(view.finding).toMatch(/5\.1 seconds/);
    expect(view.note).toBe('Measured on a slow connection.'); // A11 keeps its note (how far the value can be trusted)
    const a1 = presentResult({ dimension: 'Accessibility', code: 'A1', name: 'Alt text', measured_value: 60, score: 2, note: 'old note', details: { measurement: { unit: 'percent' }, scoring: { status: 'scored', basis: '60%' } } });
    expect(a1.finding).not.toBe('');
    expect(a1.note).toBe('');
  });

  test('a criterion without a sentence keeps its note', () => {
    const view = presentResult({ dimension: 'Security', code: 'A18', name: 'Injection', measured_value: null, score: null, note: 'Not scored in a passive scan.', details: { measured: false, reason: 'passive', scoring: { status: 'not-measured', reason: 'passive' } } });
    expect(view.note).toBe('Not scored in a passive scan.');
  });
});
