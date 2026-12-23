// The Security module. It measures criterion A16 (HTTPS enforcement and SSL certificate validity) from the TLS
// handshake of the website and from what it does with a plain HTTP request (see tlsProbe.js, httpProbe.js, securityMeasures.js).
// It needs no browser. It also measures A17 (security headers) and A19 (cookies), both from the headers of the page itself (see
// headerProbe.js, headerMeasures.js, cookieMeasures.js). It also measures A18 (XSS and SQL injection) from a ZAP scan (see
// zapScanner.js, zapMeasures.js). It also measures A20 (privacy policy) from the policy text and the AI (see
// privacyChecker.js, privacyMeasures.js, policyReader.js).
//
// If a part cannot be tested (no answer at all, the address is not allowed, the test took too long), its criterion says "could not
// be measured" and why. The two parts (HTTPS test, header test) are independent: one failing does not hide the other. The scan
// continues, and the other modules are not affected.
const { assertValidModule } = require('./moduleContract');
const { analyze, TITLES, CHECKS } = require('./securityMeasures');
const { analyzeHeaders } = require('./headerMeasures');
const { analyzeCookies } = require('./cookieMeasures');
const { analyzeZap } = require('./zapMeasures');
const { analyzePrivacy } = require('./privacyMeasures');

// The probes are loaded when they are needed, so tests that only list the modules do not load them.
const defaultTls = (...args) => require('../services/tlsProbe').probeTls(...args);
const defaultHttp = (...args) => require('../services/httpProbe').probeHttp(...args);
const defaultHeaders = (...args) => require('../services/headerProbe').probeHeaders(...args);
const defaultZap = (...args) => require('../services/zapScanner').sharedScanner().scan(...args);
const defaultPrivacy = (...args) => require('../services/privacyChecker').checkPrivacy(...args);

const SECURITY = {
  totalTimeoutMs: 30 * 1000, // the most time for the whole test (the probes have their own, shorter limits)
  zapTimeoutMs: 10 * 60 * 1000, // the most time for the ZAP scan (the scanner has its own, shorter limits for each part)
  privacyTimeoutMs: 4 * 60 * 1000, // the most time for the privacy policy check (A20)
};

const MESSAGES = {
  blocked: 'This address is not allowed.',
  unreachable: 'The website did not answer on the HTTPS port or on the HTTP port, so its HTTPS could not be tested.',
  timeout: 'The HTTPS test took too long and was stopped.',
  error: 'The HTTPS test could not be completed.',
  headersUnreachable: 'The website did not answer, so its headers and cookies could not be read.',
  headersTimeout: 'Reading the headers and cookies took too long and was stopped.',
  headersRedirected: 'The page redirected again while its headers were being read, so its headers and cookies were not tested.',
  zapTimeout: 'The security scan took too long and was stopped.',
  zapError: 'The security scan could not be completed.',
  privacyTimeout: 'The privacy policy check took too long and was stopped.',
  privacyError: 'The privacy policy check could not be completed.',
  headersError: (status) => `The website answered with an error (status ${status}). We can only scan pages that load.`,
};

const GATE_NOTES = {
  'no-https': 'The website has no working HTTPS.',
  'invalid-certificate': 'The certificate of the website is not valid and trusted.',
};

// What a probe of an old protocol version means: "accepted" (bad), "refused" (good) or "untested".
function legacyVerdict(result) {
  if (result && result.connected) return 'accepted';
  if (result && result.failure === 'rejected') return 'refused';
  return 'untested';
}

function unmeasured(reason) {
  return { criterionCode: 'A16', note: reason, details: { source: 'tls', measured: false, reason } };
}

// A17 and A19 could not be measured: both say why.
function headersUnmeasured(reason) {
  return [
    { criterionCode: 'A17', note: reason, details: { source: 'headers', measured: false, reason } },
    { criterionCode: 'A19', note: reason, details: { source: 'cookies', measured: false, reason } },
  ];
}

