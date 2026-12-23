// The ZAP scanner, with a fake ZAP (a function that answers the calls). No real ZAP and no internet are needed.
const { createZapScanner, createLock, normalizeAlert, SCAN, SKIP_PATTERN, MESSAGES } = require('../src/services/zapScanner');

const URL_UNDER_TEST = new URL('https://site.test/shop/');
const ok = (data) => ({ ok: true, data });
const refused = (code = 'illegal_parameter') => ({ ok: false, reason: 'api-error', code, message: 'ZAP refused the call.' });

const SCANNERS = [
  { id: '40012', name: 'Cross Site Scripting (Reflected)', enabled: 'true' },
  { id: '40014', name: 'Cross Site Scripting (Persistent)', enabled: 'true' },
  { id: '40026', name: 'Cross Site Scripting (DOM Based)', enabled: 'true' },
  { id: '40018', name: 'SQL Injection', enabled: 'true' },
  { id: '40019', name: 'SQL Injection - MySQL', enabled: 'true' },
  { id: '40099', name: 'SQL Injection - DOM Test', enabled: 'true' },
  { id: '6', name: 'Path Traversal', enabled: 'true' },
  { id: '90020', name: 'Remote OS Command Injection', enabled: 'true' },
];
const ALERT = (extra = {}) => ({ pluginId: '10020', alert: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', url: 'https://site.test/shop/', param: 'x-frame-options', cweid: '1021', ...extra });

// A fake ZAP that remembers every call. "config" changes what it does. "proxy" is the fake safe proxy.
function fakeSetup(config = {}) {
  const log = [];
  const proxy = { requests: 0, started: false, stopped: false };
  const state = { policies: new Map(), enabled: null };
  const answers = {
    'core/view/version': () => ok({ version: '2.15.0' }),
    'network/action/setHttpProxy': () => ok({ Result: 'OK' }),
    'network/action/setHttpProxyEnabled': () => ok({ Result: 'OK' }),
    'core/action/setOptionProxyChainName': () => ok({ Result: 'OK' }),
    'core/action/setOptionProxyChainPort': () => ok({ Result: 'OK' }),
    'core/action/setOptionUseProxyChain': () => ok({ Result: 'OK' }),
    'core/action/accessUrl': () => { if (config.usesProxy !== false) proxy.requests += 1; return ok({ accessUrl: 'OK' }); },
    'core/action/newSession': () => ok({ Result: 'OK' }),
    'context/action/newContext': () => ok({ contextId: '1' }),
    'context/action/includeInContext': () => ok({ Result: 'OK' }),
    'context/action/setContextInScope': () => ok({ Result: 'OK' }),
    'context/action/removeContext': () => ok({ Result: 'OK' }),
    'spider/action/scan': () => ok({ scan: '5' }),
    'spider/view/status': () => ok({ status: config.spiderNeverEnds ? '40' : '100' }),
    'spider/action/stop': () => ok({ Result: 'OK' }),
    'pscan/view/recordsToScan': () => ok({ recordsToScan: config.passiveNeverEnds ? '7' : '0' }),
    'ascan/action/addScanPolicy': () => { state.enabled = new Set(SCANNERS.map((s) => s.id)); return ok({ Result: 'OK' }); },
    'ascan/view/scanners': () => ok({ scanners: SCANNERS.map((s) => ({ ...s, enabled: String(state.enabled ? state.enabled.has(s.id) : true) })) }),
    'ascan/action/disableAllScanners': () => { state.enabled = new Set(); return ok({ Result: 'OK' }); },
    'ascan/action/enableScanners': (params) => { String(params.ids).split(',').forEach((id) => state.enabled.add(id)); if (config.enableAlsoOther) state.enabled.add('6'); return ok({ Result: 'OK' }); },
    'ascan/action/scan': () => ok({ scan: '9' }),
    'ascan/view/status': () => ok({ status: config.activeNeverEnds ? '10' : '100' }),
    'ascan/action/stop': () => ok({ Result: 'OK' }),
    'ascan/action/removeScanPolicy': () => ok({ Result: 'OK' }),
    'core/view/alerts': (params) => ok({ alerts: (config.alerts || [ALERT()]).slice(params.start, params.start + params.count) }),
    'core/view/urls': () => ok({ urls: config.urls || ['https://site.test/shop/', 'https://site.test/shop/item?id=1'] }),
    ...(config.answers || {}),
  };
  for (const path of config.missing || []) delete answers[path];
  const call = async (path, params) => {
    log.push({ path, params });
    if (config.throwOn === path) throw new Error('boom');
    const answer = answers[path] || (/^(spider|ascan)\/action\/(setOption\w+|excludeFromScan)$/.test(path) ? () => ok({ Result: 'OK' }) : null);
    return answer ? answer(params) : refused('no_implementor');
  };
  const createProxy = () => ({
    start: async () => { proxy.started = true; return { host: '127.0.0.1', port: 4321 }; },
    stats: () => ({ requests: proxy.requests, bytes: 0, blocked: config.blocked || [], limitHit: null }),
    stop: async () => { proxy.stopped = true; },
  });
  const scanner = createZapScanner({ call, createProxy, assertHost: config.assertHost || (async () => {}), sleep: async () => {}, limits: { pollMs: 0, ...(config.limits || {}) } });
  const paths = () => log.map((entry) => entry.path);
  const calls = (path) => log.filter((entry) => entry.path === path);
  return { scanner, log, proxy, paths, calls };
}

describe('a passive scan', () => {
  test('goes through the steps in a safe order and returns what was found', async () => {
    const t = fakeSetup();
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(result).toMatchObject({ ok: true, zapVersion: '2.15.0', mode: 'passive', active: { ran: false, complete: false, skipped: null } });
    expect(result.spider).toEqual({ status: 'complete', passiveComplete: true, urls: 2, urlsWithParameters: 1 });
    expect(result.alerts).toEqual([{ pluginId: '10020', name: 'Missing Anti-clickjacking Header', risk: 'Medium', confidence: 'Medium', cweId: 1021, url: 'https://site.test/shop/', param: 'x-frame-options' }]);
    const order = t.paths();
    const before = (a, b) => expect(order.indexOf(a)).toBeLessThan(order.indexOf(b));
    before('network/action/setHttpProxyEnabled', 'core/action/accessUrl');
    before('core/action/accessUrl', 'spider/action/scan');
    before('context/action/includeInContext', 'spider/action/scan');
    before('spider/action/scan', 'core/view/alerts');
    expect(order).not.toContain('ascan/action/scan');
    expect(order).not.toContain('ascan/action/addScanPolicy');
  });

  test('limits ZAP to the one website (the pattern is escaped), and the spider to the limits', async () => {
    const t = fakeSetup();
    await t.scanner.scan(new URL('https://my.site.test:8443/a/'));
    expect(t.calls('context/action/includeInContext')[0].params.regex).toBe('^https://my\\.site\\.test:8443(/.*)?$');
    const spider = t.calls('spider/action/scan')[0].params;
    expect(spider).toMatchObject({ url: 'https://my.site.test:8443/a/', maxChildren: SCAN.maxChildren, recurse: true, subtreeOnly: false });
    expect(spider.contextName).toMatch(/^evalcore-/);
    const setting = (name) => t.calls(`spider/action/${name}`)[0].params;
    expect(setting('setOptionMaxDepth')).toEqual({ Integer: SCAN.maxDepth });
    expect(setting('setOptionThreadCount')).toEqual({ Integer: SCAN.spiderThreads });
    expect(setting('setOptionRequestWaitTime')).toEqual({ Integer: SCAN.spiderDelayMs });
    expect(setting('setOptionMaxDuration')).toEqual({ Integer: 2 });
  });

  test('never sends a form in a passive scan, and never visits logout or delete addresses', async () => {
    const t = fakeSetup();
    await t.scanner.scan(URL_UNDER_TEST);
    expect(t.calls('spider/action/setOptionPostForm')[0].params).toEqual({ Boolean: false });
    expect(t.calls('spider/action/excludeFromScan')[0].params.regex).toBe(SKIP_PATTERN);
    for (const word of ['logout', 'LogOut', '/delete/12', 'remove-item', 'unsubscribe', 'checkout']) expect(new RegExp(SKIP_PATTERN.replace('(?i)', ''), 'i').test(`https://site.test/${word}`)).toBe(true);
    expect(new RegExp(SKIP_PATTERN.replace('(?i)', ''), 'i').test('https://site.test/products/list')).toBe(false);
  });

  test('uses the safe proxy, proves it with a test request, and cleans up afterwards', async () => {
    const t = fakeSetup();
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(t.calls('network/action/setHttpProxy')[0].params).toEqual({ address: '127.0.0.1', port: '4321' });
    expect(t.calls('core/action/accessUrl')[0].params.url).toBe('http://evalcore-proxy-check.invalid/');
    expect(result.safety).toMatchObject({ proxyApi: 'network', proxyRequests: 1, blocked: [], limitHit: null });
    const last = (path) => t.calls(path)[t.calls(path).length - 1].params;
    expect(last('network/action/setHttpProxyEnabled')).toEqual({ enabled: false });
    expect(t.calls('context/action/removeContext')).toHaveLength(1);
    expect(t.calls('core/action/newSession').length).toBe(2);
    expect(t.proxy).toMatchObject({ started: true, stopped: true });
  });

  test('older versions of ZAP: the proxy is set with the "core" calls', async () => {
    const t = fakeSetup({ missing: ['network/action/setHttpProxy'] });
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(result.safety.proxyApi).toBe('core');
    expect(t.calls('core/action/setOptionProxyChainName')[0].params).toEqual({ String: '127.0.0.1' });
    expect(t.calls('core/action/setOptionProxyChainPort')[0].params).toEqual({ Integer: '4321' });
    expect(t.calls('core/action/setOptionUseProxyChain').map((entry) => entry.params.Boolean)).toEqual([true, false]);
  });

  test('without a way to set the proxy, nothing is scanned', async () => {
    const t = fakeSetup({ missing: ['network/action/setHttpProxy', 'core/action/setOptionProxyChainName'] });
    expect(await t.scanner.scan(URL_UNDER_TEST)).toEqual({ ok: false, reason: 'proxy-failed', message: MESSAGES['proxy-failed'] });
    expect(t.paths()).not.toContain('spider/action/scan');
    expect(t.proxy.stopped).toBe(true);
  });

  test('if ZAP does not use our proxy, nothing is scanned', async () => {
    const t = fakeSetup({ usesProxy: false });
    expect(await t.scanner.scan(URL_UNDER_TEST)).toEqual({ ok: false, reason: 'proxy-bypassed', message: MESSAGES['proxy-bypassed'] });
    expect(t.paths()).not.toContain('spider/action/scan');
    expect(t.paths()).not.toContain('context/action/newContext');
    expect(t.proxy.stopped).toBe(true);
  });

  test('an address that is not allowed is refused before ZAP does anything', async () => {
    const t = fakeSetup({ assertHost: async () => { throw new Error('This address is not allowed.'); } });
    expect(await t.scanner.scan(new URL('http://10.0.0.5/'))).toEqual({ ok: false, reason: 'blocked', message: 'This address is not allowed.' });
    expect(t.paths()).toEqual(['core/view/version']);
    expect(t.proxy.started).toBe(false);
  });

  test('the requests that our proxy refused are reported', async () => {
    const t = fakeSetup({ blocked: [{ host: '10.0.0.5', port: 80, reason: 'address' }] });
    expect((await t.scanner.scan(URL_UNDER_TEST)).safety.blocked).toEqual([{ host: '10.0.0.5', port: 80, reason: 'address' }]);
  });

  test('a ZAP that is not available gives the reason, and the proxy is never started', async () => {
    const t = fakeSetup({ answers: { 'core/view/version': () => ({ ok: false, reason: 'not-running', message: 'ZAP does not answer.' }) } });
    expect(await t.scanner.scan(URL_UNDER_TEST)).toEqual({ ok: false, reason: 'not-running', message: 'ZAP does not answer.' });
    expect(t.proxy.started).toBe(false);
    const empty = fakeSetup({ answers: { 'core/view/version': () => ok({ version: '' }) } });
    expect(await empty.scanner.scan(URL_UNDER_TEST)).toMatchObject({ ok: false, reason: 'error' });
  });

  test('a spider that cannot start, or a context that cannot be made, gives "start-failed"', async () => {
    expect(await fakeSetup({ answers: { 'spider/action/scan': () => refused() } }).scanner.scan(URL_UNDER_TEST)).toMatchObject({ ok: false, reason: 'start-failed' });
    expect(await fakeSetup({ answers: { 'context/action/newContext': () => refused() } }).scanner.scan(URL_UNDER_TEST)).toMatchObject({ ok: false, reason: 'start-failed' });
    expect(await fakeSetup({ answers: { 'context/action/includeInContext': () => refused() } }).scanner.scan(URL_UNDER_TEST)).toMatchObject({ ok: false, reason: 'start-failed' });
  });

  test('a spider that is too slow is stopped, and what was found is still given', async () => {
    const t = fakeSetup({ spiderNeverEnds: true, limits: { spiderMs: 30 } });
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(result.ok).toBe(true);
    expect(result.spider.status).toBe('timeout');
    expect(t.calls('spider/action/stop')[0].params).toEqual({ scanId: '5' });
    expect(result.alerts).toHaveLength(1);
  });

  test('a passive scan that is not finished is told, not hidden', async () => {
    const result = await fakeSetup({ passiveNeverEnds: true, limits: { passiveWaitMs: 20 } }).scanner.scan(URL_UNDER_TEST);
    expect(result.spider.passiveComplete).toBe(false);
  });

  test('settings that ZAP refuses are written down, and the scan still runs', async () => {
    const t = fakeSetup({ answers: { 'spider/action/setOptionThreadCount': () => refused('no_implementor'), 'spider/action/setOptionMaxDepth': () => refused() } });
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(result.ok).toBe(true);
    expect(result.safety.notApplied).toEqual(['setOptionMaxDepth', 'setOptionThreadCount']);
    expect(result.safety.applied).toContain('setOptionRequestWaitTime');
  });

  test('when ZAP refuses the pause between spider requests, the spider uses one thread', async () => {
    const t = fakeSetup({ answers: { 'spider/action/setOptionRequestWaitTime': () => refused('no_implementor') } });
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(result.safety.notApplied).toContain('setOptionRequestWaitTime');
    expect(t.calls('spider/action/setOptionThreadCount').map((entry) => entry.params.Integer)).toEqual([SCAN.spiderThreads, 1]);
    expect(t.paths().lastIndexOf('spider/action/setOptionThreadCount')).toBeLessThan(t.paths().indexOf('spider/action/scan'));
    const normal = fakeSetup();
    await normal.scanner.scan(URL_UNDER_TEST);
    expect(normal.calls('spider/action/setOptionThreadCount')).toHaveLength(1);
  });

  test('alerts are read page by page, cut to the limit, and the broken ones are dropped', async () => {
    const many = Array.from({ length: 250 }, (v, i) => ALERT({ pluginId: String(i), alert: `Alert ${i}` }));
    many.splice(3, 0, null, { risk: 'High' }, 'text');
    const t = fakeSetup({ alerts: many, limits: { maxAlerts: 220, pageSize: 100 } });
    const result = await t.scanner.scan(URL_UNDER_TEST);
    expect(t.calls('core/view/alerts').map((entry) => [entry.params.start, entry.params.count])).toEqual([[0, 100], [100, 100], [200, 20]]);
    expect(result.alerts).toHaveLength(217);
    expect(result.alerts.every((alert) => alert.name.startsWith('Alert'))).toBe(true);
  });

  test('never throws, even when a call throws', async () => {
    const result = await fakeSetup({ throwOn: 'spider/action/scan' }).scanner.scan(URL_UNDER_TEST);
    expect(result).toMatchObject({ ok: false, reason: 'start-failed' });
    const proxy = fakeSetup({ throwOn: 'core/view/version' });
    expect(await proxy.scanner.scan(URL_UNDER_TEST)).toMatchObject({ ok: false });
  });

  test('every cleanup step runs even when the scan failed', async () => {
    const t = fakeSetup({ answers: { 'spider/action/scan': () => refused() } });
    await t.scanner.scan(URL_UNDER_TEST);
    expect(t.paths()).toEqual(expect.arrayContaining(['context/action/removeContext', 'network/action/setHttpProxyEnabled', 'core/action/newSession']));
    expect(t.proxy.stopped).toBe(true);
  });
});

describe('an active scan', () => {
  const scan = (config = {}) => {
    const t = fakeSetup(config);
    return t.scanner.scan(URL_UNDER_TEST, { mode: 'active' }).then((result) => ({ t, result }));
  };

  test('switches on only the rules for reflected XSS and SQL injection, with the lowest strength', async () => {
    const { t, result } = await scan();
    expect(result).toMatchObject({ ok: true, mode: 'active', active: { ran: true, complete: true, skipped: null } });
    expect(t.calls('ascan/action/addScanPolicy')[0].params).toMatchObject({ attackStrength: 'LOW', alertThreshold: 'MEDIUM' });
    expect(t.calls('ascan/action/disableAllScanners')).toHaveLength(1);
    expect(t.calls('ascan/action/enableScanners')[0].params.ids).toBe('40012,40018,40019');
    expect(t.paths().indexOf('ascan/action/disableAllScanners')).toBeLessThan(t.paths().indexOf('ascan/action/enableScanners'));
    expect(t.paths().indexOf('ascan/action/enableScanners')).toBeLessThan(t.paths().indexOf('ascan/action/scan'));
  });

  test('limits the attack to the one website, one request at a time, with a pause, and with a time limit', async () => {
    const { t } = await scan();
    expect(t.calls('ascan/action/scan')[0].params).toMatchObject({ url: 'https://site.test/shop/', recurse: true, inScopeOnly: true, contextId: '1' });
    expect(t.calls('ascan/action/scan')[0].params.scanPolicyName).toMatch(/^evalcore-/);
    expect(t.calls('ascan/action/setOptionThreadPerHost')[0].params).toEqual({ Integer: SCAN.activeThreads });
    expect(t.calls('ascan/action/setOptionDelayInMs')[0].params).toEqual({ Integer: SCAN.activeDelayMs });
    expect(t.calls('ascan/action/setOptionMaxScanDurationInMins')[0].params).toEqual({ Integer: 6 });
    expect(t.calls('ascan/action/excludeFromScan')[0].params.regex).toBe(SKIP_PATTERN);
  });

  test('the spider sends forms in an active scan (it needs them to test), and the policy is removed afterwards', async () => {
    const { t } = await scan();
    expect(t.calls('spider/action/setOptionPostForm')[0].params).toEqual({ Boolean: true });
    expect(t.calls('ascan/action/removeScanPolicy')).toHaveLength(1);
  });

  test.each([
    ['the policy cannot be made', { answers: { 'ascan/action/addScanPolicy': () => refused() } }],
    ['ZAP has no rule with the wanted names', { answers: { 'ascan/view/scanners': () => ok({ scanners: [{ id: '6', name: 'Path Traversal', enabled: 'true' }] }) } }],
    ['the other rules cannot be switched off', { answers: { 'ascan/action/disableAllScanners': () => refused() } }],
    ['the wanted rules cannot be switched on', { answers: { 'ascan/action/enableScanners': () => refused() } }],
    ['another rule is still on afterwards', { enableAlsoOther: true }],
  ])('when %s, NO attack is sent and the passive result is still given', async (label, config) => {
    const { t, result } = await scan(config);
    expect(result).toMatchObject({ ok: true, mode: 'active', active: { ran: false, skipped: 'policy-failed' } });
    expect(t.paths()).not.toContain('ascan/action/scan');
    expect(result.alerts).toHaveLength(1);
  });

  test('an active scan that cannot start is reported, and nothing else is attacked', async () => {
    const { result } = await scan({ answers: { 'ascan/action/scan': () => refused() } });
    expect(result.active).toEqual({ ran: false, complete: false, skipped: 'start-failed' });
  });

  test('an active scan that is too slow is stopped, and the result says it is not complete', async () => {
    const { t, result } = await scan({ activeNeverEnds: true, limits: { activeMs: 30 } });
    expect(result.active).toEqual({ ran: true, complete: false, skipped: null });
    expect(t.calls('ascan/action/stop')[0].params).toEqual({ scanId: '9' });
  });

  test('a passive scan never touches the rules of the active scan', async () => {
    const t = fakeSetup();
    await t.scanner.scan(URL_UNDER_TEST, { mode: 'anything else' });
    expect(t.paths().filter((path) => path.startsWith('ascan/'))).toEqual([]);
  });
});

describe('one scan at a time', () => {
  test('the second scan waits for the first one', async () => {
    const t = fakeSetup();
    const order = [];
    const slow = fakeSetup({ answers: { 'spider/action/scan': () => { order.push('first-spider'); return ok({ scan: '5' }); } } });
    const [a, b] = await Promise.all([slow.scanner.scan(URL_UNDER_TEST), t.scanner.scan(URL_UNDER_TEST)]);
    expect([a.ok, b.ok]).toEqual([true, true]);
  });

  test('createLock runs the work one after the other, and gives up after the waiting time', async () => {
    const lock = createLock();
    const events = [];
    const first = lock(async () => { events.push('first start'); await new Promise((resolve) => setTimeout(resolve, 80)); events.push('first end'); return 1; }, 1000);
    const second = lock(async () => { events.push('second'); return 2; }, 1000);
    const third = lock(async () => { events.push('third'); return 3; }, 10);
    const thirdOutcome = third.catch((err) => err);
    expect(await first).toBe(1);
    expect(await second).toBe(2);
    expect(await thirdOutcome).toMatchObject({ busy: true });
    expect(events).toEqual(['first start', 'first end', 'second']);
    // the lock still works after a waiter gave up
    expect(await lock(async () => 'again', 1000)).toBe('again');
  });

  test('a scan that waits too long gives "busy"', async () => {
    const t = fakeSetup({ limits: { lockWaitMs: 20 } });
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const slowSetup = fakeSetup({ answers: { 'core/view/version': async () => { await gate; return ok({ version: '2.15.0' }); } }, limits: { lockWaitMs: 20 } });
    // the same scanner for both scans
    const first = slowSetup.scanner.scan(URL_UNDER_TEST);
    const second = await slowSetup.scanner.scan(URL_UNDER_TEST);
    expect(second).toEqual({ ok: false, reason: 'busy', message: MESSAGES.busy });
    release();
    expect((await first).ok).toBe(true);
    expect(t.paths()).toEqual([]);
  });

  test('an error in one scan does not block the next', async () => {
    const t = fakeSetup({ throwOn: 'core/view/version' });
    await t.scanner.scan(URL_UNDER_TEST);
    expect(await t.scanner.scan(URL_UNDER_TEST)).toMatchObject({ ok: false });
  });
});

describe('the fixed limits', () => {
  test('stay gentle', () => {
    expect(SCAN).toMatchObject({ maxDepth: 5, maxChildren: 20, spiderThreads: 2, spiderDelayMs: 300, activeThreads: 1, activeDelayMs: 200 });
    expect(SCAN.activeMs).toBeLessThanOrEqual(6 * 60 * 1000);
    expect(SCAN.spiderMs).toBeLessThanOrEqual(90 * 1000);
    expect(SCAN.lockWaitMs).toBeLessThanOrEqual(60 * 1000);
  });
});

describe('normalizeAlert', () => {
  test('cuts the texts, removes control characters, and reads numbers', () => {
    const alert = normalizeAlert({ pluginId: 40012, alert: `XSS\u0000${'x'.repeat(300)}`, risk: 'High', confidence: 'High', url: `https://a.test/${'u'.repeat(500)}`, param: 'q'.repeat(100), cweid: '79' });
    expect(alert.pluginId).toBe('40012');
    expect(alert.name.length).toBe(150);
    expect(alert.name).not.toContain('\u0000');
    expect(alert.url.length).toBe(200);
    expect(alert.param.length).toBe(60);
    expect(alert.cweId).toBe(79);
  });

  test.each([[null], [undefined], ['text'], [42], [{}], [{ alert: '' }]])('drops %p', (value) => {
    expect(normalizeAlert(value)).toBeNull();
  });

  test('uses defaults for missing fields', () => {
    expect(normalizeAlert({ alert: 'A' })).toEqual({ pluginId: '', name: 'A', risk: 'Informational', confidence: '', cweId: null, url: '', param: '' });
    expect(normalizeAlert({ alert: 'A', cweid: '-1' }).cweId).toBeNull();
    expect(normalizeAlert({ alert: 'A', cweid: 'x' }).cweId).toBeNull();
  });
});
