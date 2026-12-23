// Tests for the calculation of the INP and for the safety rules (no browser needed).
const {
  measureInp, groupInteractions, computeInp, decideRequest, createRequestGuard, emulationFor, formatInpText, summarizeResult, collectorScript, drainScript, quietScript, planScript, blurScript, LIMITS, INP_FLOOR_MS, EMULATION,
} = require('../src/browser/inpMeasure');
const { parseArgs } = require('../src/browser/checkInp');

// An entry as the page collects it: name, interaction id, start, duration, processing start and end.
const entry = (id, d, extra = {}) => ({ n: 'click', id, st: 1000, d, ps: 1010, pe: 1010 + Math.min(d, 40), ...extra });
const interaction = (durationMs) => ({ durationMs });

describe('groupInteractions', () => {
  test('makes one interaction from the entries with the same id', () => {
    const list = groupInteractions([entry(5, 40, { n: 'pointerdown' }), entry(5, 80, { n: 'click' }), entry(5, 64, { n: 'pointerup' })]);
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ id: 5, event: 'click', durationMs: 80 });
  });

  test('ignores entries without an interaction id (mouse moves, hover)', () => {
    expect(groupInteractions([entry(0, 500), entry(undefined, 500), entry(-3, 500), { n: 'x', id: 'a', d: 9 }])).toEqual([]);
  });

  test('splits the time into waiting, handlers and drawing', () => {
    const [one] = groupInteractions([{ n: 'click', id: 1, st: 100, d: 200, ps: 150, pe: 270 }]);
    expect(one).toMatchObject({ durationMs: 200, inputDelayMs: 50, processingMs: 120, presentationMs: 30 });
    expect(one.inputDelayMs + one.processingMs + one.presentationMs).toBe(one.durationMs);
  });

  test('if the entries have the same duration, the one with the longest handlers describes the interaction', () => {
    const list = groupInteractions([
      { n: 'pointerdown', id: 9, st: 0, d: 256, ps: 1, pe: 1 },
      { n: 'click', id: 9, st: 0, d: 256, ps: 1, pe: 251 },
      { n: 'pointerup', id: 9, st: 0, d: 256, ps: 2, pe: 2 },
    ]);
    expect(list[0]).toMatchObject({ event: 'click', processingMs: 250 });
  });

  test('orders the interactions by time and rounds to whole milliseconds', () => {
    const list = groupInteractions([entry(2, 50, { st: 3000.4, ps: 3000.4, pe: 3010.6 }), entry(1, 90, { st: 1000.2, ps: 1001.9, pe: 1050.1 })]);
    expect(list.map((x) => x.id)).toEqual([1, 2]);
    for (const item of list) for (const key of ['startTime', 'durationMs', 'inputDelayMs', 'processingMs', 'presentationMs']) expect(Number.isInteger(item[key])).toBe(true);
  });

  test('strange input does not break it', () => {
    expect(groupInteractions(undefined)).toEqual([]);
    expect(groupInteractions([null, 5, 'x', {}, { id: 4 }, { id: 4, d: NaN }])).toEqual([]);
    expect(groupInteractions([{ id: 4, d: 40 }])[0].durationMs).toBe(40);
  });
});

describe('computeInp', () => {
  test('is the longest interaction when there are fewer than 50', () => {
    expect(computeInp([interaction(40), interaction(312), interaction(96)])).toBe(312);
    expect(computeInp([interaction(24)])).toBe(24);
  });

  test('has no value without interactions', () => {
    expect(computeInp([])).toBeNull();
    expect(computeInp(undefined)).toBeNull();
    expect(computeInp([null, { durationMs: NaN }])).toBeNull();
  });

  test('ignores one more of the longest interactions for every 50 interactions', () => {
    const many = (count, slow) => [...slow.map(interaction), ...Array.from({ length: count - slow.length }, () => interaction(40))];
    expect(computeInp(many(49, [900, 800]))).toBe(900);
    expect(computeInp(many(50, [900, 800, 700]))).toBe(800);
    expect(computeInp(many(99, [900, 800, 700]))).toBe(800);
    expect(computeInp(many(100, [900, 800, 700]))).toBe(700);
  });

  test('does not change the list that it gets', () => {
    const list = [interaction(10), interaction(30), interaction(20)];
    computeInp(list);
    expect(list.map((x) => x.durationMs)).toEqual([10, 30, 20]);
  });
});

describe('decideRequest (what is stopped while the interactions run)', () => {
  test('stops the navigation of the page itself', () => {
    expect(decideRequest({ method: 'GET', isNavigation: true, isMainFrame: true })).toBe('navigation');
    expect(decideRequest({ method: 'POST', isNavigation: true, isMainFrame: true })).toBe('navigation');
  });

  test('stops every request that writes', () => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE', 'post', 'TRACE', 'CONNECT']) {
      expect(decideRequest({ method, isNavigation: false, isMainFrame: true })).toBe('write');
    }
  });

  test('allows reads, also of frames inside the page', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS', 'get']) expect(decideRequest({ method, isNavigation: false, isMainFrame: true })).toBe('allow');
    expect(decideRequest({ method: 'GET', isNavigation: true, isMainFrame: false })).toBe('allow');
  });

  test('stops a form that is sent into a frame', () => {
    expect(decideRequest({ method: 'POST', isNavigation: true, isMainFrame: false })).toBe('write');
  });
});

