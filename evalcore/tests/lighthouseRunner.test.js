// Tests of the Lighthouse runner (no Chrome and no real Lighthouse needed).
const {
  runLighthouse,
  summarizeLighthouse,
  pruneAudit,
  pruneValue,
  cleanText,
  messageForCode,
  buildFlags,
  formatSummaryText,
  LIMITS,
  DEFAULT_AUDIT_IDS,
  PRUNE,
  MESSAGES,
} = require('../src/browser/lighthouseRunner');
const { UserError } = require('../src/services/errors');
const { parseArgs } = require('../src/browser/checkLighthouse');

// A small result that looks like the "lhr" of Lighthouse.
const lhr = (extra = {}) => ({
  lighthouseVersion: '13.5.0',
  requestedUrl: 'https://example.com/',
  finalDisplayedUrl: 'https://example.com/',
  fetchTime: '2026-10-13T10:00:00.000Z',
  runWarnings: [],
  configSettings: { formFactor: 'mobile', throttlingMethod: 'simulate' },
  audits: {
    'largest-contentful-paint': { title: 'Largest Contentful Paint', score: 0.9, scoreDisplayMode: 'numeric', numericValue: 1800.5, numericUnit: 'millisecond', displayValue: '1.8 s' },
    'cumulative-layout-shift': { title: 'Cumulative Layout Shift', score: 1, scoreDisplayMode: 'numeric', numericValue: 0.004, numericUnit: 'unitless', displayValue: '0.004' },
  },
  ...extra,
});

describe('cleanText and pruneValue', () => {
  test('cleanText removes control characters and cuts long texts', () => {
    expect(cleanText('a\u0007b\u0000c')).toBe('abc');
    expect(cleanText('x'.repeat(500), 10)).toBe(`${'x'.repeat(10)}...`);
    expect(cleanText(42)).toBe('42');
  });

  test('keeps simple values and drops functions and undefined', () => {
    expect(pruneValue({ a: 1, b: 'x', c: true, d: null, e: undefined, f: () => 1, g: Symbol('s') })).toEqual({ a: 1, b: 'x', c: true, d: null });
  });

  test('numbers that are not finite become null', () => {
    expect(pruneValue({ a: NaN, b: Infinity })).toEqual({ a: null, b: null });
  });

  test('lists are cut to ten items, objects to thirty keys, texts to 300 characters', () => {
    expect(pruneValue(Array.from({ length: 50 }, (_, i) => i))).toHaveLength(PRUNE.maxItems);
    const wide = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`k${i}`, i]));
    expect(Object.keys(pruneValue(wide))).toHaveLength(PRUNE.maxKeys);
    expect(pruneValue('y'.repeat(1000)).length).toBeLessThanOrEqual(PRUNE.maxText + 3);
  });

  test('very deep structures are cut, also a structure that points to itself', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(JSON.stringify(pruneValue(deep))).not.toContain('"g"');
    const loop = { name: 'loop' };
    loop.self = loop;
    expect(() => JSON.stringify(pruneValue(loop))).not.toThrow();
  });

  test('control characters in keys and texts are removed', () => {
    expect(pruneValue({ 'a\u0007': 'b\u0007c' })).toEqual({ a: 'bc' });
  });
});

describe('pruneAudit', () => {
  test('keeps the score, the number, the unit and the shown value', () => {
    const kept = pruneAudit('largest-contentful-paint', lhr().audits['largest-contentful-paint']);
    expect(kept).toEqual({ id: 'largest-contentful-paint', title: 'Largest Contentful Paint', scoreDisplayMode: 'numeric', score: 0.9, numericValue: 1800.5, numericUnit: 'millisecond', displayValue: '1.8 s' });
  });

  test('keeps the error message of an audit that failed, cut to a safe size', () => {
    const kept = pruneAudit('x', { title: 'X', score: null, scoreDisplayMode: 'error', errorMessage: 'e'.repeat(1000) });
    expect(kept.score).toBeNull();
    expect(kept.errorMessage.length).toBeLessThanOrEqual(203);
  });

  test('keeps the details, cleaned', () => {
    const kept = pruneAudit('x', { title: 'X', score: 0, scoreDisplayMode: 'metricSavings', details: { type: 'table', items: [{ url: 'https://a/b', node: { snippet: '<img src="a">\u0007' } }] } });
    expect(kept.details.items[0].node.snippet).toBe('<img src="a">');
  });

  test('does not keep a number that is not finite', () => {
    expect(pruneAudit('x', { title: 'X', score: 1, scoreDisplayMode: 'numeric', numericValue: NaN })).not.toHaveProperty('numericValue');
  });
});

