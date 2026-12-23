// Tests for the mobile layout test (A14), the parts that need no Chrome: the five checks, the cleaning of what a page
// gives back, and the run with a pretend page. The measuring script inside the page is tested in a real Chrome
// (tests/browser/mobileLayout.browser.test.js).
const {
  runMobileLayout,
  buildLayout,
  evaluateChecks,
  parseViewport,
  cleanWidth,
  viewportFor,
  measureInPage,
  MOBILE_LAYOUT,
  CHECKS,
  CHECK_NAMES,
  MESSAGES,
} = require('../src/browser/mobileLayout');
const { EMULATION } = require('../src/browser/inpMeasure');

const ADDRESS = 'https://www.example.com/page';
const GOOD_VIEWPORT = 'width=device-width, initial-scale=1';

// What the script inside the page gives back for one screen width.
const rawWidth = (extra = {}) => ({ layoutWidth: 412, scrollWidth: 412, overflowPx: 0, clipsSideways: false, culprits: [], truncated: false, ...extra });
// ... for the main width, with the viewport tag, the buttons and the text.
const rawMain = (extra = {}) => ({
  ...rawWidth(),
  viewportContent: GOOD_VIEWPORT,
  hasContent: true,
  textLength: 900,
  tap: { found: 20, considered: 15, violations: 0, belowComfortable: 3, exempt: { inline: 2, browser: 1, spacing: 2 }, truncated: false, examples: [] },
  text: { characters: 1000, smallCharacters: 100, truncated: false },
  ...extra,
});
const rawOthers = (a = {}, b = {}) => [
  { width: 320, raw: rawWidth({ layoutWidth: 320, scrollWidth: 320, ...a }) },
  { width: 768, raw: rawWidth({ layoutWidth: 768, scrollWidth: 768, ...b }) },
];
const layout = (main = {}, others = rawOthers()) => buildLayout(rawMain(main), others);
const checkOf = (result, name) => result.checks[name];

describe('the viewport tag (parseViewport)', () => {
  test('reads the usual tag', () => {
    expect(parseViewport(GOOD_VIEWPORT)).toEqual({ present: true, content: GOOD_VIEWPORT, width: 'device-width', initialScale: 1, maximumScale: null, userScalable: null });
  });

  test('reads a fixed width, the scales and user-scalable, in any case and with ";" or spaces', () => {
    expect(parseViewport('WIDTH=1024; Initial-Scale=0.5')).toMatchObject({ width: 1024, initialScale: 0.5 });
    expect(parseViewport('width=device-width maximum-scale=1.0 minimum-scale=1')).toMatchObject({ width: 'device-width', maximumScale: 1 });
    expect(parseViewport('width = device-width , user-scalable = no')).toMatchObject({ width: 'device-width', userScalable: false });
  });

  test('user-scalable: "no", "false" and 0 mean no; "yes", 1 and other values mean yes', () => {
    for (const value of ['no', 'NO', 'false', '0']) expect(parseViewport(`user-scalable=${value}`).userScalable).toBe(false);
    for (const value of ['yes', '1', 'device-width']) expect(parseViewport(`user-scalable=${value}`).userScalable).toBe(true);
  });

  test('a tag without a content, or an empty one, is present but has no values', () => {
    expect(parseViewport('')).toMatchObject({ present: true, width: null, initialScale: null, maximumScale: null, userScalable: null });
    expect(parseViewport('nonsense, ,; =')).toMatchObject({ present: true, width: null });
  });

  test('no tag at all', () => {
    for (const value of [null, undefined, 5, {}]) expect(parseViewport(value)).toMatchObject({ present: false, content: null });
  });

  test('a number that is not a number is null', () => {
    expect(parseViewport('width=abc, initial-scale=x')).toMatchObject({ width: null, initialScale: null });
  });

  test('a long content is cut, and control characters are removed', () => {
    const result = parseViewport(`width=device-width\u0000${'x'.repeat(500)}`);
    expect(result.content.length).toBeLessThanOrEqual(203);
    expect(result.content).not.toContain('\u0000');
  });
});