// The results of A17 and A19 from what the header probe saw.
function buildHeaderResults({ finalUrl, probe }) {
  if (!probe || probe.kind === 'blocked') return headersUnmeasured(MESSAGES.blocked);
  if (probe.kind === 'timeout') return headersUnmeasured(MESSAGES.headersTimeout);
  if (probe.kind === 'redirected') return headersUnmeasured(MESSAGES.headersRedirected);
  if (probe.kind !== 'ok') return headersUnmeasured(MESSAGES.headersUnreachable);
  if (probe.status >= 400) return headersUnmeasured(MESSAGES.headersError(probe.status));
  const headers = analyzeHeaders({ finalUrl, probe });
  const cookies = analyzeCookies({ finalUrl, probe });
  const a17 = { criterionCode: 'A17', measuredValue: headers.measuredValue, details: { source: 'headers', measured: true, measurement: headers.measurement, headers: headers.headers, status: headers.status } };
  const a19 = { criterionCode: 'A19', details: { source: 'cookies', measured: true, applicable: cookies.measurement.applicable, measurement: cookies.measurement } };
  if (cookies.measuredValue === null) a19.note = 'The page sets no cookies in its answer, so there is nothing to check.';
  else a19.measuredValue = cookies.measuredValue;
  return [a17, a19];
}

// The result of A18 from the answer of the ZAP scanner.
function buildZapResult(outcome) {
  if (!outcome || outcome.ok !== true) {
    const reason = (outcome && outcome.message) || MESSAGES.zapError;
    return { criterionCode: 'A18', note: reason, details: { source: 'zap', measured: false, reason } };
  }
  const analysis = analyzeZap(outcome);
  const result = {
    criterionCode: 'A18',
    details: { source: 'zap', measured: true, applicable: true, measurement: analysis.measurement, groups: analysis.groups, safety: outcome.safety },
  };
  if (analysis.measuredValue !== null) result.measuredValue = analysis.measuredValue;
  if (analysis.note) result.note = analysis.note;
  return result;
}

// The result of A20 from the outcome of the privacy policy check.
function buildPrivacyResult(outcome) {
  return analyzePrivacy(outcome);
}

// The result of A16 from what the probes saw.
function buildResult({ finalUrl, main, legacy, http, now }) {
  if ((main && main.failure === 'blocked') || (http && http.kind === 'blocked')) return unmeasured(MESSAGES.blocked);
  const analysis = analyze({ finalUrl, main, legacy, http, now });
  if (!analysis) return unmeasured(MESSAGES.unreachable);
  const result = {
    criterionCode: 'A16',
    measuredValue: analysis.measuredValue,
    details: {
      source: 'tls',
      measured: true,
      measurement: analysis.measurement,
      certificate: analysis.certificate,
      tls: analysis.tls,
      redirect: analysis.redirect,
    },
  };
  const gateNote = GATE_NOTES[analysis.measurement.gate];
  if (gateNote) result.note = gateNote;
  return result;
}

