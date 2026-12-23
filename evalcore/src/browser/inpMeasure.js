// measures the Interaction to Next Paint (INP) of a page, with safe, scripted interactions.
//
// INP is the time between a click, tap or key press and the next picture that the browser shows. The longest
// one counts. A page-load test (Lighthouse) cannot measure it, because nobody touches the page. So this file
// does what a visitor does: it finds buttons, menus, tabs, links and text fields, uses them one after the
// other, and reads the "Event Timing" entries that Chrome writes for every interaction. The calculation is the
// one of the web-vitals library (the longest interaction; for 50 interactions or more, the next longest).
//
// The value is a LAB value: it measures how fast the page answers the interactions that we chose, on a
// simulated phone (CPU 4 times slower, the setting of PageSpeed Insights). It is not the value of real visitors.
//
// SAFETY. The page belongs to someone else, so the interactions must not change anything on their website:
//   - Every request that is not a read (GET, HEAD, OPTIONS) is stopped, so no form and no "buy" button can send data.
//   - Every navigation of the page itself is stopped, so a click can never take the browser to another page.
//     The one exception is a reload of the same website, which we start ourselves to clear a layer (see reloadPage).
//   - Links to other websites are never used (also no click on advertisements, which would count as a paid click).
//   - Only elements that a visitor could really click are used (the element must be on top at that point).
//   - Buttons and links such as "log out", "delete" and "unsubscribe" are skipped.
//   - Popups and dialogs are already closed by the safe browser (pageLoader.js).
// When the work is done, the browser is put back as it was (speed of the processor, requests), because the
// Lighthouse test runs on the same page afterwards.

const LIMITS = {
  maxElements: 12, // the most elements that are used
  typedKeys: 3, // the keys that are typed into a text field
  keyDelayMs: 80, // the time between two keys
  actionTimeoutMs: 5000, // an interaction that takes longer than this, counted from the tap, is a frozen page
  prepareTimeoutMs: 8000, // the most time to get an element ready (scroll, check) before the tap; longer is a problem of the tool, not of the page
  maxStalls: 2, // after this many elements that could not be made ready, the measurement stops
  deadlineMs: 25000, // the most time for all interactions together
  quietMs: 400, // before the first interaction, the main thread must be quiet for this long ...
  quietMaxMs: 4000, // ... but we wait at most this long
  settleMs: 120, // after each interaction, wait for the next picture and a little more
  maxListed: 40, // the most interactions that are kept in the result
  maxReloads: 2, // the most times that the page is loaded again to clear a layer that cannot be closed
  reloadTimeoutMs: 15000, // the most time for one reload
  reloadMinLeftMs: 8000, // a reload is not started when less time than this is left
};

// Chrome writes an entry only for events of 16 ms or more (the lowest value that it allows).
const INP_FLOOR_MS = 16;

// The same settings as Lighthouse: a Moto G phone on slow 4G, or a desktop. The processor of the phone is
// simulated by making ours 4 times slower. The network does not matter for the time of an interaction.
const EMULATION = {
  mobile: {
    viewport: { width: 412, height: 823, deviceScaleFactor: 1.75, isMobile: true, hasTouch: true },
    userAgent: 'Mozilla/5.0 (Linux; Android 11; moto g power (2022)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Mobile Safari/537.36',
    cpuSlowdown: 4,
    touch: true,
  },
  desktop: {
    viewport: { width: 1350, height: 940, deviceScaleFactor: 1, isMobile: false, hasTouch: false },
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/136.0.0.0 Safari/537.36',
    cpuSlowdown: 1,
    touch: false,
  },
};

const emulationFor = (formFactor) => EMULATION[formFactor === 'desktop' ? 'desktop' : 'mobile'];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const whole = (value) => (Number.isFinite(value) ? Math.max(0, Math.round(value)) : 0);

// ---------------------------------------------------------------------------------------------------------
// The calculation (no browser needed, so it can be tested alone).

