// tests the keyboard use of a page in a real browser, for criterion A3.
//
// axe-core cannot press keys, so this test does it. It presses the Tab key again and again,
// like a person who uses only a keyboard, and records:
//   - which interactive elements receive the focus (reachable),
//   - whether the focus can leave an element (keyboard trap),
//   - whether something on the screen changes when an element receives the focus
//     (visible focus indicator). This is checked with two small screenshots of the element,
//     one with the focus and one without. If they are exactly the same, nothing is shown.
//
// The test only presses the Tab key. It never presses Enter or Space and never clicks,
// so it cannot send forms or start actions of the page.
//
// Use it inside withSafePage(), after the axe-core test:
//   await withSafePage(url, async ({ page }) => testKeyboard(page));
const { UserError } = require('../services/errors');
const { summarizeKeyboard, pickEvidenceIds } = require('../modules/keyboardMeasure');

const LIMITS = {
  maxPresses: 150, // the most Tab presses
  maxVisualChecks: 50, // the most elements whose focus indicator is checked (2 or 3 screenshots each)
  deadlineMs: 20 * 1000, // the most time for the whole test
  maxFramePresses: 40, // the most Tab presses inside one frame (we cannot see inside it)
  maxElementsScanned: 20000, // the most elements searched for interactive elements
  maxCandidates: 2000, // the most interactive elements kept
};

const HELPER_KEY = '__evalcoreKeyboard';

