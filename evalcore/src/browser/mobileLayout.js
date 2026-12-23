// the mobile layout test of the Performance module (criterion A14, "mobile use").
//
// Lighthouse 13 has no real mobile audit any more (only "viewport-insight"). So this file looks at the page itself, on a
// simulated phone, and runs FIVE checks. Each check is a plain yes or no from a public rule:
//   1. viewport   The page tells the phone to use the width of the screen (<meta name="viewport" content="width=device-width">).
//                 Without it, a phone shows the page as a small picture of a desktop page. (Google, Lighthouse)
//   2. zoom       The visitor may zoom in. No "user-scalable=no" and no "maximum-scale" below 2. (WCAG 2.2, 1.4.4)
//   3. reflow     No sideways scrolling at 320, 412 and 768 pixels wide. (WCAG 2.2, 1.4.10)
//   4. tap        Every button, link and field is at least 24 x 24 pixels, except links inside a sentence, normal browser
//                 controls, and small targets that have free space around them. (WCAG 2.2, 2.5.8)
//   5. text       At most 40% of the text is smaller than 12 pixels. (Google, the old "font size" audit)
// The measured value of A14 is the number of checks that passed, from 0 to 5. The counts behind every check are kept in
// "details", so the Scoring Engine (Sprint 5) can use finer numbers if the rubric needs them.
//
// This test never changes the page: it only reads sizes and styles. It loads the page again on a phone screen, so it does not
// depend on what Lighthouse did to the page before. It never throws because of the page: a problem ends the test and is
// written in the result.
const { EMULATION } = require('./inpMeasure');
const { cleanText } = require('./lighthouseRunner');

const MOBILE_LAYOUT = {
  widths: [320, 412, 768], // the screen widths of the reflow check. The tap and text checks use the main width
  mainWidth: 412, // the phone of Lighthouse and PageSpeed Insights
  phaseMs: 28 * 1000, // the most time for the whole test
  loadTimeoutMs: 16 * 1000, // the most time to load the page
  settleMs: 3000, // after loading, wait up to this long for the page to become quiet
  resizeMs: 300, // after a change of the screen width, the page gets this time to adjust
  pageBudgetMs: 2500, // the most time that the measuring script may use inside the page, for each screen width
  maxElements: 4000, // the most elements that are looked at for the page that is too wide
  maxTargets: 400, // the most buttons, links and fields that are looked at
  maxTextNodes: 6000, // the most pieces of text that are looked at
  minTargetPx: 24, // WCAG 2.2, 2.5.8
  comfortableTargetPx: 44, // only counted, not a check (the advice of Apple and Google)
  minFontPx: 12,
  maxSmallTextShare: 0.4,
  minMaximumScale: 2,
};

const CHECKS = ['viewport', 'zoom', 'reflow', 'tap', 'text'];
const CHECK_NAMES = {
  viewport: 'viewport setting',
  zoom: 'zooming allowed',
  reflow: 'no sideways scrolling',
  tap: 'size of buttons and links',
  text: 'size of the text',
};

const MESSAGES = {
  load: 'The page could not be loaded again for the mobile layout test.',
  cap: 'The mobile layout test did not finish in time.',
  error: 'The mobile layout test could not run on this page.',
  noContent: 'The page did not show any content, so its mobile layout could not be measured.',
  notRun: 'The mobile layout test did not run.',
};

