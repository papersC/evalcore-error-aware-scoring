// The values of Google PageSpeed Insights for an address, to compare with our own Performance module.
//
// PageSpeed Insights (PSI) runs Lighthouse on Google's computers and also shows the data of real visitors. Our module
// runs Lighthouse on this computer. The two should give similar values, and this file fetches the PSI side of the
// comparison. It is only used by the manual check (src/browser/checkCompare.js), never in a scan.
//
// One call to the PageSpeed Insights API. It works with the Google key (CRUX_API_KEY) when the "PageSpeed Insights API" is
// enabled for it, and without a key with a small shared limit. The key is only sent to Google and is never part of a message.
// Nothing here ever throws.
const PSI = {
  endpoint: 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed',
  timeoutMs: 100 * 1000, // PSI needs 20 to 60 seconds
  maxBodyChars: 8 * 1000 * 1000,
};

const STRATEGIES = { mobile: 'mobile', desktop: 'desktop' };

const MESSAGES = {
  'key-refused': 'Google refused the request. Enable the "PageSpeed Insights API" for this key in the Google Cloud console (and allow it in the key restrictions).',
  limit: 'Google refused the request because the limit of calls was reached. Try again later, or use a key.',
  timeout: 'PageSpeed Insights did not answer in time.',
  'page-failed': 'PageSpeed Insights could not test this page.',
  error: 'PageSpeed Insights could not be fetched.',
};

const unavailable = (reason) => ({ available: false, reason, message: MESSAGES[reason] });
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const numeric = (audits, id) => (audits && audits[id] && isNumber(audits[id].numericValue) ? audits[id].numericValue : null);

// The useful part of an answer. null if the answer has no Lighthouse result.
function parseResult(body) {
  const lighthouse = body && body.lighthouseResult;
  if (!lighthouse || typeof lighthouse !== 'object' || !lighthouse.audits) return null;
  if (lighthouse.runtimeError && lighthouse.runtimeError.code && lighthouse.runtimeError.code !== 'NO_ERROR') return null;
  const lcpMs = numeric(lighthouse.audits, 'largest-contentful-paint');
  const cls = numeric(lighthouse.audits, 'cumulative-layout-shift');
  const bytes = numeric(lighthouse.audits, 'total-byte-weight');
  const field = body.loadingExperience && body.loadingExperience.metrics && body.loadingExperience.metrics.INTERACTION_TO_NEXT_PAINT;
  const fieldMs = field && isNumber(field.percentile) ? Math.round(field.percentile) : null;
  return {
    lighthouseVersion: typeof lighthouse.lighthouseVersion === 'string' ? lighthouse.lighthouseVersion.slice(0, 20) : '',
    fetchTime: typeof lighthouse.fetchTime === 'string' ? lighthouse.fetchTime.slice(0, 40) : '',
    lcpSeconds: lcpMs === null ? null : Math.round(lcpMs) / 1000,
    cls: cls === null ? null : Math.round(cls * 10000) / 10000,
    totalBytes: bytes === null ? null : Math.round(bytes),
    totalMegabytes: bytes === null ? null : Math.round(bytes / 1000) / 1000,
    fieldInpMs: fieldMs,
    fieldLevel: fieldMs === null ? null : body.loadingExperience.origin_fallback === true ? 'site' : 'page',
  };
}

// options: formFactor "mobile" (default) or "desktop"; apiKey (default CRUX_API_KEY); fetchFn / endpoint / timeoutMs for the tests.
// Returns { available: true, ...values } or { available: false, reason, message }.
async function fetchPsi(address, options = {}) {
  const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.CRUX_API_KEY || '').trim();
  const fetchFn = options.fetchFn || globalThis.fetch;
  let url;
  try {
    url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return unavailable('page-failed');
  } catch (err) {
    return unavailable('page-failed');
  }
  url.hash = '';
  const query = new URLSearchParams({ url: url.href, strategy: STRATEGIES[options.formFactor === 'desktop' ? 'desktop' : 'mobile'], category: 'performance' });
  if (apiKey) query.set('key', apiKey);

  let response;
  let text;
  try {
    response = await fetchFn(`${options.endpoint || PSI.endpoint}?${query.toString()}`, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(options.timeoutMs || PSI.timeoutMs),
    });
    text = await response.text();
  } catch (err) {
    return unavailable(err && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'timeout' : 'error');
  }
  let body = null;
  try {
    body = text.length <= PSI.maxBodyChars ? JSON.parse(text) : null;
  } catch (err) {
    body = null;
  }
  if (response.status === 429) return unavailable('limit');
  if (response.status === 401 || response.status === 403) return unavailable('key-refused');
  if (response.status === 400) {
    const details = JSON.stringify((body && body.error) || {});
    return unavailable(/api[_ ]key|not enabled|has not been used/i.test(details) ? 'key-refused' : 'page-failed');
  }
  if (!response.ok) return unavailable(response.status === 500 ? 'page-failed' : 'error');
  const data = parseResult(body);
  return data ? { available: true, formFactor: options.formFactor === 'desktop' ? 'desktop' : 'mobile', ...data } : unavailable('page-failed');
}

module.exports = { fetchPsi, parseResult, PSI, MESSAGES };