// Groups the "Event Timing" entries into interactions. One interaction (a click, a key press) has several
// entries (pointerdown, pointerup, click ...) with the same interactionId. Entries without an id (mouse moves,
// hover) are not interactions. The entry with the longest duration describes the interaction:
//   inputDelay     the time until the page started to work on the event (the page was busy)
//   processing     the time of the handlers of the page
//   presentation   the time from the end of the handlers until the next picture
function groupInteractions(entries) {
  const groups = new Map();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!entry || !Number.isFinite(entry.id) || entry.id <= 0 || !Number.isFinite(entry.d)) continue;
    const known = groups.get(entry.id);
    // The entries of one interaction often end at the same picture and have the same duration. Then the entry
    // with the longest handlers describes the interaction best.
    const longer = known && (entry.d > known.d || (entry.d === known.d && entry.pe - entry.ps > known.pe - known.ps));
    if (!known || longer) groups.set(entry.id, entry);
  }
  return [...groups.values()]
    .map((entry) => ({
      id: entry.id,
      event: typeof entry.n === 'string' ? entry.n.slice(0, 30) : '',
      startTime: whole(entry.st),
      durationMs: whole(entry.d),
      inputDelayMs: whole(entry.ps - entry.st),
      processingMs: whole(entry.pe - entry.ps),
      presentationMs: whole(entry.st + entry.d - entry.pe),
    }))
    .sort((a, b) => a.startTime - b.startTime);
}

// INP: the longest interaction. For every 50 interactions, one more of the longest is ignored (a rare slow
// event does not decide the value of a page that was used for a long time). Returns null for no interactions.
function computeInp(interactions) {
  const list = (Array.isArray(interactions) ? interactions : []).filter((item) => item && Number.isFinite(item.durationMs));
  if (list.length === 0) return null;
  const sorted = [...list].sort((a, b) => b.durationMs - a.durationMs);
  return sorted[Math.min(sorted.length - 1, Math.floor(list.length / 50))].durationMs;
}

// ---------------------------------------------------------------------------------------------------------
// The safety net for requests.

// Decides what happens to one request while the interactions run. Used by the guard below and by the tests.
//   navigation of the page itself       -> stopped
//   any request that is not a read      -> stopped
//   everything else (reads, images ...) -> allowed
function decideRequest({ method, isNavigation, isMainFrame }) {
  if (isNavigation && isMainFrame) return 'navigation';
  if (!['GET', 'HEAD', 'OPTIONS'].includes(String(method).toUpperCase())) return 'write';
  return 'allow';
}

const isOrigin = (address, origin) => {
  try {
    return new URL(address).origin === origin;
  } catch (err) {
    return false;
  }
};

// Turns the safety net on. Returns { stats, allowNavigationTo, stopAllowingNavigation, remove } . remove() must be called when the work is done.
async function createRequestGuard(page) {
  const stats = { navigations: 0, writes: 0, list: [] };
  // The first few stopped requests are kept for the report (the address without its query part, which can hold private data).
  const remember = (kind, request) => {
    if (stats.list.length >= 10) return;
    let where = 'unknown';
    try {
      const url = new URL(request.url());
      where = `${url.origin}${url.pathname}`.slice(0, 200);
    } catch (err) {
      where = 'unknown';
    }
    stats.list.push({ kind, method: String(request.method()).toUpperCase(), url: where });
  };
  // For a short time, one navigation of the page itself may pass: a reload of the same website (see reloadPage).
  let allowedOrigin = null;
  const onRequest = (request) => {
    if (request.isInterceptResolutionHandled && request.isInterceptResolutionHandled()) return;
    const decision = decideRequest({
      method: request.method(),
      isNavigation: request.isNavigationRequest(),
      isMainFrame: request.frame() === page.mainFrame(),
    });
    if (decision === 'navigation' && allowedOrigin && String(request.method()).toUpperCase() === 'GET' && isOrigin(request.url(), allowedOrigin)) {
      request.continue().catch(() => {});
    } else if (decision === 'navigation') {
      stats.navigations += 1;
      remember('navigation', request);
      request.abort('aborted').catch(() => {});
    } else if (decision === 'write') {
      stats.writes += 1;
      remember('write', request);
      request.abort('blockedbyclient').catch(() => {});
    } else {
      request.continue().catch(() => {});
    }
  };
  page.on('request', onRequest);
  await page.setRequestInterception(true);
  return {
    stats,
    allowNavigationTo(origin) {
      allowedOrigin = origin;
    },
    stopAllowingNavigation() {
      allowedOrigin = null;
    },
    async remove() {
      page.off('request', onRequest);
      await page.setRequestInterception(false).catch(() => {});
    },
  };
}

