// Runs one scan with OWASP ZAP for one website, with limits so that it does not disturb the website.
//
// Two modes:
//   passive  ZAP follows the links of the website (the "spider") and reads what comes back. Nothing harmful is sent.
//   active   after that, ZAP also sends test attacks, but ONLY the rules for XSS (reflected) and SQL injection, at the lowest
//            strength, one request at a time with a pause. The caller must have the agreement of the user before it asks for
//            this mode (the page that asks for it is built in a later step).
//
// Safety rules:
//   - The address is checked first (no internal addresses), and ZAP is told to send ALL its traffic through our safe proxy
//     (src/browser/safeProxy.js), which refuses internal addresses at the moment of connecting. Before the scan starts, a test
//     request proves that ZAP really uses our proxy. If it does not, the scan is not started.
//   - ZAP is limited to the one website (a "context" with a pattern of that website only).
//   - Addresses such as logout or delete are never visited.
//   - Every part has a time limit, and a scan that is too slow is stopped (what was found is still given).
//   - One scan at a time (ZAP is shared). A scan that must wait too long gives "busy".
//   - Nothing here throws. The answer is { ok: true, ... } or { ok: false, reason, message }.
const { callZap } = require('./zapClient');
const { createSafeProxy } = require('../browser/safeProxy');
const { assertPublicHost } = require('./ssrfGuard');

const SCAN = {
  pollMs: 1000,
  lockWaitMs: 60 * 1000, // the most time to wait for another scan to end
  spiderMs: 90 * 1000, // the most time for the spider
  passiveWaitMs: 30 * 1000, // the most time to wait until ZAP has read everything
  activeMs: 6 * 60 * 1000, // the most time for the active scan
  maxChildren: 20, // the most pages under one address that the spider follows
  maxDepth: 5,
  spiderThreads: 2,
  spiderDelayMs: 300, // a pause between two requests of the spider
  activeThreads: 1,
  activeDelayMs: 200, // a pause between two requests of the active scan
  maxAlerts: 500,
  pageSize: 100,
  maxUrls: 200,
};

// Addresses that the scan never visits (they could end a session or change data).
const SKIP_PATTERN = '(?i).*(logout|log-out|signout|sign-out|delete|remove|destroy|unsubscribe|cancel|checkout|payment|purchase).*';
// The rules of the active scan are chosen by name, so a change of the numbers between versions of ZAP does no harm.
const ACTIVE_WANTED = /cross site scripting \(reflected\)|sql injection/i;
const ACTIVE_FORBIDDEN = /persistent|dom/i;

const MESSAGES = {
  blocked: 'This address is not allowed.',
  busy: 'Another security scan is running. Try again later.',
  'proxy-failed': 'ZAP could not be set to use our safe proxy, so the scan was not started.',
  'proxy-bypassed': 'ZAP did not send its traffic through our safe proxy, so the scan was not started.',
  'policy-failed': 'The rules of the active scan could not be set safely, so no test attack was sent.',
  'start-failed': 'ZAP could not start the scan.',
  error: 'The security scan could not be completed.',
};

const unavailable = (reason, message) => ({ ok: false, reason, message: message || MESSAGES[reason] });
const sleepReal = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const number = (value) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
};

// One scan at a time: the next scan waits for the one before it, but not longer than waitMs.
function createLock() {
  let last = Promise.resolve();
  return (work, waitMs) => {
    const previous = last;
    let release;
    const mine = new Promise((resolve) => { release = resolve; });
    last = previous.then(() => mine);
    return new Promise((resolve, reject) => {
      let gaveUp = false;
      const timer = setTimeout(() => {
        gaveUp = true;
        reject(Object.assign(new Error('busy'), { busy: true }));
      }, waitMs);
      previous.then(async () => {
        clearTimeout(timer);
        if (gaveUp) return release();
        try {
          resolve(await work());
        } catch (err) {
          reject(err);
        }
        return release();
      });
    });
  };
}

// The risk, confidence and other fields of an alert of ZAP, cut to a safe size.
function normalizeAlert(alert) {
  if (!alert || typeof alert !== 'object') return null;
  const text = (value, max) => (typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim().slice(0, max) : '');
  const name = text(alert.alert || alert.name, 150);
  if (!name) return null;
  return {
    pluginId: text(String(alert.pluginId === undefined ? '' : alert.pluginId), 20),
    name,
    risk: text(alert.risk, 20) || 'Informational',
    confidence: text(alert.confidence, 20),
    cweId: number(alert.cweid) > 0 ? number(alert.cweid) : null,
    url: text(alert.url, 200),
    param: text(alert.param, 60),
  };
}