describe('createRequestGuard', () => {
  const fakePage = () => {
    const handlers = [];
    const main = {};
    return {
      handlers,
      main,
      interception: [],
      mainFrame: () => main,
      url: () => 'https://example.com/page',
      on: (name, fn) => handlers.push([name, fn]),
      off(name, fn) {
        const at = handlers.findIndex(([n, f]) => n === name && f === fn);
        if (at >= 0) handlers.splice(at, 1);
      },
      async setRequestInterception(value) {
        this.interception.push(value);
      },
    };
  };
  const fakeRequest = (page, { method = 'GET', navigation = false, main = true, url = 'https://example.com/a/b?secret=1' } = {}) => {
    const calls = [];
    return {
      calls,
      method: () => method,
      url: () => url,
      isNavigationRequest: () => navigation,
      frame: () => (main ? page.main : {}),
      abort: async (reason) => calls.push(`abort:${reason}`),
      continue: async () => calls.push('continue'),
    };
  };

  test('turns the interception on, stops writes and page changes, allows reads, and counts them', async () => {
    const page = fakePage();
    const guard = await createRequestGuard(page);
    expect(page.interception).toEqual([true]);
    const [, onRequest] = page.handlers[0];
    const requests = [
      fakeRequest(page, { method: 'POST' }),
      fakeRequest(page, { navigation: true }),
      fakeRequest(page, { method: 'GET' }),
      fakeRequest(page, { method: 'GET', navigation: true, main: false }),
    ];
    requests.forEach(onRequest);
    expect(requests.map((r) => r.calls)).toEqual([['abort:blockedbyclient'], ['abort:aborted'], ['continue'], ['continue']]);
    expect(guard.stats).toEqual({
      navigations: 1,
      writes: 1,
      list: [
        { kind: 'write', method: 'POST', url: 'https://example.com/a/b' },
        { kind: 'navigation', method: 'GET', url: 'https://example.com/a/b' },
      ],
    });
  });

  test('keeps at most 10 stopped requests in the list, but counts all of them, and never keeps the query part', async () => {
    const page = fakePage();
    const guard = await createRequestGuard(page);
    for (let i = 0; i < 14; i += 1) page.handlers[0][1](fakeRequest(page, { method: 'POST' }));
    expect(guard.stats.writes).toBe(14);
    expect(guard.stats.list).toHaveLength(10);
    expect(JSON.stringify(guard.stats.list)).not.toContain('secret');
  });

  test('a request without a readable address is still stopped and counted', async () => {
    const page = fakePage();
    const guard = await createRequestGuard(page);
    const request = { ...fakeRequest(page, { method: 'put' }), url: () => 'not an address' };
    page.handlers[0][1](request);
    expect(request.calls).toEqual(['abort:blockedbyclient']);
    expect(guard.stats.list).toEqual([{ kind: 'write', method: 'PUT', url: 'unknown' }]);
  });

  test('allows one kind of page change on purpose: a load of the same website, only while it is allowed', async () => {
    const page = fakePage();
    const guard = await createRequestGuard(page);
    const onRequest = page.handlers[0][1];
    const send = (options) => {
      const request = fakeRequest(page, { navigation: true, ...options });
      onRequest(request);
      return request.calls;
    };
    expect(send({})).toEqual(['abort:aborted']);
    guard.allowNavigationTo('https://example.com');
    expect(send({ url: 'https://example.com/page' })).toEqual(['continue']);
    expect(send({ url: 'https://www.example.com/page' })).toEqual(['abort:aborted']);
    expect(send({ url: 'https://other.example.net/' })).toEqual(['abort:aborted']);
    expect(send({ method: 'POST', url: 'https://example.com/page' })).toEqual(['abort:aborted']);
    expect(send({ url: 'not an address' })).toEqual(['abort:aborted']);
    guard.stopAllowingNavigation();
    expect(send({ url: 'https://example.com/page' })).toEqual(['abort:aborted']);
    expect(guard.stats.navigations).toBe(6);
  });

  test('remove() turns the interception off again and stops listening', async () => {
    const page = fakePage();
    const guard = await createRequestGuard(page);
    await guard.remove();
    expect(page.interception).toEqual([true, false]);
    expect(page.handlers).toHaveLength(0);
  });

  test('a request that is already handled by someone else is left alone', async () => {
    const page = fakePage();
    await createRequestGuard(page);
    const request = { ...fakeRequest(page, { method: 'POST' }), isInterceptResolutionHandled: () => true };
    page.handlers[0][1](request);
    expect(request.calls).toEqual([]);
  });
});