describe('check 1: the viewport setting', () => {
  const reasonOf = (content, main = {}) => checkOf(layout({ viewportContent: content, ...main }), 'viewport');

  test('passes with width=device-width, with or without more values', () => {
    expect(reasonOf('width=device-width').passed).toBe(true);
    expect(reasonOf('width=device-width, initial-scale=1, viewport-fit=cover').passed).toBe(true);
  });

  test('passes with only initial-scale (the phone then uses the width of its screen)', () => {
    expect(reasonOf('initial-scale=1').passed).toBe(true);
  });

  test('fails without the tag', () => {
    expect(reasonOf(null)).toMatchObject({ passed: false, reason: 'missing' });
  });

  test('fails with an empty tag or a tag without width and scale', () => {
    expect(reasonOf('')).toMatchObject({ passed: false, reason: 'fixed-width' });
    expect(reasonOf('maximum-scale=5')).toMatchObject({ passed: false, reason: 'fixed-width' });
  });

  test('fails with a fixed width, also a narrow one', () => {
    expect(reasonOf('width=1024')).toMatchObject({ passed: false, reason: 'fixed-width' });
    expect(reasonOf('width=320, initial-scale=1')).toMatchObject({ passed: false, reason: 'fixed-width' });
  });

  test('fails when the page is still wider than the screen (413 pixels or more on the 412 pixel phone), but not at 413 or less', () => {
    expect(reasonOf(GOOD_VIEWPORT, { layoutWidth: 980 })).toMatchObject({ passed: false, reason: 'wider-than-screen' });
    expect(reasonOf(GOOD_VIEWPORT, { layoutWidth: 414 })).toMatchObject({ passed: false, reason: 'wider-than-screen' });
    expect(reasonOf(GOOD_VIEWPORT, { layoutWidth: 413 }).passed).toBe(true);
    expect(reasonOf(GOOD_VIEWPORT, { layoutWidth: 412 }).passed).toBe(true);
  });
});

describe('check 2: zooming', () => {
  const zoomOf = (content) => checkOf(layout({ viewportContent: content }), 'zoom');

  test('passes without limits, and without a viewport tag', () => {
    expect(zoomOf(GOOD_VIEWPORT).passed).toBe(true);
    expect(zoomOf(null).passed).toBe(true);
    expect(zoomOf('width=device-width, user-scalable=yes').passed).toBe(true);
  });

  test('fails with user-scalable=no', () => {
    expect(zoomOf('width=device-width, user-scalable=no')).toMatchObject({ passed: false, reason: 'user-scalable-no' });
    expect(zoomOf('width=device-width, user-scalable=0').passed).toBe(false);
  });

  test('fails with a maximum scale below 2, passes with 2 or more', () => {
    expect(zoomOf('width=device-width, maximum-scale=1')).toMatchObject({ passed: false, reason: 'maximum-scale-low' });
    expect(zoomOf('width=device-width, maximum-scale=1.99').passed).toBe(false);
    expect(zoomOf('width=device-width, maximum-scale=2').passed).toBe(true);
    expect(zoomOf('width=device-width, maximum-scale=5').passed).toBe(true);
  });

  test('"no" wins over a large maximum scale', () => {
    expect(zoomOf('width=device-width, maximum-scale=10, user-scalable=no').passed).toBe(false);
  });
});