// ---------------------------------------------------------------------------------------
// This function runs INSIDE the page. It must not use anything from outside.
// It prepares the page, finds all interactive elements, and returns the helpers' results.
// ---------------------------------------------------------------------------------------
function installKeyboardHelpers(config) {
  const KEY = '__evalcoreKeyboard';
  const elements = []; // the element of each id
  const ids = new WeakMap();

  // Focus changes must show at once, and the caret and the selection must not change the picture.
  try {
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(
      '*, *::before, *::after { transition: none !important; caret-color: transparent !important; }' +
        'html { scroll-behavior: auto !important; } *::selection { background: transparent !important; }'
    );
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
  } catch (error) {
    // Some pages do not allow it. The test still works, only less exactly.
  }

  const parentOf = (el) => {
    if (el.parentElement) return el.parentElement;
    const root = el.getRootNode && el.getRootNode();
    return root && root.host ? root.host : null;
  };

  const isVisible = (el) => {
    try {
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true })) return false;
    } catch (error) {
      // Older browsers: the size check below is used.
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  const tabAttribute = (el) => {
    const value = el.getAttribute('tabindex');
    if (value === null) return null;
    const number = parseInt(value, 10);
    return Number.isNaN(number) ? null : number;
  };

  const nativelyFocusable = (el) => {
    const tag = el.tagName;
    if (tag === 'A' || tag === 'AREA') return el.hasAttribute('href');
    if (tag === 'BUTTON' || tag === 'SELECT' || tag === 'TEXTAREA') return true;
    if (tag === 'INPUT') return el.type !== 'hidden';
    if (tag === 'SUMMARY') return Boolean(el.parentElement && el.parentElement.tagName === 'DETAILS' && el.parentElement.querySelector(':scope > summary') === el);
    if (tag === 'AUDIO' || tag === 'VIDEO') return el.hasAttribute('controls');
    if (el.hasAttribute('contenteditable') && el.isContentEditable) return true;
    return false;
  };

  // In the Tab order, by the rules of the page: not removed with tabindex="-1", not disabled.
  const isTabbable = (el) => {
    const tabindex = tabAttribute(el);
    if (tabindex !== null && tabindex < 0) return false;
    if (el.matches(':disabled') || el.closest('[inert]')) return false;
    return nativelyFocusable(el) || (tabindex !== null && tabindex >= 0);
  };

  const describe = (el) => {
    const text = (el.getAttribute('aria-label') || el.innerText || el.value || el.getAttribute('title') || el.getAttribute('alt') || '')
      .toString()
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, 80);
    const path = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && depth < 4; depth += 1) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        part += `#${CSS.escape(node.id)}`;
        path.unshift(part);
        break;
      }
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      path.unshift(part);
      node = parent;
    }
    let html = '';
    try {
      html = el.cloneNode(false).outerHTML.slice(0, 200);
    } catch (error) {
      html = '';
    }
    return { tag: el.tagName.toLowerCase(), text, selector: path.join(' > ').slice(0, 300), html };
  };

  const register = (el) => {
    const id = elements.length;
    elements.push(el);
    ids.set(el, id);
    return id;
  };

  // The element that has the focus now (also inside shadow trees).
  const deepActive = () => {
    let active = document.activeElement;
    while (active && active.shadowRoot && active.shadowRoot.activeElement) active = active.shadowRoot.activeElement;
    return active;
  };

  // The part of the page that must change when the element gets the focus: the element,
  // its label, and a small parent (many pages show the focus on the parent or the label).
  const regionOf = (el) => {
    const rect = el.getBoundingClientRect();
    const area = Math.max(1, rect.width * rect.height);
    let left = rect.left;
    let top = rect.top;
    let right = rect.right;
    let bottom = rect.bottom;
    const related = [];
    const label = (el.closest && el.closest('label')) || (el.labels && el.labels[0]);
    if (label) related.push(label);
    const parent = el.parentElement;
    if (parent) {
      const parentRect = parent.getBoundingClientRect();
      if (parentRect.width * parentRect.height <= area * 6 + 400) related.push(parent);
    }
    for (const other of related) {
      const box = other.getBoundingClientRect();
      if (box.width > 0 && box.height > 0) {
        left = Math.min(left, box.left);
        top = Math.min(top, box.top);
        right = Math.max(right, box.right);
        bottom = Math.max(bottom, box.bottom);
      }
    }
    const pad = 6;
    const x = Math.max(0, left - pad + window.scrollX);
    const y = Math.max(0, top - pad + window.scrollY);
    const width = Math.min(right + pad + window.scrollX - x, 1000);
    const height = Math.min(bottom + pad + window.scrollY - y, 700);
    return width < 2 || height < 2 ? null : { x, y, width, height };
  };

  const STANDALONE_ROLES = new Set(['button', 'link', 'checkbox', 'switch', 'textbox', 'searchbox', 'combobox', 'slider', 'spinbutton']);
  const SKIP_TAGS = new Set(['HTML', 'BODY', 'LABEL', 'OPTION', 'OPTGROUP', 'SELECT', 'DATALIST', 'MAP', 'AREA', 'IFRAME', 'FRAME']);

  // Finds the interactive elements of the page, in the order of the page.
  const collect = () => {
    const all = [];
    const roots = [document];
    while (roots.length > 0 && all.length < config.maxScan) {
      const root = roots.pop();
      for (const el of root.querySelectorAll('*')) {
        all.push(el);
        if (el.shadowRoot) roots.push(el.shadowRoot);
      }
    }

    // In a group of radio buttons the Tab key reaches only one: the checked one, or the first.
    const radioChoice = new Map();
    for (const el of all) {
      if (el.tagName === 'INPUT' && el.type === 'radio' && el.name && !el.disabled) {
        const scope = el.form || el.getRootNode();
        if (!radioChoice.has(scope)) radioChoice.set(scope, new Map());
        const groups = radioChoice.get(scope);
        const current = groups.get(el.name);
        if (!current || (el.checked && !current.checked)) groups.set(el.name, el);
      }
    }
    const radioAllowed = (el) => {
      if (!(el.tagName === 'INPUT' && el.type === 'radio' && el.name)) return true;
      const groups = radioChoice.get(el.form || el.getRootNode());
      return !groups || groups.get(el.name) === el;
    };

    const found = []; // { el, kind, docIndex }
    const tabbableSet = new Set();
    all.forEach((el, docIndex) => {
      if (isTabbable(el) && radioAllowed(el) && isVisible(el)) {
        tabbableSet.add(el);
        found.push({ el, kind: 'tabbable', docIndex });
      }
    });

    const hasTabbableInside = new Set();
    for (const el of tabbableSet) {
      let parent = parentOf(el);
      for (let depth = 0; parent && depth < 60; depth += 1) {
        hasTabbableInside.add(parent);
        parent = parentOf(parent);
      }
    }
    const insideTabbable = (el) => {
      let parent = parentOf(el);
      for (let depth = 0; parent && depth < 60; depth += 1) {
        if (tabbableSet.has(parent)) return true;
        parent = parentOf(parent);
      }
      return false;
    };

    // Elements that look like controls but are not in the Tab order: they work only with a mouse.
    const suspects = new Map();
    all.forEach((el, docIndex) => {
      if (tabbableSet.has(el) || SKIP_TAGS.has(el.tagName) || el.ownerSVGElement) return;
      if (hasTabbableInside.has(el) || tabAttribute(el) !== null) return;
      const role = (el.getAttribute('role') || '').toLowerCase();
      let kind = null;
      if (STANDALONE_ROLES.has(role) && el.getAttribute('aria-disabled') !== 'true') {
        kind = 'role';
      } else if (typeof el.onclick === 'function' || el.hasAttribute('onclick')) {
        kind = 'mouse-only';
      }
      if (!kind && !role) {
        const style = getComputedStyle(el);
        const parent = parentOf(el);
        if (style.cursor === 'pointer' && (!parent || getComputedStyle(parent).cursor !== 'pointer')) kind = 'mouse-only';
      }
      if (!kind || insideTabbable(el) || !isVisible(el)) return;
      const rect = el.getBoundingClientRect();
      if (rect.width < 8 || rect.height < 8) return;
      suspects.set(el, { el, kind, docIndex });
    });
    // Keep only the outer element when one suspect is inside another.
    for (const [el, suspect] of suspects) {
      let parent = parentOf(el);
      let inner = false;
      for (let depth = 0; parent && depth < 60; depth += 1) {
        if (suspects.has(parent)) {
          inner = true;
          break;
        }
        parent = parentOf(parent);
      }
      if (!inner) found.push(suspect);
    }

    found.sort((a, b) => a.docIndex - b.docIndex);
    return found.slice(0, config.maxCandidates).map((item) => ({ id: register(item.el), kind: item.kind, docIndex: item.docIndex }));
  };

  const api = {
    collect,
    reset() {
      window.scrollTo(0, 0);
      const active = document.activeElement;
      if (active && active !== document.body) active.blur();
    },
    // What has the focus now?
    readActive() {
      const active = deepActive();
      if (!active || active === document.body || active === document.documentElement) return { type: 'body' };
      let id = ids.get(active);
      let added = false;
      if (id === undefined) {
        id = register(active);
        added = true;
      }
      if (active.tagName === 'IFRAME' || active.tagName === 'FRAME') return { type: 'frame', id };
      return { type: 'element', id, added };
    },
    clip: (id) => regionOf(elements[id]),
    blur: (id) => elements[id].blur(),
    focus: (id) => elements[id].focus({ preventScroll: true }),
    labels: (wanted) => Object.fromEntries(wanted.map((id) => [id, describe(elements[id])])),
    frames: () => document.querySelectorAll('iframe, frame').length,
  };
  Object.defineProperty(window, KEY, { value: api, configurable: true });
  return { candidates: api.collect() };
}