describe('the settings', () => {
  test('mobile uses a phone, touch and a processor that is 4 times slower; desktop does not', () => {
    expect(emulationFor('mobile')).toBe(EMULATION.mobile);
    expect(EMULATION.mobile).toMatchObject({ cpuSlowdown: 4, touch: true });
    expect(EMULATION.mobile.viewport).toMatchObject({ width: 412, height: 823, isMobile: true, hasTouch: true });
    expect(EMULATION.mobile.userAgent).toContain('Mobile');
    expect(emulationFor('desktop')).toMatchObject({ cpuSlowdown: 1, touch: false });
    expect(emulationFor('desktop').viewport.hasTouch).toBe(false);
    expect(emulationFor('anything')).toBe(EMULATION.mobile);
  });

  test('the limits are sensible: a few elements, a short time, and an INP floor of 16 ms', () => {
    expect(LIMITS.maxElements).toBeGreaterThanOrEqual(6);
    expect(LIMITS.maxElements).toBeLessThanOrEqual(30);
    expect(LIMITS.deadlineMs).toBeLessThanOrEqual(30000);
    expect(LIMITS.actionTimeoutMs).toBeLessThan(LIMITS.deadlineMs);
    expect(INP_FLOOR_MS).toBe(16);
  });
});

describe('summarizeResult', () => {
  const base = (extra = {}) => ({
    formFactor: 'mobile', cpuSlowdown: 4, interactions: [], planned: 3, candidates: 5, delivered: 0, skipped: [], blocked: { navigations: 1, writes: 2 }, stopped: null, startedMs: Date.now() - 1500, quiet: null, ...extra,
  });
  const item = (durationMs, label = 'Menu') => ({ id: durationMs, durationMs, inputDelayMs: 1, processingMs: 2, presentationMs: 3, kind: 'button', label, tag: 'button', selector: 'button', action: 'tap' });

  test('the INP is the longest interaction, with the slowest three and the counts', () => {
    const r = summarizeResult(base({ interactions: [item(40), item(312, 'Slow'), item(96), item(200)], delivered: 4 }));
    expect(r).toMatchObject({ source: 'event-timing', inpMs: 312, belowFloor: false, interactionCount: 4, note: null, blocked: { navigations: 1, writes: 2 } });
    expect(r.slowest.map((x) => x.durationMs)).toEqual([312, 200, 96]);
    expect(r.plan).toEqual({ candidates: 5, planned: 3 });
  });

  test('interactions that reached the page but were all very fast give 16 ms, marked "or less", with a note', () => {
    const r = summarizeResult(base({ delivered: 5 }));
    expect(r).toMatchObject({ inpMs: 16, belowFloor: true });
    expect(r.note).toBe('All 5 interactions were answered in less than 16 ms.');
  });

  test('a page without anything to use has no value and says why', () => {
    const r = summarizeResult(base({ planned: 0, candidates: 0 }));
    expect(r.inpMs).toBeNull();
    expect(r.note).toBe('The page has no buttons, links or fields that can be used safely, so the INP could not be measured.');
  });

  test('interactions that did not reach the page give no value, not a fast one', () => {
    const r = summarizeResult(base({ planned: 3, delivered: 0 }));
    expect(r.inpMs).toBeNull();
    expect(r.note).toBe('The interactions did not reach the page, so the INP could not be measured.');
  });

  test('if the time ran out before any interaction, the note says so', () => {
    const r = summarizeResult(base({ stopped: 'time' }));
    expect(r.inpMs).toBeNull();
    expect(r.note).toBe('The time limit was reached before an interaction could be measured, so the INP could not be measured.');
  });

  test('a page that was too busy for the tool never gets the fast value and says why', () => {
    const r = summarizeResult(base({ delivered: 2, stopped: 'stalled', stalls: 2 }));
    expect(r.inpMs).toBeNull();
    expect(r.belowFloor).toBe(false);
    expect(r.stalls).toBe(2);
    expect(r.note).toBe('The page was too busy for the tool to get an element ready, so the INP could not be measured.');
  });

  test('the answers to the Escape key are kept apart and do not change the INP', () => {
    const closing = { ...item(900, 'Escape (to close a layer)'), kind: 'key', action: 'key' };
    const r = summarizeResult(base({ interactions: [item(120)], closings: [closing], delivered: 1 }));
    expect(r.inpMs).toBe(120);
    expect(r.interactionCount).toBe(1);
    expect(r.closings).toEqual([closing]);
  });

  test('a stuck page never gets the fast value', () => {
    const r = summarizeResult(base({ delivered: 2, stopped: 'hung' }));
    expect(r.inpMs).toBeNull();
  });

  test('a stuck interaction counts as a long one', () => {
    const r = summarizeResult(base({ interactions: [item(40), item(5000, 'Frozen')], delivered: 1, stopped: 'hung' }));
    expect(r.inpMs).toBe(5000);
    expect(r.stopped).toBe('hung');
  });

  test('keeps at most 40 interactions in the list but calculates with all', () => {
    const many = Array.from({ length: 60 }, (_, i) => item(20 + i));
    const r = summarizeResult(base({ interactions: many, delivered: 60 }));
    expect(r.interactions).toHaveLength(LIMITS.maxListed);
    expect(r.interactionCount).toBe(60);
    expect(r.inpMs).toBe(computeInp(many));
  });

  test('can be saved as JSON', () => {
    const r = summarizeResult(base({ interactions: [item(100)], delivered: 1 }));
    expect(JSON.parse(JSON.stringify(r))).toEqual(r);
  });
});