describe('summarizeLighthouse', () => {
  test('keeps only the audits that were asked for and lists the missing ones', () => {
    const summary = summarizeLighthouse(lhr(), { audits: ['largest-contentful-paint', 'cumulative-layout-shift', 'long-tasks'], requestedUrl: 'https://example.com/' });
    expect(Object.keys(summary.audits)).toEqual(['largest-contentful-paint', 'cumulative-layout-shift']);
    expect(summary.missing).toEqual(['long-tasks']);
    expect(summary).toMatchObject({ source: 'lighthouse', lighthouseVersion: '13.5.0', formFactor: 'mobile', throttling: 'simulate', finalUrl: 'https://example.com/' });
  });

  test('keeps at most five warnings, cut to a safe size', () => {
    const summary = summarizeLighthouse(lhr({ runWarnings: Array.from({ length: 20 }, () => 'w'.repeat(1000)) }), { audits: [] });
    expect(summary.warnings).toHaveLength(PRUNE.maxWarnings);
    expect(summary.warnings[0].length).toBeLessThanOrEqual(203);
  });

  test('the result can be saved as JSON and is small', () => {
    const big = lhr();
    big.audits['network-requests'] = { title: 'n', details: { items: Array.from({ length: 5000 }, () => ({ url: 'u'.repeat(500) })) } };
    const summary = summarizeLighthouse(big, { audits: ['network-requests', 'largest-contentful-paint'] });
    const text = JSON.stringify(summary);
    expect(JSON.parse(text)).toEqual(summary);
    expect(text.length).toBeLessThan(20 * 1024);
  });

  test('a runtime error of Lighthouse becomes a safe message', () => {
    expect(() => summarizeLighthouse(lhr({ runtimeError: { code: 'NO_FCP', message: 'secret internal detail' } }))).toThrow(MESSAGES.noContent);
    expect(() => summarizeLighthouse(lhr({ runtimeError: { code: 'SOMETHING_NEW', message: 'secret' } }))).toThrow(MESSAGES.generic);
  });

  test('"NO_ERROR" is not an error', () => {
    expect(() => summarizeLighthouse(lhr({ runtimeError: { code: 'NO_ERROR' } }), { audits: [] })).not.toThrow();
  });

  test('a result without audits is refused with a safe message', () => {
    expect(() => summarizeLighthouse(undefined)).toThrow(MESSAGES.generic);
    expect(() => summarizeLighthouse({})).toThrow(UserError);
  });
});

describe('messageForCode', () => {
  test('known codes give their own message, every other code gives the general one', () => {
    expect(messageForCode('PAGE_HUNG')).toBe(MESSAGES.hung);
    expect(messageForCode('DNS_FAILURE')).toBe(MESSAGES.load);
    expect(messageForCode('INSECURE_DOCUMENT_REQUEST')).toBe(MESSAGES.insecure);
    expect(messageForCode('PROTOCOL_TIMEOUT')).toBe(MESSAGES.timeout);
    expect(messageForCode(undefined)).toBe(MESSAGES.generic);
    expect(messageForCode('whatever')).toBe(MESSAGES.generic);
  });
});

describe('buildFlags', () => {
  test('mobile: simulated slow network, only the wanted audits, English texts, no logs', () => {
    const flags = buildFlags({ formFactor: 'mobile', audits: ['a'], limits: LIMITS });
    expect(flags).toMatchObject({ formFactor: 'mobile', throttlingMethod: 'simulate', onlyAudits: ['a'], locale: 'en-US', logLevel: 'silent', maxWaitForFcp: LIMITS.maxWaitForFcpMs, maxWaitForLoad: LIMITS.maxWaitForLoadMs });
    expect(flags.screenEmulation.mobile).toBe(true);
    expect(flags.throttling).toBeUndefined();
  });

  test('desktop: a large screen and a fast connection', () => {
    const flags = buildFlags({ formFactor: 'desktop', audits: [], limits: LIMITS });
    expect(flags.formFactor).toBe('desktop');
    expect(flags.screenEmulation).toMatchObject({ mobile: false, width: 1350 });
    expect(flags.throttling.cpuSlowdownMultiplier).toBe(1);
  });
});