// ---------------------------------------------------------------------------------------------------------------
// The script that runs INSIDE the page. It only reads. It must not use anything from this file (it is sent to the browser as
// text). "cfg.full" is true for the main width: then it also looks at the buttons and links and at the size of the text.
// ---------------------------------------------------------------------------------------------------------------
function measureInPage(cfg) {
  const started = performance.now();
  const outOfTime = () => performance.now() - started > cfg.pageBudgetMs;
  const doc = document.documentElement;
  const body = document.body;
  const round1 = (value) => Math.round(value * 10) / 10;
  const textOf = (el, max) => String((el && (el.getAttribute('aria-label') || el.getAttribute('alt') || el.getAttribute('title') || el.value || el.textContent)) || '').replace(/\s+/g, ' ').trim().slice(0, max);
  const result = { truncated: false };

  // The width of the page and what is wider than the screen.
  const layoutWidth = doc.clientWidth;
  const scrollWidth = doc.scrollWidth;
  const htmlStyle = getComputedStyle(doc);
  const bodyStyle = body ? getComputedStyle(body) : htmlStyle;
  // The "overflow" of the body goes to the whole page when the page itself has none.
  const pageOverflow = htmlStyle.overflowX !== 'visible' ? htmlStyle.overflowX : bodyStyle.overflowX;
  const clipsSideways = pageOverflow === 'hidden' || pageOverflow === 'clip';
  const overflowPx = Math.max(0, scrollWidth - layoutWidth);
  result.layoutWidth = layoutWidth;
  result.scrollWidth = scrollWidth;
  result.overflowPx = overflowPx;
  result.clipsSideways = clipsSideways;
  result.culprits = [];

  if (overflowPx > 1 && body) {
    const limit = layoutWidth + 1;
    const over = new Set();
    const found = new Map();
    let seen = 0;
    for (const el of body.querySelectorAll('*')) {
      seen += 1;
      if (seen > cfg.maxElements || outOfTime()) {
        result.truncated = true;
        break;
      }
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1 || rect.right <= limit) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.display === 'none' || style.position === 'fixed') continue;
      // An element inside a box that cuts it off, or that scrolls on its own (a table with its own scroll bar), does not
      // make the page wider.
      let cut = false;
      for (let parent = el.parentElement; parent && parent !== body && parent !== doc; parent = parent.parentElement) {
        const parentStyle = getComputedStyle(parent);
        if (parentStyle.position === 'fixed') {
          cut = true;
          break;
        }
        if (parentStyle.overflowX !== 'visible' && parent.getBoundingClientRect().right <= limit) {
          cut = true;
          break;
        }
      }
      if (cut) continue;
      over.add(el);
      found.set(el, { tag: el.tagName.toLowerCase(), label: textOf(el, 40), widthPx: Math.round(rect.width), beyondPx: Math.round(rect.right - layoutWidth) });
    }
    // Only the innermost elements are listed (a wide table, not all the boxes around it).
    const innermost = [...over].filter((el) => !Array.from(el.children).some((child) => over.has(child)));
    result.culprits = innermost
      .map((el) => found.get(el))
      .sort((a, b) => b.beyondPx - a.beyondPx)
      .slice(0, 5);
  }

  if (!cfg.full) return result;

  // The viewport tag.
  const metas = Array.from(document.querySelectorAll('meta[name]')).filter((meta) => (meta.getAttribute('name') || '').toLowerCase() === 'viewport');
  result.viewportContent = metas.length > 0 ? String(metas[metas.length - 1].getAttribute('content') || '').slice(0, 300) : null;

  // Is there anything to measure?
  const visibleText = body ? (body.innerText || '').replace(/\s+/g, '').length : 0;
  result.textLength = visibleText;
  result.hasContent = visibleText > 0 || (body ? Boolean(body.querySelector('img, svg, canvas, video, iframe, input, button, select, textarea')) : false);

  // Buttons, links and fields.
  const isVisible = (el, rect, style) => {
    if (rect.width < 2 || rect.height < 2) return false;
    if (style.visibility === 'hidden' || style.display === 'none' || style.pointerEvents === 'none' || parseFloat(style.opacity) === 0) return false;
    if (el.disabled || el.closest('[hidden], [inert]')) return false;
    if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true, opacityProperty: true, visibilityProperty: true })) return false;
    // Outside of the page on the left or on the right (a menu that is slid out of the screen).
    if (rect.right <= 0 || rect.left >= Math.max(scrollWidth, layoutWidth)) return false;
    return true;
  };
  const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [role="button"], [role="link"], [role="tab"], [role="menuitem"], [role="checkbox"], [role="radio"], [role="switch"]';
  const candidates = Array.from(document.querySelectorAll(selector));
  const targets = [];
  let tapTruncated = false;
  for (const el of candidates) {
    if (targets.length >= cfg.maxTargets || outOfTime()) {
      tapTruncated = true;
      break;
    }
    const rect = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    if (!isVisible(el, rect, style)) continue;
    targets.push({ el, rect, style });
  }
  const exempt = { inline: 0, browser: 0, spacing: 0 };
  let considered = 0;
  let violations = 0;
  let belowComfortable = 0;
  const examples = [];
  for (const target of targets) {
    const { el, rect, style } = target;
    const tag = el.tagName.toLowerCase();
    // A normal control of the browser (a check box, a round button, a list) that the page did not restyle.
    const type = (el.getAttribute('type') || '').toLowerCase();
    if ((tag === 'select' || (tag === 'input' && (type === 'checkbox' || type === 'radio'))) && style.appearance !== 'none') {
      exempt.browser += 1;
      continue;
    }
    // A link inside a sentence.
    if (tag === 'a' && style.display === 'inline' && el.parentElement) {
      const parentStyle = getComputedStyle(el.parentElement);
      if (!/flex|grid/.test(parentStyle.display)) {
        const own = (el.textContent || '').trim().length;
        const all = (el.parentElement.textContent || '').trim().length;
        if (all - own >= 8) {
          exempt.inline += 1;
          continue;
        }
      }
    }
    const smallest = Math.min(rect.width, rect.height);
    if (smallest < cfg.minTargetPx) {
      // A small target is allowed when a circle of 24 pixels around its middle touches no other target.
      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const radius = cfg.minTargetPx / 2;
      const crowded = targets.some((other) => {
        if (other === target || other.el.contains(el) || el.contains(other.el)) return false;
        const dx = Math.max(other.rect.left - cx, 0, cx - other.rect.right);
        const dy = Math.max(other.rect.top - cy, 0, cy - other.rect.bottom);
        return Math.sqrt(dx * dx + dy * dy) < radius;
      });
      if (!crowded) {
        exempt.spacing += 1;
        continue;
      }
    }
    considered += 1;
    if (smallest < cfg.minTargetPx) {
      violations += 1;
      examples.push({ tag, label: textOf(el, 40), widthPx: round1(rect.width), heightPx: round1(rect.height) });
    }
    if (smallest < cfg.comfortableTargetPx) belowComfortable += 1;
  }
  examples.sort((a, b) => Math.min(a.widthPx, a.heightPx) - Math.min(b.widthPx, b.heightPx));
  result.tap = { found: targets.length, considered, violations, belowComfortable, exempt, truncated: tapTruncated, examples: examples.slice(0, 5) };

  // The size of the text, counted in letters.
  let characters = 0;
  let small = 0;
  let nodes = 0;
  let textTruncated = false;
  const sizeOf = new Map();
  const walker = document.createTreeWalker(body || doc, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    nodes += 1;
    if (nodes > cfg.maxTextNodes || outOfTime()) {
      textTruncated = true;
      break;
    }
    const length = node.nodeValue.replace(/\s+/g, '').length;
    if (length === 0) continue;
    const parent = node.parentElement;
    if (!parent || /^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE|TEXTAREA|OPTION)$/.test(parent.tagName)) continue;
    let size = sizeOf.get(parent);
    if (size === undefined) {
      const visible = typeof parent.checkVisibility === 'function' ? parent.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true }) : true;
      size = visible ? parseFloat(getComputedStyle(parent).fontSize) : -1;
      sizeOf.set(parent, size);
    }
    if (!(size >= 0)) continue;
    characters += length;
    if (size < cfg.minFontPx) small += length;
  }
  result.text = { characters, smallCharacters: small, truncated: textTruncated };
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// The Node side: cleaning what the page gave back, and the five checks.
// ---------------------------------------------------------------------------------------------------------------
const count = (value, max = 1e6) => (Number.isFinite(value) && value >= 0 ? Math.min(Math.round(value), max) : 0);
const fixedText = (value, max) => (typeof value === 'string' ? cleanText(value, max) : '');