describe('formatInpText', () => {
  test('writes the value, the safety counts and the slowest interactions', () => {
    const r = summarizeResult({
      formFactor: 'mobile', cpuSlowdown: 4, planned: 2, candidates: 2, delivered: 1, blocked: { navigations: 0, writes: 1 }, stopped: null, startedMs: Date.now() - 2000, quiet: null,
      skipped: [{ kind: 'button', label: 'Hidden', reason: 'covered' }],
      interactions: [{ id: 1, durationMs: 272, inputDelayMs: 14, processingMs: 252, presentationMs: 6, kind: 'button', label: 'Slow button', tag: 'button', selector: 'button', action: 'tap' }],
    });
    const text = formatInpText(r);
    expect(text).toContain('INP: 272 ms');
    expect(text).toContain('1 requests that write data');
    expect(text).toContain('Slow button');
    expect(text).toContain('waiting 14 + handlers 252 + drawing 6');
    expect(text).toContain('skipped: button "Hidden" (covered)');
  });

  test('writes what covers a skipped element, when it is known', () => {
    const r = summarizeResult({
      formFactor: 'mobile', cpuSlowdown: 4, interactions: [], planned: 1, candidates: 1, delivered: 0, blocked: { navigations: 0, writes: 0 }, stopped: null, startedMs: Date.now(), quiet: null,
      skipped: [{ kind: 'link', label: 'Home', reason: 'covered', detail: 'covered by div#banner; before Escape: covered by div#layer' }],
    });
    expect(formatInpText(r)).toContain('skipped: link "Home" (covered: covered by div#banner; before Escape: covered by div#layer)');
  });

  test('writes the requests that were stopped', () => {
    const r = summarizeResult({
      formFactor: 'mobile', cpuSlowdown: 4, interactions: [], planned: 1, candidates: 1, delivered: 0, skipped: [], stopped: null, startedMs: Date.now(), quiet: null,
      blocked: { navigations: 1, writes: 1, list: [{ kind: 'write', method: 'POST', url: 'https://example.com/log' }, { kind: 'navigation', method: 'GET', url: 'https://example.com/next' }] },
    });
    const text = formatInpText(r);
    expect(text).toContain('stopped: write POST https://example.com/log');
    expect(text).toContain('stopped: navigation GET https://example.com/next');
  });

  test('writes the answers to the Escape key as "not counted"', () => {
    const closing = { id: 4, durationMs: 337, inputDelayMs: 3, processingMs: 12, presentationMs: 337, kind: 'key', label: 'Escape (to close a layer)', tag: 'body', selector: 'body', action: 'key' };
    const r = summarizeResult({ formFactor: 'mobile', cpuSlowdown: 4, interactions: [], planned: 1, candidates: 1, delivered: 0, skipped: [], blocked: { navigations: 0, writes: 0 }, stopped: null, startedMs: Date.now(), quiet: null, closings: [closing] });
    expect(formatInpText(r)).toContain('closing a layer (not counted): 337 ms  (waiting 3 + handlers 12 + drawing 337)');
    expect(formatInpText({ ...r, closings: [] })).not.toContain('not counted');
  });

  test('says how many times the page was loaded again', () => {
    const r = summarizeResult({ formFactor: 'mobile', cpuSlowdown: 4, interactions: [], planned: 1, candidates: 1, delivered: 0, skipped: [], blocked: { navigations: 0, writes: 0 }, stopped: null, startedMs: Date.now(), quiet: null, reloads: 1 });
    expect(r.reloads).toBe(1);
    expect(formatInpText(r)).toContain('Page loaded again to clear a layer: 1');
    expect(formatInpText({ ...r, reloads: 0 })).not.toContain('loaded again');
  });

  test('says how many layers were closed with the Escape key', () => {
    const r = summarizeResult({ formFactor: 'mobile', cpuSlowdown: 4, interactions: [], planned: 1, candidates: 1, delivered: 0, skipped: [], blocked: { navigations: 0, writes: 0 }, stopped: null, startedMs: Date.now(), quiet: null, closedLayers: 2 });
    expect(r.closedLayers).toBe(2);
    expect(formatInpText(r)).toContain('Layers closed with the Escape key: 2');
    expect(formatInpText({ ...r, closedLayers: 0 })).not.toContain('Layers closed');
  });

  test('says "not measured" without a value', () => {
    const r = summarizeResult({ formFactor: 'desktop', cpuSlowdown: 1, interactions: [], planned: 0, candidates: 0, delivered: 0, skipped: [], blocked: { navigations: 0, writes: 0 }, stopped: null, startedMs: Date.now(), quiet: null });
    expect(formatInpText(r)).toContain('INP: not measured');
  });
});