// ---------------------------------------------------------------------------------------------------------
// Inside the page.

// Runs in the page. Writes the Event Timing entries and counts the events that the browser really delivered
// (so an interaction that did not reach the page is not counted as a fast one).
function collectorScript() {
  const store = { entries: [], delivered: 0 };
  const take = (list) => {
    for (const e of list) store.entries.push({ n: e.name, id: e.interactionId || 0, st: e.startTime, d: e.duration, ps: e.processingStart, pe: e.processingEnd });
  };
  const observer = new PerformanceObserver((list) => take(list.getEntries()));
  observer.observe({ type: 'event', durationThreshold: 16, buffered: true });
  const count = (event) => {
    if (event.isTrusted) store.delivered += 1;
  };
  window.addEventListener('pointerdown', count, { capture: true, passive: true });
  window.addEventListener('keydown', count, { capture: true, passive: true });
  window.__evalcoreInp = { store, observer, take };
  return performance.now();
}

// Runs in the page. Gives the new entries and the number of delivered events, and clears them.
function drainScript() {
  const c = window.__evalcoreInp;
  if (!c) return { entries: [], delivered: 0, now: performance.now() };
  c.take(c.observer.takeRecords());
  const entries = c.store.entries.splice(0);
  return { entries, delivered: c.store.delivered, now: performance.now() };
}

// Runs in the page. Waits until no long task has run for "quietMs", or "maxMs" has passed.
function quietScript(quietMs, maxMs) {
  return new Promise((resolve) => {
    const started = performance.now();
    let last = started;
    let observer = null;
    try {
      observer = new PerformanceObserver((list) => {
        for (const e of list.getEntries()) last = Math.max(last, e.startTime + e.duration);
      });
      observer.observe({ type: 'longtask' });
    } catch (e) {
      resolve({ waitedMs: 0, quiet: false });
      return;
    }
    const check = () => {
      const now = performance.now();
      const quiet = now - last >= quietMs;
      if (quiet || now - started >= maxMs) {
        observer.disconnect();
        resolve({ waitedMs: Math.round(now - started), quiet });
      } else setTimeout(check, 100);
    };
    setTimeout(check, 100);
  });
}

