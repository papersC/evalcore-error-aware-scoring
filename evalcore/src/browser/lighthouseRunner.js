// runs one Google Lighthouse test on the page that withSafePage() gives us.
//
// Lighthouse measures the speed of a page (LCP, CLS, page size, images...). We use it inside
// the same safe browser as the other modules, so everything it loads still goes through our
// filtering proxy (internal addresses stay blocked).
//
//   await withSafePage(url, async ({ page }) => runLighthouse(page, url));
//
// What this file does:
//   - starts Lighthouse with the page (it opens the address again, from an empty cache),
//   - gives it a time limit and turns its errors into safe messages,
//   - keeps only the audits we need, cut to a safe size. The complete Lighthouse result is
//     about 100 to 200 KB and holds text from the website, so it is never saved as it is.
//
// This file only RUNS and CLEANS the result. The performance modules turn the
// audits into the measured values of A11 to A15.
const { UserError } = require('../services/errors');

const LIMITS = {
  // The most time for one Lighthouse test. Al Jazeera needed 86 to 123 s on a normal laptop: the page never gets quiet, so
  // Lighthouse waits 45 s, and then it needs about 35 s to process the recording. 120 s is the most that the time budget
  // allows (see tests/lighthouseBudget.test.js).
  timeoutMs: 120 * 1000,
  maxWaitForFcpMs: 20 * 1000, // the most time to wait until the page shows its first content
  maxWaitForLoadMs: 45 * 1000, // the most time to wait until the page has loaded
};

// The time that a scan needs besides the Lighthouse test: start Chrome, load the page once (30 s), let it settle (5 s),
// read the result and close Chrome (15 s).
const SCAN_OVERHEAD_MS = 50 * 1000;

// The time that the whole performance scan may take in withSafePage() (see tests/lighthouseBudget.test.js).
const TOTAL_TIMEOUT_MS = LIMITS.timeoutMs + SCAN_OVERHEAD_MS;

// "mobile" is the setting of PageSpeed Insights (a phone on a slow 4G network, simulated).
// "desktop" is the Lighthouse setting for a computer on a fast connection.
const FORM_FACTORS = {
  mobile: {
    formFactor: 'mobile',
    screenEmulation: { mobile: true, width: 412, height: 823, deviceScaleFactor: 1.75, disabled: false },
  },
  desktop: {
    formFactor: 'desktop',
    screenEmulation: { mobile: false, width: 1350, height: 940, deviceScaleFactor: 1, disabled: false },
    throttling: { rttMs: 40, throughputKbps: 10 * 1024, cpuSlowdownMultiplier: 1, requestLatencyMs: 0, downloadThroughputKbps: 0, uploadThroughputKbps: 0 },
  },
};

// The audits that the criteria A11 to A15 need (the names are those of Lighthouse 13).
const DEFAULT_AUDIT_IDS = [
  // A11, A12, A13: the metrics
  'largest-contentful-paint',
  'cumulative-layout-shift',
  'total-blocking-time',
  'first-contentful-paint',
  'speed-index',
  'interactive',
  'lcp-breakdown-insight',
  'layout-shifts',
  'cls-culprits-insight',
  'long-tasks',
  // A14: mobile
  'viewport-insight',
  // A15: page size and images
  'total-byte-weight',
  'resource-summary',
  'image-delivery-insight',
  'image-size-responsive',
  'unsized-images',
  'server-response-time',
];

// How much of an audit is kept. The texts come from the website, so they are cut.
const PRUNE = { maxDepth: 5, maxItems: 10, maxKeys: 30, maxText: 300, maxWarnings: 5 };

// What the user sees when Lighthouse reports a problem. Only these texts are shown.
const MESSAGES = {
  timeout: 'The performance test took too long and was stopped.',
  generic: 'The performance test could not run on this page.',
  noContent: 'The page did not show any content, so its speed could not be measured.',
  hung: 'The page stopped responding during the performance test.',
  load: 'We could not load this page for the performance test.',
  insecure: 'The page could not be loaded safely for the performance test (for example the security certificate is not valid).',
};
const MESSAGE_BY_CODE = {
  NO_FCP: MESSAGES.noContent,
  NO_LCP: MESSAGES.noContent,
  NO_NAVSTART: MESSAGES.noContent,
  PAGE_HUNG: MESSAGES.hung,
  FAILED_DOCUMENT_REQUEST: MESSAGES.load,
  ERRORED_DOCUMENT_REQUEST: MESSAGES.load,
  NO_DOCUMENT_REQUEST: MESSAGES.load,
  DNS_FAILURE: MESSAGES.load,
  INSECURE_DOCUMENT_REQUEST: MESSAGES.insecure,
  PROTOCOL_TIMEOUT: MESSAGES.timeout,
  TIMEOUT: MESSAGES.timeout,
};