function cleanCulprits(list) {
  return (Array.isArray(list) ? list : []).slice(0, 5).map((item) => ({
    tag: fixedText(item && item.tag, 20),
    label: fixedText(item && item.label, 40),
    widthPx: count(item && item.widthPx),
    beyondPx: count(item && item.beyondPx),
  }));
}

// What one measurement at one screen width gives, cleaned. The page is not trusted: it can return anything.
function cleanWidth(raw, width) {
  const data = raw && typeof raw === 'object' ? raw : {};
  const overflowPx = count(data.overflowPx);
  const clipsSideways = Boolean(data.clipsSideways);
  return {
    width,
    layoutWidth: count(data.layoutWidth),
    scrollWidth: count(data.scrollWidth),
    overflowPx,
    // The visitor has to scroll sideways: the page is wider than the screen, and the browser does not cut it off.
    scrollsSideways: overflowPx > 1 && !clipsSideways,
    clipsSideways,
    culprits: cleanCulprits(data.culprits),
    truncated: Boolean(data.truncated),
  };
}

// Reads the content of the viewport tag: "width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no".
function parseViewport(content) {
  if (typeof content !== 'string') return { present: false, content: null, width: null, initialScale: null, maximumScale: null, userScalable: null };
  const values = {};
  const pattern = /([a-z-]+)\s*=\s*([^,;\s]+)/gi;
  for (let match = pattern.exec(content); match; match = pattern.exec(content)) values[match[1].toLowerCase()] = match[2].toLowerCase();
  const number = (text) => {
    const parsed = Number(text);
    return text !== undefined && text !== '' && Number.isFinite(parsed) ? parsed : null;
  };
  let userScalable = null;
  if (values['user-scalable'] !== undefined) {
    const text = values['user-scalable'];
    userScalable = !(text === 'no' || text === 'false' || Number(text) === 0);
  }
  return {
    present: true,
    content: cleanText(content, 200),
    width: values.width === undefined ? null : values.width === 'device-width' ? 'device-width' : number(values.width),
    initialScale: number(values['initial-scale']),
    maximumScale: number(values['maximum-scale']),
    userScalable,
  };
}