describe('check 3: no sideways scrolling', () => {
  test('passes when no width scrolls sideways', () => {
    expect(checkOf(layout(), 'reflow')).toEqual({ passed: true, applicable: true, widthsWithSidewaysScrolling: [] });
  });

  test('fails when the visitor has to scroll sideways at any one width, and lists the widths', () => {
    const at320 = layout({}, rawOthers({ scrollWidth: 900, overflowPx: 580 }));
    expect(checkOf(at320, 'reflow')).toEqual({ passed: false, applicable: true, widthsWithSidewaysScrolling: [320] });
    const atMain = layout({ scrollWidth: 900, overflowPx: 488 });
    expect(checkOf(atMain, 'reflow').widthsWithSidewaysScrolling).toEqual([412]);
    const at768 = layout({}, rawOthers({}, { scrollWidth: 900, overflowPx: 132 }));
    expect(checkOf(at768, 'reflow').widthsWithSidewaysScrolling).toEqual([768]);
    const all = layout({ overflowPx: 5 }, rawOthers({ overflowPx: 5 }, { overflowPx: 5 }));
    expect(checkOf(all, 'reflow').widthsWithSidewaysScrolling).toEqual([320, 412, 768]);
  });

  test('1 pixel is allowed (rounding), 2 pixels are not', () => {
    expect(checkOf(layout({ overflowPx: 1 }), 'reflow').passed).toBe(true);
    expect(checkOf(layout({ overflowPx: 2 }), 'reflow').passed).toBe(false);
  });

  test('a page that is wider but cuts the extra part off (overflow-x: hidden) does not make the visitor scroll: passes, and the facts are kept', () => {
    const result = layout({ overflowPx: 488, clipsSideways: true });
    expect(checkOf(result, 'reflow').passed).toBe(true);
    expect(result.widths.find((item) => item.width === 412)).toMatchObject({ overflowPx: 488, clipsSideways: true, scrollsSideways: false });
  });

  test('the widths are sorted, and the main width is the one that was given as the main one', () => {
    const result = layout();
    expect(result.widths.map((item) => item.width)).toEqual([320, 412, 768]);
    expect(result.mainWidth).toBe(412);
  });

  test('the elements that are too wide are kept for the width where they were found, cleaned and cut to 5', () => {
    const culprits = Array.from({ length: 9 }, (_, i) => ({ tag: 'table', label: `T${i}\u0000${'x'.repeat(100)}`, widthPx: 900.4, beyondPx: 500.6 }));
    const result = layout({}, rawOthers({ overflowPx: 580, culprits }));
    const found = result.widths.find((item) => item.width === 320).culprits;
    expect(found).toHaveLength(5);
    expect(found[0]).toMatchObject({ tag: 'table', widthPx: 900, beyondPx: 501 });
    expect(found[0].label.length).toBeLessThanOrEqual(43);
    expect(found[0].label).not.toContain('\u0000');
  });
});

describe('check 3 on a page without a usable viewport tag', () => {
  const wideAll = rawOthers({ scrollWidth: 980, overflowPx: 568 }, { scrollWidth: 980, overflowPx: 212 });
  test.each([[null, 'missing'], ['width=1024', 'fixed-width']])('sideways scrolling is not measured when the tag is %s (the viewport check already fails)', (content) => {
    const result = layout({ viewportContent: content, scrollWidth: 980, overflowPx: 568 }, wideAll);
    expect(checkOf(result, 'reflow')).toEqual({ passed: true, applicable: false, widthsWithSidewaysScrolling: [] });
    expect(checkOf(result, 'viewport').passed).toBe(false);
    expect(result.passed).toBe(4);
  });
});

describe('check 4: the size of buttons, links and fields', () => {
  const tapOf = (tap) => checkOf(layout({ tap: { found: 10, considered: 10, violations: 0, belowComfortable: 0, exempt: {}, truncated: false, examples: [], ...tap } }), 'tap');

  test('passes when none is too small', () => {
    expect(tapOf({ violations: 0 })).toEqual({ passed: true, applicable: true, minPx: 24 });
  });

  test('fails when one is too small', () => {
    expect(tapOf({ violations: 1 }).passed).toBe(false);
    expect(tapOf({ violations: 7 }).passed).toBe(false);
  });

  test('nothing to look at passes, and says so', () => {
    expect(tapOf({ found: 0, considered: 0, violations: 0 })).toEqual({ passed: true, applicable: false, minPx: 24 });
  });

  test('the counts, the exceptions and the examples are kept', () => {
    const result = layout({
      tap: {
        found: 40, considered: 30, violations: 2, belowComfortable: 12, exempt: { inline: 6, browser: 3, spacing: 1 }, truncated: true,
        examples: [{ tag: 'button', label: 'Close', widthPx: 20.04, heightPx: 18.46 }],
      },
    });
    expect(result.tap).toEqual({
      found: 40, considered: 30, violations: 2, belowComfortable: 12, exempt: { inline: 6, browser: 3, spacing: 1 }, truncated: true,
      examples: [{ tag: 'button', label: 'Close', widthPx: 20, heightPx: 18.5 }],
    });
  });
});