// Runs in the page. Finds the elements that a visitor can use, and chooses a few of each kind.
// Returns { items: [{ kind, label, tag, selector }], elements: [element ...] } (same order).
function planScript(maxElements) {
  const DENY = /log\s?-?out|sign\s?-?out|delete|remove account|unsubscribe|deactivate|close account/i;
  const KINDS = ['expand', 'input', 'button', 'tab', 'link', 'toggle'];
  const PER_KIND = { expand: 4, input: 2, button: 5, tab: 3, link: 4, toggle: 2 };
  const TEXT_INPUT = 'input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="tel"], input[type="number"], textarea';

  const visible = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 8 || r.height < 8) return false;
    const s = getComputedStyle(el);
    if (s.visibility === 'hidden' || s.display === 'none' || s.pointerEvents === 'none' || Number(s.opacity) === 0) return false;
    return !el.closest('[inert], [aria-hidden="true"], [hidden]');
  };
  const labelOf = (el) =>
    String(el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('placeholder') || '')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 60);
  const selectorOf = (el) => {
    const parts = [];
    let node = el;
    while (node && node.nodeType === 1 && parts.length < 4) {
      let part = node.localName;
      if (node.id) {
        parts.unshift(`${part}#${CSS.escape(node.id)}`);
        break;
      }
      part += [...node.classList].slice(0, 2).map((c) => `.${CSS.escape(c)}`).join('');
      parts.unshift(part);
      node = node.parentElement;
    }
    return parts.join(' > ').slice(0, 200);
  };
  const isAd = (el) => Boolean(el.closest('ins.adsbygoogle, [data-ad-slot], [id^="google_ads"], [class*="adsbygoogle"], iframe'));
  const linkAllowed = (a) => {
    if (a.hasAttribute('download') || (a.target && a.target !== '_self')) return false;
    let url;
    try {
      url = new URL(a.href, location.href);
    } catch (e) {
      return false;
    }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    return url.origin === location.origin && !DENY.test(url.pathname);
  };

  const kindOf = (el) => {
    if (el.matches(TEXT_INPUT)) return el.readOnly || el.disabled ? null : 'input';
    if (el.matches('input[type="checkbox"], input[type="radio"]')) return el.disabled ? null : 'toggle';
    if (el.matches('[role="tab"]')) return 'tab';
    if (el.matches('summary, [aria-expanded], [aria-haspopup]') && !(el.matches('a[href]') && !linkAllowed(el))) return 'expand';
    if (el.matches('button, [role="button"], input[type="button"], input[type="submit"]')) return el.disabled ? null : 'button';
    if (el.matches('a[href]')) return linkAllowed(el) ? 'link' : null;
    return null;
  };

  const found = [];
  const seen = new Set();
  const all = document.querySelectorAll(`${TEXT_INPUT}, input[type="checkbox"], input[type="radio"], input[type="button"], input[type="submit"], button, summary, a[href], [role="button"], [role="tab"], [aria-expanded], [aria-haspopup]`);
  for (const el of all) {
    if (found.length > 400) break;
    const kind = kindOf(el);
    if (!kind || !visible(el) || isAd(el)) continue;
    const label = labelOf(el);
    if (DENY.test(label) || DENY.test(el.getAttribute('href') || '')) continue;
    const key = `${kind}|${el.localName}|${label || selectorOf(el)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const r = el.getBoundingClientRect();
    found.push({ kind, el, label, tag: el.localName, selector: selectorOf(el), inView: r.bottom > 0 && r.top < innerHeight, top: r.top + scrollY });
  }
  // The elements that are on the first screen come first, then the others in the order of the page.
  const byKind = {};
  for (const kind of KINDS) {
    byKind[kind] = found.filter((f) => f.kind === kind).sort((a, b) => Number(b.inView) - Number(a.inView) || a.top - b.top).slice(0, PER_KIND[kind]);
  }
  // The order matters. Links, tabs and switches cannot leave a menu or a layer open that covers the rest of the
  // page, so they go first. Buttons, menus and fields (a search box opens a layer) go last. In each group the kinds
  // take turns, so that a short time limit still gives a mix.
  const CALM = ['link', 'tab', 'toggle'];
  const LIVELY = ['expand', 'button', 'input'];
  const takeTurns = (kinds, limit) => {
    const out = [];
    for (let round = 0; out.length < limit && round < 6; round += 1) {
      for (const kind of kinds) {
        if (byKind[kind][round] && out.length < limit) out.push(byKind[kind][round]);
      }
    }
    return out;
  };
  const livelyAvailable = LIVELY.reduce((sum, kind) => sum + byKind[kind].length, 0);
  const calm = takeTurns(CALM, Math.max(Math.floor(maxElements / 2), maxElements - livelyAvailable));
  const lively = takeTurns(LIVELY, maxElements - calm.length);
  const chosen = calm.concat(lively);
  return {
    candidates: found.length,
    items: chosen.map((c) => ({ kind: c.kind, label: c.label, tag: c.tag, selector: c.selector })),
    elements: chosen.map((c) => c.el),
  };
}

// Runs in the element. Is the element on top at its centre, so that a visitor could click it?
function onTopScript(el) {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return false;
  const hit = document.elementFromPoint(x, y);
  return Boolean(hit) && (hit === el || el.contains(hit));
}

// Runs in the page. Takes the focus away from the field that has it, as a visitor does by tapping next to it.
// Menus of search fields and similar widgets close when their field loses the focus.
function blurScript() {
  const active = document.activeElement;
  if (active && active !== document.body && typeof active.blur === 'function') active.blur();
}

// Runs in the element. Says what covers the element (or that it is outside the screen), for the report.
function coverScript(el) {
  const r = el.getBoundingClientRect();
  const x = r.left + r.width / 2;
  const y = r.top + r.height / 2;
  const describe = (node) => (node ? `${node.localName}${node.id ? `#${node.id}` : ''}${[...node.classList].slice(0, 2).map((c) => `.${c}`).join('')}`.slice(0, 80) : 'nothing');
  if (x < 0 || y < 0 || x > innerWidth || y > innerHeight) return `outside the screen (x ${Math.round(x)}, y ${Math.round(y)}, screen ${innerWidth}x${innerHeight})`;
  return `covered by ${describe(document.elementFromPoint(x, y))} (focus: ${describe(document.activeElement)})`;
}

// ---------------------------------------------------------------------------------------------------------
// The measurement.

function summarizeResult({ formFactor, cpuSlowdown, interactions, planned, candidates, delivered, skipped, blocked, stopped, startedMs, quiet, closedLayers = 0, reloads = 0, closings = [], stalls = 0 }) {
  const listed = interactions.slice(0, LIMITS.maxListed);
  let inpMs = computeInp(interactions);
  let belowFloor = false;
  // Interactions reached the page, but none was slow enough for Chrome to write an entry: the page is faster than 16 ms.
  if (inpMs === null && delivered > 0 && stopped !== 'hung' && stopped !== 'stalled') {
    inpMs = INP_FLOOR_MS;
    belowFloor = true;
  }
  const slowest = [...interactions].sort((a, b) => b.durationMs - a.durationMs).slice(0, 3);
  let note = null;
  if (inpMs === null && stopped === 'time') {
    note = 'The time limit was reached before an interaction could be measured, so the INP could not be measured.';
  } else if (inpMs === null && stopped === 'stalled') {
    note = 'The page was too busy for the tool to get an element ready, so the INP could not be measured.';
  } else if (inpMs === null) {
    note = planned === 0 ? 'The page has no buttons, links or fields that can be used safely, so the INP could not be measured.' : 'The interactions did not reach the page, so the INP could not be measured.';
  } else if (belowFloor) {
    note = `All ${delivered} interactions were answered in less than ${INP_FLOOR_MS} ms.`;
  }
  return {
    source: 'event-timing',
    formFactor,
    cpuSlowdown,
    inpMs,
    belowFloor,
    interactionCount: interactions.length,
    interactions: listed,
    slowest,
    plan: { candidates, planned },
    delivered,
    closedLayers,
    reloads,
    stalls,
    closings: closings.slice(0, 10),
    skipped,
    blocked: { ...blocked },
    stopped,
    quietMainThread: quiet,
    elapsedMs: whole(Date.now() - startedMs),
    note,
  };
}

// Runs the interactions on a page that is already loaded.
//   options.formFactor  'mobile' (default) or 'desktop'. The page should have been opened with the same
//                        viewport (emulationFor(formFactor).viewport), or the layout is the one of another device.
//   options.limits      replaces some of LIMITS (for the tests)
// Never throws because of the page: a problem ends the measurement with "stopped" and what was measured so far.
async function measureInp(page, options = {}) {
  const limits = { ...LIMITS, ...(options.limits || {}) };
  const formFactor = options.formFactor === 'desktop' ? 'desktop' : 'mobile';
  const emulation = emulationFor(formFactor);
  const viewport = page.viewport() || {};
  const useTouch = emulation.touch && Boolean(viewport.hasTouch);
  const startedMs = Date.now();
  const deadline = startedMs + limits.deadlineMs;

  const interactions = [];
  const skipped = [];
  let delivered = 0;
  let closedLayers = 0;
  let reloads = 0;
  let stalls = 0;
  const closings = []; // the answers to the Escape key: shown in the report, but not part of the INP
  const trace = typeof options.trace === 'function' ? options.trace : null;
  let usedSinceLoad = 0; // elements that were used since the page was loaded (or loaded again)
  let stopped = null;
  let planned = 0;
  let candidates = 0;
  let quiet = null;
  let guard = null;
  let cdp = null;

  // Takes the new entries from the page and turns them into interactions of one action.
  // "seen" is what the page has counted so far. Only the events of the elements that we use are added to
  // "delivered" (a key that only closes a layer does not prove that the page is fast).
  let seen = 0;
  const drain = async (countAsDelivered = true) => {
    const data = await page.evaluate(drainScript);
    const gained = data.delivered - seen;
    seen = data.delivered;
    if (countAsDelivered) delivered += gained;
    return { interactions: groupInteractions(data.entries), gained };
  };
  const settle = () => page.evaluate((ms) => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, ms)))), limits.settleMs);
  const scrollTo = async (element) => {
    await element.evaluate((el) => el.scrollIntoView({ block: 'center', inline: 'center' })).catch(() => {});
    await sleep(40);
  };

  // Finds the elements of the page (the same rules every time) and gives their handles in the same order.
  const makePlan = async (max) => {
    const plan = await page.evaluateHandle(planScript, max);
    const summary = await plan.evaluate((p) => ({ candidates: p.candidates, items: p.items }));
    const list = [...(await (await plan.getProperty('elements')).getProperties()).values()];
    return { summary, handles: list.map((handle) => handle.asElement()) };
  };
  const keyOf = (item) => `${item.kind}|${item.tag}|${item.label || item.selector}`;

  // A layer that cannot be closed is cleared by loading the page again, as a visitor would do. The safety net lets
  // this one navigation of the same website pass. The processor runs at full speed while the page loads.
  const reloadPage = async () => {
    guard.allowNavigationTo(new URL(page.url()).origin);
    try {
      if (emulation.cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
      await page.reload({ waitUntil: 'load', timeout: limits.reloadTimeoutMs });
      await page.waitForNetworkIdle({ idleTime: 500, timeout: 3000 }).catch(() => {});
    } finally {
      guard.stopAllowingNavigation();
      if (emulation.cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: emulation.cpuSlowdown }).catch(() => {});
    }
    await page.evaluate(collectorScript);
    seen = 0;
    quiet = await page.evaluate(quietScript, limits.quietMs, limits.quietMaxMs).catch(() => quiet);
  };

  try {
    cdp = await page.createCDPSession();
    if (emulation.cpuSlowdown > 1) await cdp.send('Emulation.setCPUThrottlingRate', { rate: emulation.cpuSlowdown });
    guard = await createRequestGuard(page);
    await page.evaluate(collectorScript);
    quiet = await page.evaluate(quietScript, limits.quietMs, limits.quietMaxMs).catch(() => null);

    const first = await makePlan(limits.maxElements);
    const items = first.summary.items;
    const handles = first.handles;
    candidates = first.summary.candidates;
    planned = items.length;

    // After a reload, the elements are found again, and matched by their kind, tag and label.
    const rebind = async (from) => {
      const fresh = await makePlan(40);
      for (let j = from; j < planned; j += 1) {
        const at = fresh.summary.items.findIndex((x) => keyOf(x) === keyOf(items[j]));
        handles[j] = at >= 0 ? fresh.handles[at] : null;
      }
    };

    for (let i = 0; i < planned; i += 1) {
      if (Date.now() >= deadline) {
        stopped = 'time';
        break;
      }
      const item = items[i];
      let element = handles[i];
      const skip = (reason, detail) => skipped.push({ kind: item.kind, label: item.label, reason, ...(typeof detail === 'string' && detail ? { detail } : {}) });
      if (!element) {
        skip('gone');
        continue;
      }

      // Does one element. Gives 'reload' when a layer covers it and cannot be closed, and the page should be loaded again.
      const t0 = Date.now();
      const lap = (name) => {
        if (trace) trace(`${item.kind} "${item.label}": ${name} (${Date.now() - t0} ms)`);
      };
      const action = async (target, afterReload, hooks) => {
        await scrollTo(target);
        lap('scrolled');
        if (!(await target.boundingBox())) return skip('not visible');
        lap('visible');
        if (!(await target.evaluate(onTopScript))) {
          const before = await target.evaluate(coverScript).catch(() => null);
          // An earlier interaction may have opened a layer (a search box, a menu) that covers the page. A visitor
          // would close it with the Escape key, so we do the same, once, and look again.
          await page.keyboard.press('Escape');
          await settle();
          const closing = await drain(false);
          for (const interaction of closing.interactions) closings.push({ ...interaction, kind: 'key', label: 'Escape (to close a layer)', tag: 'body', selector: 'body', action: 'key' });
          lap('Escape pressed');
          if (hooks.isCancelled()) return undefined;
          await scrollTo(target);
          if (!(await target.evaluate(onTopScript))) {
            // Some menus close only when their field loses the focus. A visitor does that by tapping next to it.
            await page.evaluate(blurScript);
            await settle();
            await scrollTo(target);
            if (!(await target.evaluate(onTopScript))) {
              // Still covered. If we used the page before, the cause may be a layer that we opened: load the page again.
              // On a page that was just loaded, the element is covered by the page itself, and it is skipped.
              const canReload = !afterReload && usedSinceLoad > 0 && reloads < limits.maxReloads && deadline - Date.now() > limits.reloadMinLeftMs;
              if (canReload) return 'reload';
              const after = await target.evaluate(coverScript).catch(() => null);
              const where = after || before ? `${after || 'unknown'}; before Escape: ${before || 'unknown'}` : null;
              return skip('covered', where && afterReload ? `${where}; also after loading the page again` : where);
            }
          }
          closedLayers += 1;
        }
        const box = await target.boundingBox();
        if (!box || box.width < 4 || box.height < 4) return skip('not visible');
        lap('ready');
        // From here on, the time belongs to the page: the tap starts the clock of the answer.
        if (hooks.isCancelled()) return undefined;
        hooks.onEvent();
        const x = box.x + box.width / 2;
        const y = box.y + box.height / 2;
        if (useTouch) await page.touchscreen.tap(x, y);
        else await page.mouse.click(x, y);
        usedSinceLoad += 1;
        let how = useTouch ? 'tap' : 'click';
        if (item.kind === 'input') {
          how = 'type';
          for (let k = 0; k < limits.typedKeys; k += 1) {
            await page.keyboard.press(k % 2 === 0 ? 'a' : 'b');
            await sleep(limits.keyDelayMs);
          }
        }
        lap('tapped');
        await settle();
        lap('picture shown');
        const result = await drain();
        lap('read');
        // If the page did not get the event and Chrome wrote no entry either, nothing happened: this is not a fast answer.
        if (result.gained === 0 && result.interactions.length === 0) return skip('not delivered');
        for (const interaction of result.interactions) interactions.push({ ...interaction, kind: item.kind, label: item.label, tag: item.tag, selector: item.selector, action: how });
        return undefined;
      };

      // The clock has two parts. Until the tap, the tool gets the element ready: if this takes too long, the page is
      // too busy for us ('stalled'), and no time is written as an interaction. After the tap, the clock is the one of the
      // visitor: a page that does not show the next picture in "actionTimeoutMs" is frozen ('stuck').
      // The reload is not part of it (it has its own limit).
      const attempt = (afterReload) =>
        new Promise((resolve) => {
          let timer = null;
          let finished = false;
          let cancelled = false;
          const finish = (value) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve(value);
          };
          const arm = (ms, value) => {
            clearTimeout(timer);
            timer = setTimeout(() => {
              cancelled = true;
              finish(value);
            }, ms);
          };
          arm(limits.prepareTimeoutMs, 'stalled');
          const hooks = { isCancelled: () => cancelled, onEvent: () => arm(limits.actionTimeoutMs, 'stuck') };
          action(element, afterReload, hooks).then(
            (r) => finish(r === 'reload' ? 'reload' : 'done'),
            (err) => finish({ error: err })
          );
        });

      let outcome = await attempt(false);
      if (outcome === 'reload') {
        try {
          await reloadPage();
        } catch (err) {
          stopped = 'error';
          break;
        }
        reloads += 1;
        usedSinceLoad = 0;
        await rebind(i);
        element = handles[i];
        if (!element) {
          skip('gone');
          continue;
        }
        outcome = await attempt(true);
      }
      if (outcome === 'stalled') {
        lap('stalled before the tap');
        skip('too slow to prepare');
        stalls += 1;
        if (stalls >= limits.maxStalls) {
          stopped = 'stalled';
          break;
        }
        continue;
      }
      if (outcome === 'stuck') {
        lap('frozen after the tap');
        // The page did not answer in time: for a visitor this is a frozen page. It counts as the longest interaction.
        interactions.push({ id: 0, event: 'stuck', startTime: 0, durationMs: limits.actionTimeoutMs, inputDelayMs: 0, processingMs: 0, presentationMs: 0, kind: item.kind, label: item.label, tag: item.tag, selector: item.selector, action: 'stuck' });
        stopped = 'hung';
        break;
      }
      if (outcome && outcome.error) {
        stopped = 'error';
        break;
      }
      if (page.isClosed()) {
        stopped = 'error';
        break;
      }
    }
  } catch (err) {
    stopped = stopped || 'error';
  } finally {
    // Put the browser back as it was, because Lighthouse uses the same page afterwards.
    // A frozen or jammed page is not touched again: the calls would wait for it. The caller must not reuse this page.
    const jammed = stopped === 'hung' || stopped === 'stalled';
    if (guard && !jammed) await guard.remove();
    if (cdp) {
      if (!jammed) await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 }).catch(() => {});
      await cdp.detach().catch(() => {});
    }
  }

  return summarizeResult({
    formFactor,
    cpuSlowdown: emulation.cpuSlowdown,
    interactions,
    planned,
    candidates,
    delivered,
    skipped,
    blocked: guard ? guard.stats : { navigations: 0, writes: 0, list: [] },
    stopped,
    startedMs,
    quiet,
    closedLayers,
    reloads,
    closings,
    stalls,
  });
}

// A short text for the command line.
function formatInpText(result) {
  const lines = [];
  lines.push(`Setting: ${result.formFactor}, processor ${result.cpuSlowdown} times slower`);
  lines.push(`Interactions measured: ${result.interactionCount} (elements found: ${result.plan.candidates}, used: ${result.plan.planned}, skipped: ${result.skipped.length})`);
  lines.push(`INP: ${result.inpMs === null ? 'not measured' : `${result.inpMs} ms${result.belowFloor ? ' (or less)' : ''}`}`);
  if (result.note) lines.push(`Note: ${result.note}`);
  if (result.closedLayers > 0) lines.push(`Layers closed with the Escape key: ${result.closedLayers}`);
  if (result.reloads > 0) lines.push(`Page loaded again to clear a layer: ${result.reloads}`);
  if (result.stopped) lines.push(`Stopped early: ${result.stopped}`);
  for (const item of result.closings || []) lines.push(`  closing a layer (not counted): ${item.durationMs} ms  (waiting ${item.inputDelayMs} + handlers ${item.processingMs} + drawing ${item.presentationMs})`);
  lines.push(`Stopped for safety: ${result.blocked.navigations} page changes, ${result.blocked.writes} requests that write data`);
  if (result.slowest.length > 0) {
    lines.push('Slowest interactions:');
    for (const item of result.slowest) {
      lines.push(`  ${String(item.durationMs).padStart(5)} ms  ${item.action.padEnd(5)} ${item.tag} "${item.label}"  (waiting ${item.inputDelayMs} + handlers ${item.processingMs} + drawing ${item.presentationMs})`);
    }
  }
  for (const item of (result.blocked && result.blocked.list) || []) lines.push(`  stopped: ${item.kind} ${item.method} ${item.url}`);
  for (const item of result.skipped) lines.push(`  skipped: ${item.kind} "${item.label}" (${item.reason}${item.detail ? `: ${item.detail}` : ''})`);
  lines.push(`Time: ${(result.elapsedMs / 1000).toFixed(1)} s`);
  return lines.join('\n');
}

module.exports = {
  measureInp,
  groupInteractions,
  computeInp,
  decideRequest,
  createRequestGuard,
  emulationFor,
  formatInpText,
  summarizeResult,
  collectorScript,
  drainScript,
  quietScript,
  planScript,
  onTopScript,
  coverScript,
  blurScript,
  LIMITS,
  INP_FLOOR_MS,
  EMULATION,
};