// The five checks. "limits" can replace some of MOBILE_LAYOUT (for the tests).
function evaluateChecks({ viewport, widths, tap, text, mainWidth }, limits = MOBILE_LAYOUT) {
  const main = widths.find((item) => item.width === mainWidth) || widths[0] || { layoutWidth: 0 };

  // 1. viewport: the width of the screen is used.
  let viewportReason = null;
  if (!viewport.present) viewportReason = 'missing';
  else if (viewport.width === 'device-width' || (viewport.width === null && viewport.initialScale !== null)) viewportReason = null;
  else viewportReason = 'fixed-width';
  if (viewportReason === null && main.layoutWidth > mainWidth + 1) viewportReason = 'wider-than-screen';

  // 2. zoom: the visitor may zoom in. (Without a viewport tag, zooming is always possible.)
  let zoomReason = null;
  if (viewport.userScalable === false) zoomReason = 'user-scalable-no';
  else if (viewport.maximumScale !== null && viewport.maximumScale < limits.minMaximumScale) zoomReason = 'maximum-scale-low';

  // 3. reflow: no sideways scrolling at any of the widths.
  // Without a viewport tag (or with a fixed width) the phone lays the page out at its own virtual width (about 980 px) and
  // shrinks it to fit. Then "sideways scrolling" cannot be measured in a meaningful way, and the viewport check has
  // already failed for this page. So only pages that use the screen width are tested here.
  const usesScreenWidth = viewportReason !== 'missing' && viewportReason !== 'fixed-width';
  const wide = usesScreenWidth ? widths.filter((item) => item.scrollsSideways).map((item) => item.width) : [];

  // 4. tap: no button, link or field that is too small. Nothing to look at counts as passed.
  // 5. text: not too much small text. No text counts as passed.
  const smallShare = text.characters > 0 ? text.smallCharacters / text.characters : 0;

  const checks = {
    viewport: { passed: viewportReason === null, reason: viewportReason, content: viewport.content, width: viewport.width },
    zoom: { passed: zoomReason === null, reason: zoomReason, userScalable: viewport.userScalable, maximumScale: viewport.maximumScale },
    reflow: { passed: wide.length === 0, applicable: usesScreenWidth, widthsWithSidewaysScrolling: wide },
    tap: { passed: tap.violations === 0, applicable: tap.considered > 0, minPx: limits.minTargetPx },
    text: { passed: smallShare <= limits.maxSmallTextShare, applicable: text.characters > 0, smallShare: Math.round(smallShare * 1000) / 1000, minPx: limits.minFontPx, maxSmallShare: limits.maxSmallTextShare },
  };
  const passed = CHECKS.filter((name) => checks[name].passed).length;
  return { checks, passed, total: CHECKS.length };
}