// tls and http can be replaced, so the tests run without a network. tlsOptions and httpOptions are passed to the probes (for the
// tests: a port, a lookup that points to a local computer, extra trusted certificates). The real program never sets them.
function createSecurityModule({ tls = defaultTls, http = defaultHttp, headers = defaultHeaders, now = Date.now, tlsOptions = {}, httpOptions = {}, headerOptions = {}, zap = defaultZap, zapOptions = {}, zapTimeoutMs = SECURITY.zapTimeoutMs, privacy = defaultPrivacy, privacyOptions = {}, privacyTimeoutMs = SECURITY.privacyTimeoutMs, totalTimeoutMs = SECURITY.totalTimeoutMs } = {}) {
  const mod = {
    name: 'Security',
    dimension: 'Security',
    criteria: ['A16', 'A17', 'A18', 'A19', 'A20'],
    async run(context) {
      const finalUrl = context.finalUrl;
      const host = finalUrl.hostname;
      // Another page of the website (not the submitted page): only the headers of that page are read (A17). HTTPS (A16), cookies
      // (A19), the injection scan (A18) and the privacy policy (A20) describe the whole website and are measured once, on the submitted page.
      if (context.pageRole === 'extra') {
        let pageTimer;
        const pageTimeout = new Promise((resolve) => { pageTimer = setTimeout(() => resolve('timeout'), totalTimeoutMs); });
        const pageHeaders = Promise.resolve(headers(finalUrl, headerOptions));
        pageHeaders.catch(() => {});
        try {
          const outcome = await Promise.race([pageHeaders, pageTimeout]);
          return [outcome === 'timeout' ? headersUnmeasured(MESSAGES.headersTimeout)[0] : buildHeaderResults({ finalUrl, probe: outcome })[0]];
        } finally {
          clearTimeout(pageTimer);
        }
      }
      let timer;
      const timeout = new Promise((resolve) => {
        timer = setTimeout(() => resolve('timeout'), totalTimeoutMs);
      });
      // The HTTPS test: the handshake and the plain HTTP request are tried at the same time. The old protocol versions are tried
      // only when the website has HTTPS at all.
      const httpsTest = (async () => {
        const [main, plain] = await Promise.all([Promise.resolve(tls(host, tlsOptions)), Promise.resolve(http(host, httpOptions))]);
        let legacy = null;
        if (main && main.connected) {
          const [tls10, tls11] = await Promise.all([Promise.resolve(tls(host, { ...tlsOptions, legacy: 'tls10' })), Promise.resolve(tls(host, { ...tlsOptions, legacy: 'tls11' }))]);
          legacy = { tls10: legacyVerdict(tls10), tls11: legacyVerdict(tls11) };
        }
        return { main, legacy, http: plain };
      })();
      // The header test: one request for the page itself.
      const headerTest = Promise.resolve(headers(finalUrl, headerOptions));
      // The ZAP scan (A18) has its own, longer time limit. It is only done when "zap" is given (false switches it off). The scan is
      // active only when the caller says so: context.activeScan is true only after the user agreed (built in a later step).
      let zapTimer;
      let zapTest = null;
      if (zap) {
        const zapLimit = new Promise((resolve) => { zapTimer = setTimeout(() => resolve('timeout'), zapTimeoutMs); });
        const scan = Promise.resolve(zap(finalUrl, { ...zapOptions, mode: context.activeScan === true ? 'active' : 'passive' })).catch(() => null);
        zapTest = Promise.race([scan, zapLimit]);
      }
      // The privacy policy check (A20) has its own time limit too. "privacy" set to false switches it off.
      let privacyTimer;
      let privacyTest = null;
      if (privacy) {
        const privacyLimit = new Promise((resolve) => { privacyTimer = setTimeout(() => resolve('timeout'), privacyTimeoutMs); });
        const check = Promise.resolve(privacy(finalUrl, privacyOptions)).catch(() => null);
        privacyTest = Promise.race([check, privacyLimit]);
      }
      httpsTest.catch(() => {}); // an error after the time limit must not crash the program
      headerTest.catch(() => {});
      // An unexpected error goes on to the orchestrator, which writes it to the log. The user only sees which part failed.
      try {
        const [httpsOutcome, headerOutcome] = await Promise.all([Promise.race([httpsTest, timeout]), Promise.race([headerTest, timeout])]);
        const a16 = httpsOutcome === 'timeout' ? unmeasured(MESSAGES.timeout) : buildResult({ finalUrl, ...httpsOutcome, now: now() });
        const rest = headerOutcome === 'timeout' ? headersUnmeasured(MESSAGES.headersTimeout) : buildHeaderResults({ finalUrl, probe: headerOutcome });
        const a18 = zapTest ? [buildZapResult((await zapTest) === 'timeout' ? { ok: false, message: MESSAGES.zapTimeout } : await zapTest)] : [];
        const a20 = privacyTest ? [buildPrivacyResult((await privacyTest) === 'timeout' ? { ok: false, message: MESSAGES.privacyTimeout } : (await privacyTest) || { ok: false, message: MESSAGES.privacyError })] : [];
        return [a16, rest[0], ...a18, rest[1], ...a20];
      } finally {
        clearTimeout(timer);
        clearTimeout(zapTimer);
        clearTimeout(privacyTimer);
      }
    },
  };
  assertValidModule(mod);
  return mod;
}

module.exports = { createSecurityModule, buildPrivacyResult, buildResult, buildHeaderResults, buildZapResult, legacyVerdict, SECURITY, MESSAGES, GATE_NOTES, CHECKS, TITLES };