// Removes control characters and cuts a text to a maximum length.
function cleanText(value, max = PRUNE.maxText) {
  // eslint-disable-next-line no-control-regex
  const clean = String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

// Keeps numbers, booleans, texts, lists and plain objects, and cuts all of them to a safe size.
// Anything else (functions, undefined, symbols) is dropped.
function pruneValue(value, depth = 0, limits = PRUNE) {
  if (value === null) return null;
  if (typeof value === 'string') return cleanText(value, limits.maxText);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (depth >= limits.maxDepth) return undefined;
  if (Array.isArray(value)) {
    return value
      .slice(0, limits.maxItems)
      .map((item) => pruneValue(item, depth + 1, limits))
      .filter((item) => item !== undefined);
  }
  if (typeof value === 'object') {
    const result = {};
    for (const key of Object.keys(value).slice(0, limits.maxKeys)) {
      const pruned = pruneValue(value[key], depth + 1, limits);
      if (pruned !== undefined) result[cleanText(key, 60)] = pruned;
    }
    return result;
  }
  return undefined;
}

// The part of one Lighthouse audit that we keep.
function pruneAudit(id, audit, limits = PRUNE) {
  const kept = { id, title: cleanText(audit.title || id, 120), scoreDisplayMode: cleanText(audit.scoreDisplayMode || '', 30) };
  kept.score = typeof audit.score === 'number' ? audit.score : null;
  if (typeof audit.numericValue === 'number' && Number.isFinite(audit.numericValue)) kept.numericValue = audit.numericValue;
  if (audit.numericUnit) kept.numericUnit = cleanText(audit.numericUnit, 30);
  if (audit.displayValue) kept.displayValue = cleanText(audit.displayValue, 120);
  if (audit.errorMessage) kept.errorMessage = cleanText(audit.errorMessage, 200);
  if (audit.details && typeof audit.details === 'object') {
    const details = pruneValue(audit.details, 0, limits);
    if (details !== undefined) kept.details = details;
  }
  return kept;
}

// The safe message for a Lighthouse error code (also for a "runtimeError" in the result).
function messageForCode(code) {
  return MESSAGE_BY_CODE[code] || MESSAGES.generic;
}

// Where did the time of Lighthouse go? Lighthouse keeps a table of timings. We keep the totals of the main steps and
// the six slowest steps, so that a slow page can be understood (waiting for the page, collecting data, or the audits).
function summarizeTiming(timing) {
  if (!timing || !Array.isArray(timing.entries)) return null;
  const entries = timing.entries.filter((entry) => entry && typeof entry.name === 'string' && Number.isFinite(entry.duration));
  const round = (value) => (Number.isFinite(value) ? Math.round(value) : null);
  const sum = (name) => entries.filter((entry) => entry.name === name).reduce((total, entry) => total + entry.duration, 0);
  const wrappers = ['lh:runner:gather', 'lh:runner:audit', 'lh:runner:auditing', 'lh:runner:run'];
  return {
    totalMs: round(timing.total),
    gatherMs: round(sum('lh:runner:gather')),
    navigateMs: round(sum('lh:driver:navigate')),
    auditMs: round(sum('lh:runner:audit')),
    slowest: entries
      .filter((entry) => !wrappers.includes(entry.name))
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 6)
      .map((entry) => ({ name: cleanText(entry.name, 80), ms: Math.round(entry.duration) })),
  };
}

// Turns the full result of Lighthouse (the "lhr") into the small result that we keep.
function summarizeLighthouse(lhr, { audits = DEFAULT_AUDIT_IDS, requestedUrl = '', formFactor = 'mobile', limits = PRUNE } = {}) {
  if (!lhr || typeof lhr !== 'object' || !lhr.audits) throw new UserError(MESSAGES.generic);
  if (lhr.runtimeError && lhr.runtimeError.code && lhr.runtimeError.code !== 'NO_ERROR') {
    throw new UserError(messageForCode(lhr.runtimeError.code));
  }
  const kept = {};
  const missing = [];
  for (const id of audits) {
    const audit = lhr.audits[id];
    if (audit) kept[id] = pruneAudit(id, audit, limits);
    else missing.push(id);
  }
  const settings = lhr.configSettings || {};
  return {
    source: 'lighthouse',
    lighthouseVersion: cleanText(lhr.lighthouseVersion || '', 30),
    formFactor: cleanText(settings.formFactor || formFactor, 20),
    throttling: cleanText(settings.throttlingMethod || '', 20),
    requestedUrl: cleanText(requestedUrl || lhr.requestedUrl || '', 500),
    finalUrl: cleanText(lhr.finalDisplayedUrl || lhr.finalUrl || '', 500),
    fetchTime: cleanText(lhr.fetchTime || '', 40),
    warnings: (Array.isArray(lhr.runWarnings) ? lhr.runWarnings : []).slice(0, limits.maxWarnings).map((warning) => cleanText(warning, 200)),
    timing: summarizeTiming(lhr.timing),
    audits: kept,
    missing,
  };
}

