// A small client for the API of OWASP ZAP (the security scanner). ZAP runs as a separate program on this computer
// (started with "zap.bat -daemon"). This file only talks to it; the scan itself is built in the next steps.
//
// Safety rules of this file:
//   - ZAP must be on this computer (127.0.0.1, localhost or ::1). The key is never sent to another computer.
//   - The key (ZAP_API_KEY in the .env file) is sent in a header, never in the address, so it cannot appear in a log.
//   - Every call has a time limit, and the answer is read only up to a size limit.
//   - Nothing here ever throws. A call gives { ok: true, data } or { ok: false, reason, message }.
const ZAP = {
  baseUrl: 'http://127.0.0.1:8090',
  timeoutMs: 15 * 1000,
  maxBodyChars: 10 * 1000 * 1000,
};

const MESSAGES = {
  'no-key': 'No ZAP key is set (ZAP_API_KEY in the .env file).',
  'bad-url': 'The ZAP address must be on this computer (http://127.0.0.1:port).',
  'not-running': 'ZAP does not answer. Start it first.',
  'key-refused': 'ZAP refused the key. The ZAP_API_KEY in the .env file must be the same as the key ZAP was started with.',
  timeout: 'ZAP did not answer in time.',
  'bad-answer': 'ZAP gave an answer that cannot be read.',
  'api-error': 'ZAP refused the call.',
  error: 'The call to ZAP failed.',
};

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];
const CALL_PATH = /^[a-z]+\/(view|action)\/[A-Za-z0-9]+$/;

const failure = (reason, extra = {}) => ({ ok: false, reason, message: MESSAGES[reason], ...extra });

// The address and the key that are used. options.baseUrl / options.apiKey win over the settings of the .env file
// (ZAP_URL and ZAP_API_KEY). Returns { baseUrl, apiKey } or { error } with the reason.
function settingsFrom(options = {}) {
  const base = String(options.baseUrl !== undefined ? options.baseUrl : process.env.ZAP_URL || ZAP.baseUrl).trim();
  const apiKey = String(options.apiKey !== undefined ? options.apiKey : process.env.ZAP_API_KEY || '').trim();
  let url;
  try {
    url = new URL(base);
  } catch (err) {
    return { error: 'bad-url' };
  }
  if (url.protocol !== 'http:' || !LOCAL_HOSTS.includes(url.hostname) || url.username || url.password) return { error: 'bad-url' };
  if (!apiKey) return { error: 'no-key' };
  return { baseUrl: `${url.protocol}//${url.host}`, apiKey };
}

// One call to the API. path is "component/view|action/name", for example "core/view/version".
// params are text values. Returns { ok: true, data } (data is the object that ZAP answered), or { ok: false, reason, message },
// and for a refusal of ZAP also its code (for example "no_implementor").
async function callZap(path, params = {}, options = {}) {
  if (typeof path !== 'string' || !CALL_PATH.test(path)) return failure('error');
  const settings = settingsFrom(options);
  if (settings.error) return failure(settings.error);
  const fetchFn = options.fetchFn || globalThis.fetch;
  const url = new URL(`${settings.baseUrl}/JSON/${path}/`);
  for (const [name, value] of Object.entries(params)) {
    if (value !== undefined && value !== null) url.searchParams.set(name, String(value));
  }

  let response;
  let text;
  try {
    response = await fetchFn(url.href, {
      method: 'GET',
      headers: { Accept: 'application/json', 'X-ZAP-API-Key': settings.apiKey },
      signal: AbortSignal.timeout(options.timeoutMs || ZAP.timeoutMs),
    });
    text = await response.text();
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) return failure('timeout');
    const code = err && err.cause && err.cause.code;
    return failure(code === 'ECONNREFUSED' || code === 'ECONNRESET' || code === 'EHOSTUNREACH' ? 'not-running' : 'error');
  }

  let body = null;
  try {
    body = text.length <= (options.maxBodyChars || ZAP.maxBodyChars) ? JSON.parse(text) : null;
  } catch (err) {
    body = null;
  }
  if (response.status === 401 || response.status === 403 || (body && body.code === 'bad_api_key')) return failure('key-refused');
  if (body === null || typeof body !== 'object' || Array.isArray(body)) return failure(response.ok ? 'bad-answer' : 'error');
  if (!response.ok || typeof body.code === 'string') {
    const code = typeof body.code === 'string' ? body.code.slice(0, 60) : `http_${response.status}`;
    return failure('api-error', { code, detail: typeof body.message === 'string' ? body.message.slice(0, 200) : '' });
  }
  return { ok: true, data: body };
}

// The version of ZAP. Returns { available: true, version } or { available: false, reason, message }.
async function getVersion(options = {}) {
  const answer = await callZap('core/view/version', {}, options);
  if (!answer.ok) return { available: false, reason: answer.reason, message: answer.message };
  const version = typeof answer.data.version === 'string' ? answer.data.version.slice(0, 30) : '';
  return version ? { available: true, version } : { available: false, reason: 'bad-answer', message: MESSAGES['bad-answer'] };
}

// The calls that the scan of the next steps wants to use, with the other name that older or newer versions of ZAP use.
// A call is "present" when ZAP knows it. ZAP answers "no_implementor" for a call it does not know, and another error
// (for example a missing parameter) for a call it knows. So the calls here only look; they change nothing.
const WANTED_CALLS = [
  { id: 'version', path: 'core/view/version', use: 'the version of ZAP' },
  { id: 'alerts', path: 'core/view/alerts', use: 'the findings of a scan' },
  { id: 'contexts', path: 'context/view/contextList', use: 'the limit of a scan to one website' },
  { id: 'spider', path: 'spider/view/status', use: 'the spider (it follows the links of the website)' },
  { id: 'spiderDuration', path: 'spider/view/optionMaxDuration', use: 'the time limit of the spider' },
  { id: 'passive', path: 'pscan/view/recordsToScan', use: 'the passive scan (it only reads the traffic)' },
  { id: 'passiveScanners', path: 'pscan/view/scanners', use: 'the list of passive rules' },
  { id: 'active', path: 'ascan/view/status', use: 'the active scan (it sends test attacks)' },
  { id: 'activePolicies', path: 'ascan/view/policies', use: 'the rules of the active scan' },
  { id: 'proxyNew', path: 'network/view/getHttpProxy', use: 'the proxy of ZAP (newer versions)' },
  { id: 'proxyOld', path: 'core/view/optionProxyChainName', use: 'the proxy of ZAP (older versions)' },
];

// Asks ZAP about every wanted call. Returns { available, version, calls: [{ id, path, use, present }] }.
async function checkCapabilities(options = {}) {
  const version = await getVersion(options);
  if (!version.available) return { available: false, reason: version.reason, message: version.message };
  const calls = [];
  for (const wanted of WANTED_CALLS) {
    // eslint-disable-next-line no-await-in-loop
    const answer = await callZap(wanted.path, {}, options);
    const present = answer.ok || (answer.reason === 'api-error' && answer.code !== 'no_implementor' && answer.code !== 'url_not_found');
    calls.push({ ...wanted, present });
  }
  return { available: true, version: version.version, calls };
}

module.exports = { callZap, getVersion, checkCapabilities, settingsFrom, ZAP, MESSAGES, WANTED_CALLS };