describe('check 5: the size of the text', () => {
  const textOf = (characters, smallCharacters) => checkOf(layout({ text: { characters, smallCharacters, truncated: false } }), 'text');

  test('passes when at most 40% of the text is smaller than 12 pixels', () => {
    expect(textOf(1000, 0).passed).toBe(true);
    expect(textOf(1000, 400)).toMatchObject({ passed: true, smallShare: 0.4 });
  });

  test('fails when more than 40% of the text is small', () => {
    expect(textOf(1000, 401).passed).toBe(false);
    expect(textOf(1000, 1000)).toMatchObject({ passed: false, smallShare: 1 });
  });

  test('no text passes, and says so', () => {
    expect(textOf(0, 0)).toMatchObject({ passed: true, applicable: false, smallShare: 0 });
  });

  test('the number of small letters can never be more than all letters', () => {
    const result = layout({ text: { characters: 100, smallCharacters: 5000, truncated: false } });
    expect(result.text.smallCharacters).toBe(100);
  });

  test('keeps the limits it used', () => {
    expect(textOf(1000, 0)).toMatchObject({ minPx: 12, maxSmallShare: 0.4 });
  });
});

describe('the result of all five checks', () => {
  test('a good page passes all five', () => {
    const result = layout();
    expect(result.passed).toBe(5);
    expect(result.total).toBe(5);
    expect(CHECKS).toEqual(['viewport', 'zoom', 'reflow', 'tap', 'text']);
    expect(Object.keys(result.checks)).toEqual(CHECKS);
    for (const name of CHECKS) expect(CHECK_NAMES[name]).toEqual(expect.any(String));
  });

  test('every check counts once', () => {
    expect(layout({ viewportContent: null }).passed).toBe(4);
    expect(layout({ viewportContent: 'width=device-width, user-scalable=no' }).passed).toBe(4);
    expect(layout({ overflowPx: 50 }).passed).toBe(4);
    expect(layout({ tap: { found: 1, considered: 1, violations: 1 } }).passed).toBe(4);
    expect(layout({ text: { characters: 10, smallCharacters: 10 } }).passed).toBe(4);
    expect(layout({ viewportContent: 'width=device-width, user-scalable=no', overflowPx: 50, tap: { found: 1, considered: 1, violations: 1 }, text: { characters: 10, smallCharacters: 10 } }).passed).toBe(1);
  });

  test('without a viewport tag, the page is wide and nothing scrolls sideways: only the viewport check fails', () => {
    const result = layout({ viewportContent: null, layoutWidth: 980, scrollWidth: 980 }, rawOthers({ layoutWidth: 980, scrollWidth: 980 }, { layoutWidth: 980, scrollWidth: 980 }));
    expect(result.passed).toBe(4);
    expect(checkOf(result, 'viewport').passed).toBe(false);
  });

  test('the limits can be replaced (the numbers of the rubric may change)', () => {
    const base = layout();
    const strict = evaluateChecks({ viewport: base.viewport, widths: base.widths, tap: base.tap, text: { characters: 1000, smallCharacters: 100 }, mainWidth: 412 }, { ...MOBILE_LAYOUT, maxSmallTextShare: 0.05 });
    expect(strict.checks.text.passed).toBe(false);
    expect(strict.passed).toBe(4);
  });

  test('can be saved as JSON', () => {
    const result = layout();
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});

describe('a page cannot cheat or break the test', () => {
  test('numbers that are not numbers become 0 and texts that are not texts become empty', () => {
    const result = layout({
      layoutWidth: 'wide',
      tap: { found: 'x', considered: -5, violations: NaN, belowComfortable: Infinity, exempt: { inline: null, browser: {}, spacing: '3' }, examples: [{ tag: 5, label: { x: 1 }, widthPx: 'a', heightPx: null }, null, 'x'] },
      text: { characters: 'many', smallCharacters: {} },
    });
    expect(result.tap).toMatchObject({ found: 0, considered: 0, violations: 0, belowComfortable: 0, exempt: { inline: 0, browser: 0, spacing: 0 } });
    expect(result.tap.examples).toEqual([
      { tag: '', label: '', widthPx: 0, heightPx: 0 },
      { tag: '', label: '', widthPx: 0, heightPx: 0 },
      { tag: '', label: '', widthPx: 0, heightPx: 0 },
    ]);
    expect(result.text).toEqual({ characters: 0, smallCharacters: 0, truncated: false });
    expect(result.widths.find((item) => item.width === 412).layoutWidth).toBe(0);
  });

  test('huge numbers are cut', () => {
    const width = cleanWidth(rawWidth({ overflowPx: 1e12, layoutWidth: 1e12 }), 412);
    expect(width.overflowPx).toBeLessThanOrEqual(1e6);
    expect(width.layoutWidth).toBeLessThanOrEqual(1e6);
  });

  test('lists that are not lists are ignored', () => {
    const result = layout({ tap: { examples: 'x' } }, rawOthers({ culprits: 'x' }));
    expect(result.tap.examples).toEqual([]);
    expect(result.widths.find((item) => item.width === 320).culprits).toEqual([]);
  });

  test('a page that gives back something that is not an object gives no result', () => {
    for (const bad of [null, undefined, 'x', 5]) expect(buildLayout(bad, rawOthers())).toBeNull();
  });

  test('a width where the page gave back nothing is counted as 0 pixels, not as a problem', () => {
    const result = buildLayout(rawMain(), [{ width: 320, raw: null }, { width: 768, raw: undefined }]);
    expect(result.widths.map((item) => item.scrollsSideways)).toEqual([false, false, false]);
  });
});

describe('the run with a pretend page', () => {
  function setup({ main = rawMain(), others = {}, gotoFails = false, evaluateThrowsAt = null, hang = false, viewportFails = false } = {}) {
    const log = { viewports: [], agents: [], goto: [], evaluate: [], pauses: [] };
    const page = {
      setViewport: async (viewport) => {
        if (viewportFails) throw new Error('Target closed');
        log.viewports.push(viewport);
      },
      setUserAgent: async (agent) => log.agents.push(agent),
      goto: async (address, options) => {
        if (gotoFails) throw new Error('net::ERR_FAILED');
        log.goto.push({ address, options });
      },
      waitForNetworkIdle: async () => {},
      evaluate: async (script, config) => {
        log.evaluate.push({ script, config });
        if (hang) return new Promise(() => {});
        if (evaluateThrowsAt === config.width) throw new Error('Execution context was destroyed');
        if (config.full) return main;
        return rawWidth({ layoutWidth: config.width, scrollWidth: config.width, ...(others[config.width] || {}) });
      },
    };
    return { page, log, pause: async (ms) => log.pauses.push(ms) };
  }
  const run = (env, options = {}) => runMobileLayout(env.page, ADDRESS, { pause: env.pause, ...options });

  test('loads the page on the phone, measures the main width in full, and the other widths for sideways scrolling', async () => {
    const env = setup();
    const result = await run(env);
    expect(result).toMatchObject({ measured: true, passed: 5, total: 5, stopped: null, note: null, source: 'mobile-layout' });
    expect(env.log.goto).toHaveLength(1);
    expect(env.log.goto[0].address).toBe(ADDRESS);
    expect(env.log.goto[0].options.waitUntil).toBe('domcontentloaded');
    expect(env.log.agents).toEqual([EMULATION.mobile.userAgent]);
    expect(env.log.viewports.map((viewport) => viewport.width)).toEqual([412, 320, 768]);
    expect(env.log.viewports[0]).toEqual(EMULATION.mobile.viewport);
    for (const viewport of env.log.viewports) expect(viewport).toMatchObject({ isMobile: true, hasTouch: true });
    expect(env.log.evaluate.map((call) => [call.config.width, call.config.full])).toEqual([[412, true], [320, false], [768, false]]);
    expect(env.log.evaluate[0].script).toBe(measureInPage);
    expect(env.log.pauses).toEqual([MOBILE_LAYOUT.resizeMs, MOBILE_LAYOUT.resizeMs]);
  });

  test('gives the script the limits', async () => {
    const env = setup();
    await run(env);
    expect(env.log.evaluate[0].config).toEqual({
      full: true, width: 412, maxElements: 4000, maxTargets: 400, maxTextNodes: 6000, pageBudgetMs: 2500, minTargetPx: 24, comfortableTargetPx: 44, minFontPx: 12,
    });
  });

  test('a page that is too wide at one width is found', async () => {
    const env = setup({ others: { 320: { scrollWidth: 900, overflowPx: 580 } } });
    const result = await run(env);
    expect(result.passed).toBe(4);
    expect(result.checks.reflow.widthsWithSidewaysScrolling).toEqual([320]);
  });

  test('a page that cannot be loaded gives no result and a safe message, and does not throw', async () => {
    const env = setup({ gotoFails: true });
    const result = await run(env);
    expect(result).toEqual({ source: 'mobile-layout', measured: false, stopped: 'error', note: MESSAGES.load, cause: 'error' });
    expect(env.log.evaluate).toHaveLength(0);
  });

  test('a page that loads too slowly gives the cause "timeout", and the running navigation is stopped', async () => {
    const env = setup();
    const addresses = [];
    env.page.goto = async (address) => {
      addresses.push(address);
      if (address === ADDRESS) {
        const err = new Error('Navigation timeout of 16000 ms exceeded');
        err.name = 'TimeoutError';
        throw err;
      }
    };
    const result = await run(env);
    expect(result).toEqual({ source: 'mobile-layout', measured: false, stopped: 'error', note: MESSAGES.load, cause: 'timeout' });
    expect(addresses).toEqual([ADDRESS, 'about:blank']);
  });

  test('a browser that cannot be set up gives "error", and does not throw', async () => {
    const result = await run(setup({ viewportFails: true }));
    expect(result).toMatchObject({ measured: false, stopped: 'error', note: MESSAGES.error });
  });

  test('a script that fails at one width ends the test with "error", and does not throw', async () => {
    for (const width of [412, 320, 768]) {
      const result = await run(setup({ evaluateThrowsAt: width }));
      expect(result).toMatchObject({ measured: false, stopped: 'error', note: MESSAGES.error });
    }
  });

  test('a page that gives back something that is not an object gives "error"', async () => {
    const result = await run(setup({ main: 'nothing' }));
    expect(result).toMatchObject({ measured: false, stopped: 'error', note: MESSAGES.error });
  });

  test('a page without content gives no value and is "not applicable"', async () => {
    const result = await run(setup({ main: rawMain({ hasContent: false, textLength: 0 }) }));
    expect(result).toEqual({ source: 'mobile-layout', measured: false, stopped: null, note: MESSAGES.noContent, applicable: false });
  });

  test('a page that never answers is stopped by the hard time limit', async () => {
    const started = Date.now();
    const result = await run(setup({ hang: true }), { limits: { phaseMs: 800 } });
    expect(Date.now() - started).toBeLessThan(3000);
    expect(result).toEqual({ source: 'mobile-layout', measured: false, stopped: 'stalled', note: MESSAGES.cap });
  });

  test('a page that never finishes loading is stopped by the hard time limit too', async () => {
    const env = setup();
    env.page.goto = () => new Promise(() => {});
    const result = await run(env, { limits: { phaseMs: 800, loadTimeoutMs: 10000 } });
    expect(result).toMatchObject({ measured: false });
    expect(['error', 'stalled']).toContain(result.stopped);
  });

  test('an error after the time limit does not crash the program', async () => {
    const env = setup();
    env.page.evaluate = () => new Promise((resolve, reject) => setTimeout(() => reject(new Error('late')), 1000));
    const result = await run(env, { limits: { phaseMs: 400 } });
    expect(result).toMatchObject({ measured: false, stopped: 'stalled' });
    await new Promise((resolve) => setTimeout(resolve, 1300));
  });

  test('the limits can be replaced, and the other widths follow', async () => {
    const env = setup();
    await run(env, { limits: { widths: [360, 412], mainWidth: 412 } });
    expect(env.log.viewports.map((viewport) => viewport.width)).toEqual([412, 360]);
  });

  test('the result can be saved as JSON', async () => {
    const result = await run(setup());
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});

describe('the screens', () => {
  test('the main width is the phone of Lighthouse; the others are phones with the same settings', () => {
    expect(viewportFor(412, 412)).toBe(EMULATION.mobile.viewport);
    expect(viewportFor(320, 412)).toEqual({ width: 320, height: 640, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    expect(viewportFor(768, 412)).toMatchObject({ width: 768, isMobile: true });
  });

  test('the settings are sensible', () => {
    expect(MOBILE_LAYOUT.widths).toEqual([320, 412, 768]);
    expect(MOBILE_LAYOUT.mainWidth).toBe(412);
    expect(MOBILE_LAYOUT.minTargetPx).toBe(24);
    expect(MOBILE_LAYOUT.comfortableTargetPx).toBe(44);
    expect(MOBILE_LAYOUT.minFontPx).toBe(12);
    expect(MOBILE_LAYOUT.maxSmallTextShare).toBe(0.4);
    expect(MOBILE_LAYOUT.minMaximumScale).toBe(2);
    expect(MOBILE_LAYOUT.phaseMs).toBeLessThanOrEqual(30 * 1000);
  });
});