describe('runLighthouse', () => {
  const page = { fake: 'page' };

  test('calls Lighthouse with the address, the settings and the page, and returns the small result', async () => {
    const calls = [];
    const fake = async (...args) => {
      calls.push(args);
      return { lhr: lhr() };
    };
    const summary = await runLighthouse(page, new URL('https://example.com/'), { lighthouse: fake, audits: ['largest-contentful-paint'] });
    expect(calls).toHaveLength(1);
    expect(calls[0][0]).toBe('https://example.com/');
    expect(calls[0][1]).toMatchObject({ onlyAudits: ['largest-contentful-paint'], formFactor: 'mobile' });
    expect(calls[0][3]).toBe(page);
    expect(summary.audits['largest-contentful-paint'].numericValue).toBe(1800.5);
    expect(summary.requestedUrl).toBe('https://example.com/');
  });

  test('uses the default audits when none are given', async () => {
    let flags;
    await runLighthouse(page, 'https://example.com/', { lighthouse: async (u, f) => ((flags = f), { lhr: lhr() }) });
    expect(flags.onlyAudits).toEqual(DEFAULT_AUDIT_IDS);
  });

  test('stops with a safe message when Lighthouse takes too long', async () => {
    const never = () => new Promise(() => {});
    await expect(runLighthouse(page, 'https://example.com/', { lighthouse: never, limits: { timeoutMs: 30 } })).rejects.toThrow(MESSAGES.timeout);
  });

  test('turns an error with a code into the safe message of that code', async () => {
    const failing = async () => {
      throw Object.assign(new Error('secret internal detail at /home/user/x'), { code: 'NO_FCP' });
    };
    await expect(runLighthouse(page, 'https://example.com/', { lighthouse: failing })).rejects.toThrow(MESSAGES.noContent);
  });

  test('never shows the text of an error that is not ours', async () => {
    const failing = async () => {
      throw new Error('secret internal detail at /home/user/x');
    };
    const error = await runLighthouse(page, 'https://example.com/', { lighthouse: failing }).catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe(MESSAGES.generic);
    expect(error.message).not.toContain('secret');
  });

  test('gives the original error to the hook of the manual check, and still shows only the safe message', async () => {
    const original = Object.assign(new Error('secret internal detail'), { code: 'NO_FCP' });
    let seen;
    const error = await runLighthouse(page, 'https://example.com/', { lighthouse: async () => { throw original; }, onRawError: (err) => (seen = err) }).catch((err) => err);
    expect(seen).toBe(original);
    expect(error.message).toBe(MESSAGES.noContent);
  });

  test('a hook that fails does not change the result', async () => {
    const error = await runLighthouse(page, 'https://example.com/', { lighthouse: async () => { throw new Error('x'); }, onRawError: () => { throw new Error('hook broke'); } }).catch((err) => err);
    expect(error.message).toBe(MESSAGES.generic);
  });

  test('a result without a report gives the general message', async () => {
    await expect(runLighthouse(page, 'https://example.com/', { lighthouse: async () => undefined })).rejects.toThrow(MESSAGES.generic);
  });

  test('a runtime error inside the result gives its message', async () => {
    const fake = async () => ({ lhr: lhr({ runtimeError: { code: 'PAGE_HUNG', message: 'x' } }) });
    await expect(runLighthouse(page, 'https://example.com/', { lighthouse: fake })).rejects.toThrow(MESSAGES.hung);
  });

  test('an unknown form factor is a mistake of the program, not a message for the user', async () => {
    await expect(runLighthouse(page, 'https://example.com/', { lighthouse: async () => ({ lhr: lhr() }), formFactor: 'tablet' })).rejects.toThrow('Unknown form factor');
  });

  test('an error that comes after the time limit does not crash the program', async () => {
    const late = () => new Promise((resolve, reject) => setTimeout(() => reject(new Error('late')), 80));
    await expect(runLighthouse(page, 'https://example.com/', { lighthouse: late, limits: { timeoutMs: 20 } })).rejects.toThrow(MESSAGES.timeout);
    await new Promise((resolve) => setTimeout(resolve, 150));
  });
});