// A page that is not a browser: it answers the calls of measureInp with the values that we give it.
function fakeBrowserPage({ boxDelayMs = 0, boxStalls = 0, reloadFails = false, items = [{ kind: 'button', label: 'Menu', tag: 'button', selector: 'button' }], drains = [], box = { x: 0, y: 0, width: 100, height: 40 }, onTop = true, hasTouch = true, settle = async () => {}, coverText = undefined } = {}) {
  const log = { taps: 0, clicks: 0, blurs: 0, reloads: 0, keys: [], rates: [], detached: false, interception: [] };
  let drain = 0;
  let boxCalls = 0;
  const element = { asElement: () => element, evaluate: async (fn) => (fn.name === 'onTopScript' ? (typeof onTop === 'function' ? onTop() : onTop) : fn.name === 'coverScript' ? coverText : undefined), boundingBox: () => (boxCalls++ < boxStalls ? new Promise(() => {}) : boxDelayMs && boxCalls === 1 ? sleep(boxDelayMs).then(() => box) : Promise.resolve(box)) };
  const plan = {
    evaluate: async () => ({ candidates: items.length, items }),
    getProperty: async () => ({ getProperties: async () => new Map(items.map((item, i) => [String(i), element])) }),
  };
  const page = {
    log,
    viewport: () => ({ hasTouch }),
    isClosed: () => false,
    url: () => 'https://example.com/page',
    reload: async () => {
      if (reloadFails) throw new Error('Navigation failed');
      log.reloads += 1;
    },
    waitForNetworkIdle: async () => {},
    mainFrame: () => ({}),
    on: () => {},
    off: () => {},
    setRequestInterception: async (value) => log.interception.push(value),
    createCDPSession: async () => ({ send: async (name, args) => log.rates.push(args.rate), detach: async () => { log.detached = true; } }),
    touchscreen: { tap: async () => { log.taps += 1; } },
    mouse: { click: async () => { log.clicks += 1; } },
    keyboard: { press: async (key) => { log.keys.push(key); } },
    evaluateHandle: async (fn) => (fn === planScript ? plan : null),
    evaluate: async (fn) => {
      if (fn === blurScript) {
        log.blurs += 1;
        return undefined;
      }
      if (fn === drainScript) return drains[Math.min(drain++, drains.length - 1)] || { entries: [], delivered: 0, now: 1 };
      if (fn === collectorScript) return 1;
      if (fn === quietScript) return { waitedMs: 0, quiet: true };
      return settle();
    },
  };
  return page;
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const entries = (id, d) => [{ n: 'click', id, st: 100, d, ps: 110, pe: 100 + d - 8 }];
const FAST_LIMITS = { quietMs: 1, quietMaxMs: 1, settleMs: 1, keyDelayMs: 1 };

describe('measureInp with a pretend page (the flow, without a browser)', () => {
  test('taps on a phone, clicks on a desktop, and measures what the page reports', async () => {
    const phone = fakeBrowserPage({ drains: [{ entries: entries(7, 232), delivered: 2, now: 1 }] });
    const result = await measureInp(phone, { limits: FAST_LIMITS });
    expect(phone.log).toMatchObject({ taps: 1, clicks: 0 });
    expect(result).toMatchObject({ inpMs: 232, belowFloor: false, interactionCount: 1, delivered: 2, stopped: null, formFactor: 'mobile' });
    expect(result.interactions[0]).toMatchObject({ label: 'Menu', kind: 'button', action: 'tap' });

    const desktop = fakeBrowserPage({ hasTouch: false, drains: [{ entries: entries(7, 232), delivered: 2, now: 1 }] });
    await measureInp(desktop, { formFactor: 'desktop', limits: FAST_LIMITS });
    expect(desktop.log).toMatchObject({ taps: 0, clicks: 1 });
  });

  test('a phone setting on a page without touch falls back to the mouse', async () => {
    const page = fakeBrowserPage({ hasTouch: false, drains: [{ entries: entries(7, 100), delivered: 1, now: 1 }] });
    await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log).toMatchObject({ taps: 0, clicks: 1 });
  });

  test('slows the processor for a phone only, and always puts everything back', async () => {
    const phone = fakeBrowserPage({ drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    await measureInp(phone, { limits: FAST_LIMITS });
    expect(phone.log.rates).toEqual([4, 1]);
    expect(phone.log.interception).toEqual([true, false]);
    expect(phone.log.detached).toBe(true);
    const desktop = fakeBrowserPage({ hasTouch: false, drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    await measureInp(desktop, { formFactor: 'desktop', limits: FAST_LIMITS });
    expect(desktop.log.rates).toEqual([1]);
    expect(desktop.log.interception).toEqual([true, false]);
  });

  test('an interaction that left no trace is skipped, and does not give the "fast" value', async () => {
    const page = fakeBrowserPage({ drains: [{ entries: [], delivered: 0, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result.skipped).toEqual([{ kind: 'button', label: 'Menu', reason: 'not delivered' }]);
    expect(result).toMatchObject({ inpMs: null, belowFloor: false });
    expect(result.note).toBe('The interactions did not reach the page, so the INP could not be measured.');
  });

  test('an interaction that reached the page but was too fast for Chrome to write an entry gives 16 ms or less', async () => {
    const page = fakeBrowserPage({ drains: [{ entries: [], delivered: 3, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result).toMatchObject({ inpMs: 16, belowFloor: true, delivered: 3, skipped: [] });
  });

  test('an interaction that Chrome measured counts, also if our counter saw nothing', async () => {
    const page = fakeBrowserPage({ drains: [{ entries: entries(3, 300), delivered: 0, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result).toMatchObject({ inpMs: 300, belowFloor: false });
  });

  test('skips an element that cannot be seen or is covered', async () => {
    const hidden = await measureInp(fakeBrowserPage({ box: null }), { limits: FAST_LIMITS });
    expect(hidden.skipped).toEqual([{ kind: 'button', label: 'Menu', reason: 'not visible' }]);
    const tiny = await measureInp(fakeBrowserPage({ box: { x: 0, y: 0, width: 2, height: 2 } }), { limits: FAST_LIMITS });
    expect(tiny.skipped[0].reason).toBe('not visible');
    const covered = fakeBrowserPage({ onTop: false });
    const result = await measureInp(covered, { limits: FAST_LIMITS });
    expect(result.skipped).toEqual([{ kind: 'button', label: 'Menu', reason: 'covered' }]);
    expect(covered.log.taps + covered.log.clicks).toBe(0);
    expect(result.inpMs).toBeNull();
  });

  test('a layer that covers the element is closed with the Escape key, once, and then the element is used', async () => {
    const answers = [false, true];
    const page = fakeBrowserPage({
      onTop: () => (answers.length > 1 ? answers.shift() : answers[0]),
      drains: [{ entries: [], delivered: 1, now: 1 }, { entries: entries(7, 232), delivered: 2, now: 1 }],
    });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log.keys).toEqual(['Escape']);
    expect(page.log.taps).toBe(1);
    expect(result).toMatchObject({ inpMs: 232, closedLayers: 1, skipped: [], delivered: 1 });
  });

  test('if Escape does not uncover the element, the focus is taken away, once, and then the element is used', async () => {
    const answers = [false, false, true];
    const page = fakeBrowserPage({
      onTop: () => (answers.length > 1 ? answers.shift() : answers[0]),
      drains: [{ entries: [], delivered: 1, now: 1 }, { entries: entries(7, 150), delivered: 2, now: 1 }],
    });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log.keys).toEqual(['Escape']);
    expect(page.log.blurs).toBe(1);
    expect(page.log.taps).toBe(1);
    expect(result).toMatchObject({ inpMs: 150, closedLayers: 1, skipped: [], delivered: 1 });
  });

  test('an element that is not covered is used without Escape or blur', async () => {
    const page = fakeBrowserPage({ drains: [{ entries: entries(7, 150), delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log.keys).toEqual([]);
    expect(page.log.blurs).toBe(0);
    expect(result.closedLayers).toBe(0);
  });

  test('if Escape does not uncover the element, it is skipped, and the Escape key is not proof of a fast page', async () => {
    const page = fakeBrowserPage({ onTop: false, drains: [{ entries: [], delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log.keys).toEqual(['Escape']);
    expect(page.log.blurs).toBe(1);
    expect(page.log.taps + page.log.clicks).toBe(0);
    expect(result).toMatchObject({ inpMs: null, belowFloor: false, delivered: 0, closedLayers: 0 });
    expect(result.skipped).toEqual([{ kind: 'button', label: 'Menu', reason: 'covered' }]);
    expect(Object.keys(result.skipped[0])).not.toContain('detail');
  });

  const twoItems = [
    { kind: 'button', label: 'First', tag: 'button', selector: 'button.a' },
    { kind: 'button', label: 'Second', tag: 'button', selector: 'button.b' },
  ];
  const sequence = (answers) => () => (answers.length > 1 ? answers.shift() : answers[0]);

  test('if a layer cannot be closed, the page is loaded again, the element is found again and used', async () => {
    const page = fakeBrowserPage({
      items: twoItems,
      onTop: sequence([true, false, false, false, true]),
      drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }, { entries: [], delivered: 2, now: 1 }, { entries: entries(2, 150), delivered: 1, now: 1 }],
    });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log.reloads).toBe(1);
    expect(page.log.taps).toBe(2);
    expect(page.log.rates).toEqual([4, 1, 4, 1]);
    expect(result).toMatchObject({ inpMs: 150, reloads: 1, skipped: [], delivered: 2, stopped: null });
    expect(result.interactions.map((x) => x.label)).toEqual(['First', 'Second']);
  });

  test('if the element is still covered after the reload, it is skipped and says so, and there is no second reload for it', async () => {
    const page = fakeBrowserPage({
      items: twoItems,
      coverText: 'covered by div',
      onTop: sequence([true, false]),
      drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }, { entries: [], delivered: 2, now: 1 }],
    });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(page.log.reloads).toBe(1);
    expect(result.reloads).toBe(1);
    expect(result.skipped).toEqual([{ kind: 'button', label: 'Second', reason: 'covered', detail: 'covered by div; before Escape: covered by div; also after loading the page again' }]);
  });

  test('the page is not loaded again when no element was used yet, when the limit is 0, or when little time is left', async () => {
    const fresh = fakeBrowserPage({ onTop: false, drains: [{ entries: [], delivered: 1, now: 1 }] });
    await measureInp(fresh, { limits: FAST_LIMITS });
    expect(fresh.log.reloads).toBe(0);
    for (const limits of [{ maxReloads: 0 }, { reloadMinLeftMs: 1e9 }]) {
      const page = fakeBrowserPage({ items: twoItems, onTop: sequence([true, false]), drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
      const result = await measureInp(page, { limits: { ...FAST_LIMITS, ...limits } });
      expect(page.log.reloads).toBe(0);
      expect(result.reloads).toBe(0);
      expect(result.skipped).toEqual([{ kind: 'button', label: 'Second', reason: 'covered' }]);
    }
  });

  test('the page is loaded again at most as many times as the limit says', async () => {
    const three = [...twoItems, { kind: 'button', label: 'Third', tag: 'button', selector: 'button.c' }];
    // Every use of an element opens a layer that covers the page until the page is loaded again.
    let covered = false;
    const page = fakeBrowserPage({ items: three, onTop: () => !covered, drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    const tap = page.touchscreen.tap;
    page.touchscreen.tap = async () => {
      await tap();
      covered = true;
    };
    const reload = page.reload;
    page.reload = async () => {
      await reload();
      covered = false;
    };
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, maxReloads: 1 } });
    expect(page.log.reloads).toBe(1);
    expect(page.log.taps).toBe(2);
    expect(result.reloads).toBe(1);
    expect(result.skipped.map((x) => x.label)).toEqual(['Third']);
  });

  test('if the reload fails, the measurement ends with "error" and everything is put back', async () => {
    const page = fakeBrowserPage({ items: twoItems, reloadFails: true, onTop: sequence([true, false]), drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result).toMatchObject({ stopped: 'error', reloads: 0, inpMs: 100 });
    expect(page.log.interception).toEqual([true, false]);
    expect(page.log.rates[page.log.rates.length - 1]).toBe(1);
    expect(page.log.detached).toBe(true);
  });

  test('a skipped covered element carries the description of what covers it', async () => {
    const page = fakeBrowserPage({ onTop: false, coverText: 'covered by div#banner', drains: [{ entries: [], delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result.skipped).toEqual([{ kind: 'button', label: 'Menu', reason: 'covered', detail: 'covered by div#banner; before Escape: covered by div#banner' }]);
  });

  test('a slow answer to the Escape key is shown in the report, but it is not part of the INP', async () => {
    const answers = [false, true];
    const page = fakeBrowserPage({
      onTop: () => (answers.length > 1 ? answers.shift() : answers[0]),
      drains: [{ entries: entries(5, 400), delivered: 1, now: 1 }, { entries: entries(6, 80), delivered: 2, now: 1 }],
    });
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result.inpMs).toBe(80);
    expect(result.interactionCount).toBe(1);
    expect(result.interactions.every((x) => x.kind !== 'key')).toBe(true);
    expect(result.closings).toHaveLength(1);
    expect(result.closings[0]).toMatchObject({ kind: 'key', label: 'Escape (to close a layer)', action: 'key', durationMs: 400 });
  });

  test('an element that cannot be made ready in time is skipped, with no time written, and the next element is measured', async () => {
    const page = fakeBrowserPage({ items: twoItems, boxStalls: 1, drains: [{ entries: entries(2, 150), delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, prepareTimeoutMs: 200 } });
    expect(result.skipped).toEqual([{ kind: 'button', label: 'First', reason: 'too slow to prepare' }]);
    expect(result).toMatchObject({ stalls: 1, stopped: null, inpMs: 150, interactionCount: 1 });
    expect(page.log.taps).toBe(1);
    expect(result.interactions.some((x) => x.action === 'stuck')).toBe(false);
  });

  test('after the second stall the measurement stops with "stalled", and no 5000 ms is invented', async () => {
    const page = fakeBrowserPage({ items: twoItems, boxStalls: 2, drains: [{ entries: [], delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, prepareTimeoutMs: 30, actionTimeoutMs: 5000 } });
    expect(result).toMatchObject({ stopped: 'stalled', inpMs: null, belowFloor: false, stalls: 2, interactionCount: 0 });
    expect(result.skipped.map((x) => x.reason)).toEqual(['too slow to prepare', 'too slow to prepare']);
    expect(page.log.taps).toBe(0);
    expect(result.note).toBe('The page was too busy for the tool to get an element ready, so the INP could not be measured.');
  });

  test('the time for getting ready does not count as a frozen page: the page may take longer than the answer limit to be ready', async () => {
    // Getting an element ready takes at least 40 ms here (the pause after the scroll), longer than the answer limit of 20 ms.
    const page = fakeBrowserPage({ drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, actionTimeoutMs: 20, prepareTimeoutMs: 5000 } });
    expect(page.log.taps).toBe(1);
    expect(result).toMatchObject({ stopped: null, inpMs: 100 });
  });

  test('an element that was given up because of a stall is not tapped later, when the page finally answers', async () => {
    const page = fakeBrowserPage({ boxDelayMs: 150, drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, prepareTimeoutMs: 80 } });
    expect(result.skipped).toEqual([{ kind: 'button', label: 'Menu', reason: 'too slow to prepare' }]);
    await sleep(300);
    expect(page.log.taps + page.log.clicks).toBe(0);
    expect(result.interactionCount).toBe(0);
  });

  test('after a stall the page is not touched again (it may be jammed), and the caller is told by "stalled"', async () => {
    const page = fakeBrowserPage({ items: twoItems, boxStalls: 2, drains: [{ entries: [], delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, prepareTimeoutMs: 30 } });
    expect(result.stopped).toBe('stalled');
    expect(page.log.interception).toEqual([true]);
    expect(page.log.rates).toEqual([4]);
    expect(page.log.detached).toBe(true);
  });

  test('writes the time of each step when a trace is asked for', async () => {
    const lines = [];
    const page = fakeBrowserPage({ drains: [{ entries: entries(7, 232), delivered: 1, now: 1 }] });
    await measureInp(page, { limits: FAST_LIMITS, trace: (line) => lines.push(line) });
    expect(lines.map((l) => l.replace(/ \(\d+ ms\)$/, ''))).toEqual([
      'button "Menu": scrolled',
      'button "Menu": visible',
      'button "Menu": ready',
      'button "Menu": tapped',
      'button "Menu": picture shown',
      'button "Menu": read',
    ]);
    expect(lines[0]).toMatch(/\(\d+ ms\)$/);
  });

  test('stops at the time limit, and still puts everything back', async () => {
    const page = fakeBrowserPage({ drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, deadlineMs: -1 } });
    expect(result.stopped).toBe('time');
    expect(page.log.taps).toBe(0);
    expect(page.log.interception).toEqual([true, false]);
  });

  test('an interaction that does not finish in time counts as a frozen page', async () => {
    const page = fakeBrowserPage({ settle: () => new Promise(() => {}) });
    const result = await measureInp(page, { limits: { ...FAST_LIMITS, actionTimeoutMs: 50 } });
    expect(result).toMatchObject({ stopped: 'hung', inpMs: 50 });
    expect(result.slowest[0]).toMatchObject({ action: 'stuck', label: 'Menu' });
  });

  test('an error of the browser ends the measurement with "error" and does not throw', async () => {
    const page = fakeBrowserPage({ drains: [{ entries: entries(1, 100), delivered: 1, now: 1 }] });
    page.touchscreen.tap = async () => {
      throw new Error('Execution context was destroyed');
    };
    const result = await measureInp(page, { limits: FAST_LIMITS });
    expect(result.stopped).toBe('error');
    expect(page.log.interception).toEqual([true, false]);
    const broken = fakeBrowserPage();
    broken.createCDPSession = async () => {
      throw new Error('no browser');
    };
    await expect(measureInp(broken, { limits: FAST_LIMITS })).resolves.toMatchObject({ stopped: 'error', inpMs: null });
  });
});

describe('checkInp parseArgs', () => {
  test('reads the address and the options', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', formFactor: 'mobile', jsonFile: null, debug: false });
    expect(parseArgs(['https://example.com', '--desktop', '--json', 'a.json'])).toEqual({ input: 'https://example.com', formFactor: 'desktop', jsonFile: 'a.json', debug: false });
    expect(parseArgs(['--debug', 'https://example.com'])).toEqual({ input: 'https://example.com', formFactor: 'mobile', jsonFile: null, debug: true });
  });

  test('refuses wrong input', () => {
    expect(parseArgs([]).error).toBe('The address is missing.');
    expect(parseArgs(['a.com', 'b.com']).error).toBe('Only one address can be checked at a time.');
    expect(parseArgs(['a.com', '--nope']).error).toBe('Unknown option: --nope');
    expect(parseArgs(['a.com', '--json']).error).toBe('The option --json needs a file name.');
  });
});