// options for createZapScanner: all are for the tests.
//   call            replaces callZap (path, params) => answer
//   createProxy     replaces createSafeProxy
//   assertHost      replaces the check of the address
//   sleep           replaces the pause
//   limits          changes SCAN
function createZapScanner(options = {}) {
  const limits = { ...SCAN, ...(options.limits || {}) };
  const sleep = options.sleep || sleepReal;
  const clientOptions = options.client || {};
  const call = options.call || ((path, params) => callZap(path, params, clientOptions));
  const makeProxy = options.createProxy || createSafeProxy;
  const checkHost = options.assertHost || assertPublicHost;
  const lock = createLock();

  const tryCall = async (path, params) => {
    try {
      return await call(path, params);
    } catch (err) {
      return { ok: false, reason: 'error' };
    }
  };

  // Polls until check() gives true. Returns 'done' or 'timeout'.
  async function waitUntil(check, timeoutMs) {
    const end = Date.now() + timeoutMs;
    for (;;) {
      // eslint-disable-next-line no-await-in-loop
      if (await check()) return 'done';
      if (Date.now() >= end) return 'timeout';
      // eslint-disable-next-line no-await-in-loop
      await sleep(limits.pollMs);
    }
  }

  // Tells ZAP to send all its traffic through our proxy. Newer versions of ZAP use "network", older ones use "core".
  async function useProxy(proxy) {
    const port = String(proxy.port);
    const modern = await tryCall('network/action/setHttpProxy', { address: proxy.host, port });
    if (modern.ok) {
      const enabled = await tryCall('network/action/setHttpProxyEnabled', { enabled: true });
      if (enabled.ok) return { ok: true, api: 'network' };
    }
    const name = await tryCall('core/action/setOptionProxyChainName', { String: proxy.host });
    const portSet = await tryCall('core/action/setOptionProxyChainPort', { Integer: port });
    const used = await tryCall('core/action/setOptionUseProxyChain', { Boolean: true });
    return name.ok && portSet.ok && used.ok ? { ok: true, api: 'core' } : { ok: false };
  }

  async function stopUsingProxy(api) {
    if (api === 'network') await tryCall('network/action/setHttpProxyEnabled', { enabled: false });
    else if (api === 'core') await tryCall('core/action/setOptionUseProxyChain', { Boolean: false });
  }

  // Asks ZAP to open an address that does not exist. Our proxy counts the request even though it refuses it, so this proves
  // that the traffic of ZAP goes through our proxy.
  async function proxyIsUsed(proxy) {
    const before = proxy.stats().requests;
    await tryCall('core/action/accessUrl', { url: 'http://evalcore-proxy-check.invalid/', followRedirects: false });
    return proxy.stats().requests > before;
  }

  // Settings that make the scan gentler. A setting that ZAP refuses is written down (notApplied); the scan still runs, because the
  // time limits of this file also stop it.
  async function applySettings(list, applied, notApplied) {
    for (const [path, params] of list) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await tryCall(path, params);
      (answer.ok ? applied : notApplied).push(path.split('/').pop());
    }
  }

  async function runSpider(url, contextName, mode, applied, notApplied) {
    await applySettings([
      ['spider/action/setOptionMaxDepth', { Integer: limits.maxDepth }],
      ['spider/action/setOptionThreadCount', { Integer: limits.spiderThreads }],
      ['spider/action/setOptionRequestWaitTime', { Integer: limits.spiderDelayMs }],
      ['spider/action/setOptionMaxDuration', { Integer: Math.max(1, Math.ceil(limits.spiderMs / 60000)) }],
      // A passive scan never sends a form. An active scan sends forms (with sample text), because it needs them to test.
      ['spider/action/setOptionPostForm', { Boolean: mode === 'active' }],
      ['spider/action/setOptionProcessForm', { Boolean: true }],
      ['spider/action/excludeFromScan', { regex: SKIP_PATTERN }],
    ], applied, notApplied);
    // If ZAP does not accept the pause between requests (newer versions), the spider goes slower in another way: one thread.
    if (notApplied.includes('setOptionRequestWaitTime')) {
      const single = await tryCall('spider/action/setOptionThreadCount', { Integer: 1 });
      if (single.ok) applied.push('setOptionThreadCount(1)');
    }
    const started = await tryCall('spider/action/scan', { url, maxChildren: limits.maxChildren, recurse: true, contextName, subtreeOnly: false });
    const id = started.ok && started.data ? started.data.scan : undefined;
    if (id === undefined) return { status: 'failed' };
    const result = await waitUntil(async () => {
      const status = await tryCall('spider/view/status', { scanId: id });
      return status.ok && number(status.data.status) >= 100;
    }, limits.spiderMs);
    if (result === 'timeout') {
      await tryCall('spider/action/stop', { scanId: id });
      return { status: 'timeout' };
    }
    return { status: 'complete' };
  }

  // The active scan, with only the rules for XSS (reflected) and SQL injection. Returns { ran, complete } or { skipped: reason }.
  async function runActive(url, contextId, policyName, applied, notApplied) {
    const added = await tryCall('ascan/action/addScanPolicy', { scanPolicyName: policyName, alertThreshold: 'MEDIUM', attackStrength: 'LOW' });
    if (!added.ok) return { skipped: 'policy-failed' };
    const listed = await tryCall('ascan/view/scanners', { scanPolicyName: policyName });
    const scanners = listed.ok && Array.isArray(listed.data.scanners) ? listed.data.scanners : [];
    const chosen = scanners.filter((scanner) => scanner && ACTIVE_WANTED.test(String(scanner.name)) && !ACTIVE_FORBIDDEN.test(String(scanner.name)));
    if (chosen.length === 0) return { skipped: 'policy-failed' };
    const off = await tryCall('ascan/action/disableAllScanners', { scanPolicyName: policyName });
    const on = await tryCall('ascan/action/enableScanners', { ids: chosen.map((scanner) => scanner.id).join(','), scanPolicyName: policyName });
    if (!off.ok || !on.ok) return { skipped: 'policy-failed' };
    // Check the result: only the chosen rules may be switched on. If anything else is on, no attack is sent.
    const check = await tryCall('ascan/view/scanners', { scanPolicyName: policyName });
    const enabled = check.ok && Array.isArray(check.data.scanners) ? check.data.scanners.filter((scanner) => String(scanner.enabled) === 'true') : null;
    const chosenIds = new Set(chosen.map((scanner) => String(scanner.id)));
    if (!enabled || enabled.length === 0 || enabled.some((scanner) => !chosenIds.has(String(scanner.id)))) return { skipped: 'policy-failed' };

    await applySettings([
      ['ascan/action/setOptionThreadPerHost', { Integer: limits.activeThreads }],
      ['ascan/action/setOptionDelayInMs', { Integer: limits.activeDelayMs }],
      ['ascan/action/setOptionMaxScanDurationInMins', { Integer: Math.max(1, Math.ceil(limits.activeMs / 60000)) }],
      ['ascan/action/excludeFromScan', { regex: SKIP_PATTERN }],
    ], applied, notApplied);
    const started = await tryCall('ascan/action/scan', { url, recurse: true, inScopeOnly: true, scanPolicyName: policyName, contextId });
    const id = started.ok && started.data ? started.data.scan : undefined;
    if (id === undefined) return { skipped: 'start-failed' };
    const result = await waitUntil(async () => {
      const status = await tryCall('ascan/view/status', { scanId: id });
      return status.ok && number(status.data.status) >= 100;
    }, limits.activeMs);
    if (result === 'timeout') {
      await tryCall('ascan/action/stop', { scanId: id });
      return { ran: true, complete: false };
    }
    return { ran: true, complete: true };
  }

  async function collect(origin) {
    const alerts = [];
    for (let start = 0; start < limits.maxAlerts; start += limits.pageSize) {
      // eslint-disable-next-line no-await-in-loop
      const page = await tryCall('core/view/alerts', { baseurl: origin, start, count: Math.min(limits.pageSize, limits.maxAlerts - start) });
      const list = page.ok && Array.isArray(page.data.alerts) ? page.data.alerts : [];
      for (const alert of list) {
        const normal = normalizeAlert(alert);
        if (normal) alerts.push(normal);
      }
      if (list.length < limits.pageSize) break;
    }
    const urlAnswer = await tryCall('core/view/urls', { baseurl: origin });
    const urls = urlAnswer.ok && Array.isArray(urlAnswer.data.urls) ? urlAnswer.data.urls.filter((item) => typeof item === 'string').slice(0, limits.maxUrls) : [];
    return { alerts, urls };
  }

  async function run(url, mode, runOptions) {
    const versionAnswer = await tryCall('core/view/version', {});
    const version = versionAnswer.ok && typeof versionAnswer.data.version === 'string' ? versionAnswer.data.version.slice(0, 30) : '';
    if (!version) return unavailable(versionAnswer.reason || 'error', versionAnswer.message);
    try {
      await checkHost(url.hostname);
    } catch (err) {
      return unavailable('blocked');
    }
    const origin = url.origin;
    const proxy = makeProxy(runOptions.proxy);
    let proxyApi = null;
    let contextName = null;
    let policyName = null;
    try {
      const address = await proxy.start();
      const used = await useProxy(address);
      if (!used.ok) return unavailable('proxy-failed');
      proxyApi = used.api;
      if (!(await proxyIsUsed(proxy))) return unavailable('proxy-bypassed');

      await tryCall('core/action/newSession', { overwrite: true });
      contextName = `evalcore-${Date.now()}`;
      const context = await tryCall('context/action/newContext', { contextName });
      if (!context.ok) return unavailable('start-failed');
      const contextId = context.data.contextId;
      const included = await tryCall('context/action/includeInContext', { contextName, regex: `^${escapeRegex(origin)}(/.*)?$` });
      if (!included.ok) return unavailable('start-failed');
      await tryCall('context/action/setContextInScope', { contextName, booleanInScope: true });

      const applied = [];
      const notApplied = [];
      const spider = await runSpider(url.href, contextName, mode, applied, notApplied);
      if (spider.status === 'failed') return unavailable('start-failed');
      // Wait until ZAP has read everything that the spider fetched.
      const passive = await waitUntil(async () => {
        const left = await tryCall('pscan/view/recordsToScan', {});
        return left.ok && number(left.data.recordsToScan) === 0;
      }, limits.passiveWaitMs);

      let active = { ran: false, complete: false, skipped: null };
      if (mode === 'active') {
        policyName = `evalcore-${Date.now()}`;
        const outcome = await runActive(url.href, contextId, policyName, applied, notApplied);
        active = outcome.ran ? { ran: true, complete: outcome.complete, skipped: null } : { ran: false, complete: false, skipped: outcome.skipped };
      }
      const found = await collect(origin);
      const stats = proxy.stats();
      return {
        ok: true,
        zapVersion: version,
        mode,
        spider: { status: spider.status, passiveComplete: passive === 'done', urls: found.urls.length, urlsWithParameters: found.urls.filter((item) => item.includes('?')).length },
        active,
        alerts: found.alerts,
        safety: { proxyApi, proxyRequests: stats.requests, blocked: stats.blocked.slice(0, 20), limitHit: stats.limitHit, applied, notApplied },
      };
    } catch (err) {
      return unavailable('error');
    } finally {
      // Clean up: this must not hide the result, so every step is allowed to fail.
      if (contextName) await tryCall('context/action/removeContext', { contextName });
      if (policyName) await tryCall('ascan/action/removeScanPolicy', { scanPolicyName: policyName });
      if (proxyApi) await stopUsingProxy(proxyApi);
      await tryCall('core/action/newSession', { overwrite: true });
      await proxy.stop().catch(() => {});
    }
  }

  return {
    // url: a URL object that already passed the safety checks. runOptions.mode: "passive" (default) or "active".
    // runOptions.proxy is only for the tests (an allowed port and a local address lookup).
    async scan(url, runOptions = {}) {
      const mode = runOptions.mode === 'active' ? 'active' : 'passive';
      try {
        return await lock(() => run(url, mode, runOptions), limits.lockWaitMs);
      } catch (err) {
        return err && err.busy ? unavailable('busy') : unavailable('error');
      }
    },
  };
}

// The scanner that the Security module uses: one for the whole program, so that scans wait for each other.
let shared = null;
function sharedScanner() {
  if (!shared) shared = createZapScanner();
  return shared;
}

module.exports = { createZapScanner, sharedScanner, normalizeAlert, createLock, SCAN, SKIP_PATTERN, MESSAGES, ACTIVE_WANTED, ACTIVE_FORBIDDEN };