// Lighthouse sometimes raises an error from an event handler that nobody waits for. Lighthouse attaches to every
// frame, worker and advertisement of the page (the code is called "_onSessionAttached"). When such an extra frame
// closes at that moment, or does not answer in time, the attaching fails with "Session with given id not found" or
// "PROTOCOL_TIMEOUT". Node ends the WHOLE program on such an error (it happened on aljazeera.net), which would also
// stop the web server. These errors belong to an extra frame, not to the page that we measure (the measured page
// has its own error path, and its errors are still reported). So only these errors are ignored while a Lighthouse
// test runs. Every other error is raised again, so real mistakes are not hidden.
const GUARD_EXTRA_MS = 3000; // errors of a frame can arrive a little after the test has finished
let guardUsers = 0;

function isIgnorableRejection(reason) {
  if (!reason) return false;
  const message = typeof reason.message === 'string' ? reason.message : '';
  const stack = typeof reason.stack === 'string' ? reason.stack : '';
  if (message.includes('Protocol error') && message.includes('Session with given id not found')) return true;
  return stack.includes('TargetManager._onSessionAttached');
}

function onUnhandledRejection(reason) {
  if (isIgnorableRejection(reason)) return;
  // The same result as without our listener: the program ends with this error.
  setImmediate(() => {
    throw reason;
  });
}

// Starts the guard and returns a function that stops it (a short time later, see GUARD_EXTRA_MS).
// Two scans at the same time share one listener.
function startRejectionGuard() {
  if (guardUsers === 0) process.on('unhandledRejection', onUnhandledRejection);
  guardUsers += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const timer = setTimeout(() => {
      guardUsers -= 1;
      if (guardUsers === 0) process.removeListener('unhandledRejection', onUnhandledRejection);
    }, GUARD_EXTRA_MS);
    timer.unref();
  };
}

// Lighthouse 13 sometimes cannot build its "insights" (image savings, LCP breakdown, and others) from the recording of a page
// load. It prints a TypeError ("Cannot read properties of undefined (reading 'url')", from its trace engine) and goes on, so the
// main numbers (LCP, CLS, page size) stay right and only those audits are empty. We catch that message, so that the run can be
// marked ("insightsLost") and the screen stays quiet. Every other message is passed on untouched.
// Two scans at the same time share one watcher, so a message may be counted for both runs. That only marks a good run as lost,
// and a lost run is used last (see lighthouseRepeat.js), so it is the safe way to be wrong.
const INSIGHT_BUG = /trace_engine|LanternComputationData/;
let insightWatchers = 0;
let insightMessages = 0;
let insightOriginal = null;
let insightHook = null;

function isInsightBug(args) {
  return args.some((arg) => (arg instanceof Error ? INSIGHT_BUG.test(String(arg.stack)) && /reading 'url'/.test(String(arg.message)) : false));
}

// Starts watching and returns a function that stops it and tells how many such messages came in the meantime.
function startInsightWatch() {
  if (insightWatchers === 0) {
    insightOriginal = console.error;
    insightHook = (...args) => {
      if (isInsightBug(args)) {
        insightMessages += 1;
        return;
      }
      insightOriginal.apply(console, args);
    };
    console.error = insightHook;
  }
  insightWatchers += 1;
  const mark = insightMessages;
  let stopped = false;
  return () => {
    if (stopped) return 0;
    stopped = true;
    insightWatchers -= 1;
    if (insightWatchers === 0) {
      // another part of the program may have replaced console.error after us: then it is left alone
      if (console.error === insightHook) console.error = insightOriginal;
      insightOriginal = null;
      insightHook = null;
    }
    return insightMessages - mark;
  };
}

// Lighthouse is an ES module, so it is loaded with import() (it works from this CommonJS file).
// It is loaded only when needed, so the tests that do not need it never load it.
async function loadLighthouse() {
  const module = await import('lighthouse');
  return module.default || module.lighthouse;
}

// The settings for Lighthouse. Only the audits that we need are run, which is faster.
function buildFlags({ formFactor, audits, limits }) {
  const setting = FORM_FACTORS[formFactor];
  return {
    logLevel: 'silent',
    output: 'json',
    locale: 'en-US',
    onlyAudits: audits,
    throttlingMethod: 'simulate',
    maxWaitForFcp: limits.maxWaitForFcpMs,
    maxWaitForLoad: limits.maxWaitForLoadMs,
    ...setting,
  };
}