// Cleans the measurements of all widths and makes the result. Returns null if the page gave nothing usable.
function buildLayout(rawMain, rawOthers, options = {}) {
  const limits = options.limits || MOBILE_LAYOUT;
  const mainWidth = options.mainWidth || limits.mainWidth;
  if (!rawMain || typeof rawMain !== 'object') return null;
  const widths = [cleanWidth(rawMain, mainWidth), ...rawOthers.map((entry) => cleanWidth(entry.raw, entry.width))].sort((a, b) => a.width - b.width);
  const viewport = parseViewport(typeof rawMain.viewportContent === 'string' ? rawMain.viewportContent : null);
  const tapRaw = rawMain.tap && typeof rawMain.tap === 'object' ? rawMain.tap : {};
  const exemptRaw = tapRaw.exempt && typeof tapRaw.exempt === 'object' ? tapRaw.exempt : {};
  const tap = {
    found: count(tapRaw.found),
    considered: count(tapRaw.considered),
    violations: count(tapRaw.violations),
    belowComfortable: count(tapRaw.belowComfortable),
    exempt: { inline: count(exemptRaw.inline), browser: count(exemptRaw.browser), spacing: count(exemptRaw.spacing) },
    truncated: Boolean(tapRaw.truncated),
    examples: (Array.isArray(tapRaw.examples) ? tapRaw.examples : []).slice(0, 5).map((item) => ({
      tag: fixedText(item && item.tag, 20),
      label: fixedText(item && item.label, 40),
      widthPx: Number.isFinite(item && item.widthPx) ? Math.round(item.widthPx * 10) / 10 : 0,
      heightPx: Number.isFinite(item && item.heightPx) ? Math.round(item.heightPx * 10) / 10 : 0,
    })),
  };
  const textRaw = rawMain.text && typeof rawMain.text === 'object' ? rawMain.text : {};
  const text = { characters: count(textRaw.characters, 1e9), smallCharacters: count(textRaw.smallCharacters, 1e9), truncated: Boolean(textRaw.truncated) };
  text.smallCharacters = Math.min(text.smallCharacters, text.characters);
  const { checks, passed, total } = evaluateChecks({ viewport, widths, tap, text, mainWidth }, limits);
  return {
    source: 'mobile-layout',
    hasContent: Boolean(rawMain.hasContent),
    mainWidth,
    viewport,
    widths,
    tap,
    text,
    checks,
    passed,
    total,
  };
}