describe('formatSummaryText', () => {
  test('prints one line for each audit, and says which audits were not returned', () => {
    const summary = summarizeLighthouse(lhr(), { audits: ['largest-contentful-paint', 'cumulative-layout-shift', 'long-tasks'], requestedUrl: 'https://example.com/' });
    const text = formatSummaryText(summary);
    expect(text).toContain('Lighthouse 13.5.0, mobile, throttling: simulate');
    expect(text).toMatch(/largest-contentful-paint\s+0\.9\s+1800\.5 millisecond\s+1\.8 s/);
    expect(text).toMatch(/cumulative-layout-shift\s+1\s+0\.004 unitless\s+0\.004/);
    expect(text).toContain('Not returned by Lighthouse: long-tasks');
  });

  test('shows the final address only when it is different, and the errors of audits', () => {
    const summary = summarizeLighthouse(
      lhr({ finalDisplayedUrl: 'https://www.example.com/', audits: { 'long-tasks': { title: 'L', score: null, scoreDisplayMode: 'error', errorMessage: 'broken' } } }),
      { audits: ['long-tasks'], requestedUrl: 'https://example.com/' }
    );
    const text = formatSummaryText(summary);
    expect(text).toContain('Final address: https://www.example.com/');
    expect(text).toContain('ERROR: broken');
  });
});

describe('the command line of the manual check', () => {
  test('takes the address, --desktop and --json in any order', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', formFactor: 'mobile', jsonFile: null, timeoutSeconds: null });
    expect(parseArgs(['--desktop', 'https://example.com', '--json', 'out.json'])).toEqual({ input: 'https://example.com', formFactor: 'desktop', jsonFile: 'out.json', timeoutSeconds: null });
    expect(parseArgs(['https://example.com', '--desktop', '--mobile']).formFactor).toBe('mobile');
  });

  test('--timeout takes a whole number of seconds from 10 to 300', () => {
    expect(parseArgs(['https://example.com', '--timeout', '150']).timeoutSeconds).toBe(150);
    for (const bad of [['--timeout'], ['--timeout', 'abc'], ['--timeout', '5'], ['--timeout', '301'], ['--timeout', '12.5']]) {
      expect(parseArgs(['https://example.com', ...bad]).error).toBe('The option --timeout needs a number of seconds (10 to 300).');
    }
  });

  test('refuses a missing address, a missing file name, unknown options and two addresses', () => {
    expect(parseArgs([]).error).toBe('The address is missing.');
    expect(parseArgs(['https://example.com', '--json']).error).toBe('The option --json needs a file name.');
    expect(parseArgs(['--fast', 'https://example.com']).error).toBe('Unknown option: --fast');
    expect(parseArgs(['https://a.com', 'https://b.com']).error).toBe('Only one address can be checked at a time.');
  });
});


describe('runLighthouse and the error of the trace engine', () => {
  const bug = () => {
    const err = new TypeError("Cannot read properties of undefined (reading 'url')");
    err.stack = "TypeError: Cannot read properties of undefined (reading 'url')\n    at Module.createGraph (file:///x/node_modules/@paulirish/trace_engine/models/trace/LanternComputationData.js:355:39)";
    return err;
  };
  const lhrOf = () => ({ lighthouseVersion: '13.5.0', requestedUrl: 'https://example.com/', finalDisplayedUrl: 'https://example.com/', fetchTime: 'now', configSettings: { formFactor: 'mobile', throttlingMethod: 'simulate' }, runWarnings: [], audits: {}, timing: { total: 1, entries: [] } });

  test('a run during which Lighthouse prints the error is marked, and the message does not reach the screen', async () => {
    const seen = [];
    const original = console.error;
    console.error = (...args) => seen.push(args);
    try {
      const summary = await runLighthouse({}, 'https://example.com/', { lighthouse: async () => { console.error(bug()); console.error('other'); return { lhr: lhrOf() }; } });
      expect(summary.insightsLost).toBe(true);
      expect(seen).toEqual([['other']]);
    } finally {
      console.error = original;
    }
  });

  test('a run without the error is not marked, and console.error is back afterwards', async () => {
    const original = console.error;
    const summary = await runLighthouse({}, 'https://example.com/', { lighthouse: async () => ({ lhr: lhrOf() }) });
    expect(summary.insightsLost).toBe(false);
    expect(console.error).toBe(original);
  });

  test('console.error is put back also when the run fails', async () => {
    const original = console.error;
    await expect(runLighthouse({}, 'https://example.com/', { lighthouse: async () => { throw new Error('x'); } })).rejects.toThrow();
    expect(console.error).toBe(original);
  });
});