// Runs the test on the page and returns the small result (see summarizeLighthouse).
// options.formFactor   "mobile" (default) or "desktop"
// options.audits       the audit names to keep
// options.limits       the time limits (for the tests)
// options.lighthouse   a replacement for Lighthouse (only for the tests)
// options.onRawError   called with the original error of Lighthouse, only for the manual check (never shown to users)
async function runLighthouse(page, url, options = {}) {
  const formFactor = options.formFactor || 'mobile';
  if (!FORM_FACTORS[formFactor]) throw new Error(`Unknown form factor: ${formFactor}`);
  const audits = options.audits || DEFAULT_AUDIT_IDS;
  const limits = { ...LIMITS, ...(options.limits || {}) };
  const address = typeof url === 'string' ? url : url.href;

  const stopGuard = startRejectionGuard();
  const stopInsightWatch = startInsightWatch();
  let insightMessagesSeen = 0;
  let timer;
  const timeout = new Promise((resolve, reject) => {
    timer = setTimeout(() => reject(new UserError(MESSAGES.timeout)), limits.timeoutMs);
  });
  const running = (async () => {
    const lighthouse = options.lighthouse || (await loadLighthouse());
    return lighthouse(address, buildFlags({ formFactor, audits, limits }), undefined, page);
  })();
  running.catch(() => {}); // an error after the time limit must not crash the program

  let result;
  try {
    result = await Promise.race([running, timeout]);
  } catch (err) {
    if (err instanceof UserError) throw err;
    if (typeof options.onRawError === 'function') {
      try {
        options.onRawError(err);
      } catch (hookError) {
        // the hook must never change the result
      }
    }
    throw new UserError(messageForCode(err && err.code));
  } finally {
    clearTimeout(timer);
    insightMessagesSeen = stopInsightWatch();
    stopGuard();
  }
  const summary = summarizeLighthouse(result && result.lhr, { audits, requestedUrl: address, formFactor });
  summary.insightsLost = insightMessagesSeen > 0;
  return summary;
}

// A few plain lines for the manual check (src/browser/checkLighthouse.js).
function formatSummaryText(summary) {
  const out = [];
  out.push(`Lighthouse ${summary.lighthouseVersion}, ${summary.formFactor}, throttling: ${summary.throttling}`);
  out.push(`Address: ${summary.requestedUrl}`);
  if (summary.finalUrl && summary.finalUrl !== summary.requestedUrl) out.push(`Final address: ${summary.finalUrl}`);
  for (const warning of summary.warnings) out.push(`Warning: ${warning}`);
  out.push('');
  out.push(`${'Audit'.padEnd(28)}${'Score'.padEnd(8)}${'Number'.padEnd(24)}Shown by Lighthouse`);
  out.push('-'.repeat(90));
  for (const audit of Object.values(summary.audits)) {
    const score = audit.score === null ? '-' : String(audit.score);
    const number = audit.numericValue === undefined ? '-' : `${Math.round(audit.numericValue * 1000) / 1000}${audit.numericUnit ? ` ${audit.numericUnit}` : ''}`;
    const shown = audit.errorMessage ? `ERROR: ${audit.errorMessage}` : audit.displayValue || audit.scoreDisplayMode;
    out.push(`${audit.id.padEnd(28)}${score.padEnd(8)}${number.padEnd(24)}${shown}`);
  }
  if (summary.missing.length > 0) out.push(`\nNot returned by Lighthouse: ${summary.missing.join(', ')}`);
  if (summary.timing) {
    const seconds = (ms) => (ms === null ? '-' : `${(ms / 1000).toFixed(1)} s`);
    out.push(`\nInside Lighthouse: total ${seconds(summary.timing.totalMs)}, collecting data ${seconds(summary.timing.gatherMs)} (loading the page ${seconds(summary.timing.navigateMs)}), audits ${seconds(summary.timing.auditMs)}`);
    out.push(`Slowest steps: ${summary.timing.slowest.map((step) => `${step.name} ${seconds(step.ms)}`).join(', ')}`);
  }
  return out.join('\n');
}

module.exports = {
  runLighthouse,
  startInsightWatch,
  isInsightBug,
  summarizeLighthouse,
  summarizeTiming,
  pruneAudit,
  pruneValue,
  cleanText,
  messageForCode,
  isIgnorableRejection,
  buildFlags,
  formatSummaryText,
  LIMITS,
  SCAN_OVERHEAD_MS,
  TOTAL_TIMEOUT_MS,
  DEFAULT_AUDIT_IDS,
  FORM_FACTORS,
  PRUNE,
  MESSAGES,
};