const viewportFor = (width, mainWidth) =>
  width === mainWidth ? EMULATION.mobile.viewport : { width, height: width * 2, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

const failed = (kind, cause) => ({ source: 'mobile-layout', measured: false, stopped: kind === 'cap' ? 'stalled' : 'error', note: MESSAGES[kind], ...(cause ? { cause } : {}) });

// Loads the page on the phone and measures it at every width. A hard time limit protects the scan also when the page makes a call
// of the browser wait for ever.
async function collect(page, address, limits, capMs, pause) {
  await page.setViewport(viewportFor(limits.mainWidth, limits.mainWidth));
  await page.setUserAgent(EMULATION.mobile.userAgent);
  try {
    // "domcontentloaded" and not "load": heavy pages (news sites) can need very long for the "load" event, and the layout is
    // known after the page structure and styles are there. Then wait for the network to become quiet (up to settleMs).
    await page.goto(address, { waitUntil: 'domcontentloaded', timeout: Math.min(limits.loadTimeoutMs, capMs) });
  } catch (err) {
    // Stop a navigation that is still running, so the next test starts from a clean page.
    await page.goto('about:blank', { timeout: 3000 }).catch(() => {});
    return { failed: 'load', cause: err && err.name === 'TimeoutError' ? 'timeout' : 'error' };
  }
  await page.waitForNetworkIdle({ idleTime: 500, timeout: limits.settleMs }).catch(() => {});
  const config = {
    maxElements: limits.maxElements,
    maxTargets: limits.maxTargets,
    maxTextNodes: limits.maxTextNodes,
    pageBudgetMs: limits.pageBudgetMs,
    minTargetPx: limits.minTargetPx,
    comfortableTargetPx: limits.comfortableTargetPx,
    minFontPx: limits.minFontPx,
  };
  const main = await page.evaluate(measureInPage, { ...config, full: true, width: limits.mainWidth });
  const others = [];
  for (const width of limits.widths.filter((value) => value !== limits.mainWidth)) {
    await page.setViewport(viewportFor(width, limits.mainWidth));
    await pause(limits.resizeMs);
    others.push({ width, raw: await page.evaluate(measureInPage, { ...config, full: false, width }) });
  }
  return { main, others };
}

// Runs the mobile layout test on a page that is open in the safe browser.
//   options.limits   replaces some of MOBILE_LAYOUT (for the tests)
//   options.pause    a replacement for the waiting (only for the tests)
// Returns { source, measured: true, ...layout } or { source, measured: false, stopped, note }. It never throws.
async function runMobileLayout(page, address, options = {}) {
  const limits = { ...MOBILE_LAYOUT, ...(options.limits || {}) };
  const pause = options.pause || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const capMs = Math.max(limits.phaseMs - 1000, 1);
  let timer;
  const cap = new Promise((resolve) => {
    timer = setTimeout(resolve, capMs, { failed: 'cap' });
  });
  const work = collect(page, address, limits, capMs, pause);
  work.catch(() => {}); // an error after the time limit must not crash the program
  try {
    const outcome = await Promise.race([work, cap]);
    if (outcome.failed) return failed(outcome.failed, outcome.cause);
    const layout = buildLayout(outcome.main, outcome.others, { limits });
    if (!layout) return failed('error');
    if (!layout.hasContent) return { source: 'mobile-layout', measured: false, stopped: null, note: MESSAGES.noContent, applicable: false };
    return { measured: true, stopped: null, note: null, ...layout };
  } catch (err) {
    return failed('error');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  runMobileLayout,
  measureInPage,
  buildLayout,
  evaluateChecks,
  parseViewport,
  cleanWidth,
  viewportFor,
  MOBILE_LAYOUT,
  CHECKS,
  CHECK_NAMES,
  MESSAGES,
};