const sameImage = (a, b) => Buffer.from(a).equals(Buffer.from(b));

// Is something visible changing when the element gets the focus?
//   'missing'       the picture is exactly the same with and without the focus
//   'visible'       the picture changes because of the focus
//   'inconclusive'  the picture changes by itself (an animation), so the test cannot tell
async function checkFocusVisible(page, call, id) {
  const clip = await call('clip', id);
  if (!clip) return 'inconclusive';
  const shot = () => page.screenshot({ clip, type: 'png' });
  const focused = await shot();
  await call('blur', id);
  try {
    const unfocused = await shot();
    if (sameImage(focused, unfocused)) return 'missing';
    const again = await shot();
    return sameImage(unfocused, again) ? 'visible' : 'inconclusive';
  } finally {
    await call('focus', id); // the next Tab press continues from this element
  }
}

// Presses the Tab key through the page and returns what happened (see keyboardMeasure.js).
async function runKeyboardTest(page, options = {}) {
  const limits = { ...LIMITS, ...(options.limits || {}) };
  const startedAt = Date.now();
  const deadline = startedAt + limits.deadlineMs;
  const call = (method, ...args) => page.evaluate((key, name, params) => window[key][name](...params), HELPER_KEY, method, args);

  const prepared = await page.evaluate(installKeyboardHelpers, { maxScan: limits.maxElementsScanned, maxCandidates: limits.maxCandidates });
  const candidates = [...prepared.candidates];
  await call('reset');
  const setupMs = Date.now() - startedAt; // the time to find the interactive elements, before the first Tab press

  const reached = [];
  const seen = new Set();
  const focus = {};
  const frameIds = new Set();
  let previousId = null;
  let sameCount = 0;
  let bodyStops = 0;
  let trap = null;
  let loop = false;
  let truncated = false;
  let visualChecks = 0;
  let presses = 0;

  for (;;) {
    if (presses >= limits.maxPresses || Date.now() > deadline) {
      truncated = true;
      break;
    }
    await page.keyboard.press('Tab');
    presses += 1;
    const active = await call('readActive');

    if (active.type === 'body') {
      // The focus left all elements. The next Tab press starts again at the top of the page.
      bodyStops += 1;
      previousId = null;
      sameCount = 0;
      if (bodyStops >= 2) break;
      continue;
    }

    if (active.type === 'frame') {
      // We cannot see inside a frame. A few presses stay in the frame, then the focus comes out.
      frameIds.add(active.id);
      sameCount = active.id === previousId ? sameCount + 1 : 0;
      previousId = active.id;
      if (sameCount >= limits.maxFramePresses) break;
      continue;
    }

    if (active.added) candidates.push({ id: active.id, kind: 'tabbable', docIndex: null });

    if (active.id === previousId) {
      sameCount += 1;
      if (sameCount >= 2) {
        trap = { id: active.id }; // three presses, and the focus never moved
        break;
      }
      continue;
    }
    previousId = active.id;
    sameCount = 0;

    if (seen.has(active.id)) {
      // Back at an element we know. If the focus never left the elements, it only goes around.
      loop = bodyStops === 0;
      break;
    }
    seen.add(active.id);
    reached.push(active.id);

    if (visualChecks < limits.maxVisualChecks && Date.now() < deadline) {
      visualChecks += 1;
      focus[active.id] = await checkFocusVisible(page, call, active.id);
    }
  }

  const frames = Math.max(frameIds.size, await call('frames'));
  return { candidates, reached, focus, trap, loop, truncated, frames, presses, setupMs, elapsedMs: Date.now() - startedAt };
}

// Runs the whole test and returns the summary: { measuredValue?, note?, measurement, evidence }.
async function testKeyboard(page, options = {}) {
  let raw;
  try {
    raw = await runKeyboardTest(page, options);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError('The keyboard test could not run on this page.');
  }
  let labels = {};
  try {
    labels = await page.evaluate((key, wanted) => window[key].labels(wanted), HELPER_KEY, pickEvidenceIds(raw));
  } catch (err) {
    // The description of the elements is only extra information.
  }
  return summarizeKeyboard(raw, labels);
}

module.exports = { testKeyboard, runKeyboardTest, LIMITS };