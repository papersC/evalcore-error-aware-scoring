// The real visitor data of Google (Chrome UX Report, "CrUX") for the INP of a page.
//
// Lab tests (Lighthouse, our own INP test) show what ONE simulated visitor would see. CrUX shows what real visitors of
// Chrome saw in the last 28 days. For A13 the real value is the better one, so it is asked for first. Our lab value
// stays in the result as the second number (and as the fallback when Google has no data).
//
// How it works: one call to the Chrome UX Report API (free, 150 calls per minute for each Google project).
//   1. Ask for the page itself (the "url" level).
//   2. If Google has no data for that page (too few visitors), ask for the whole site (the "origin" level).
//   3. If there is still no data, or no key, or any problem: say why. Nothing here ever throws.
//
// The key (CRUX_API_KEY in the .env file) is a secret. It is only sent to Google, and it is never part of a message.
const CRUX = {
  endpoint: 'https://chromeuxreport.googleapis.com/v1/records:queryRecord',
  metric: 'interaction_to_next_paint',
  timeoutMs: 7000, // for each call (a page and then a site call: 14 s at the most)
  maxBodyChars: 200000,
};

const FORM_FACTORS = { mobile: 'PHONE', desktop: 'DESKTOP' };

// Safe texts. Nothing from Google or from the network is copied into a message.
const MESSAGES = {
  'no-key': 'No Google key is set (CRUX_API_KEY), so the real visitor data was not asked for.',
  'no-data': 'Google has no real visitor data for the INP of this page or site (too few visitors).',
  'key-refused': 'Google refused the key. Check that the Chrome UX Report API is enabled for it.',
  limit: 'Google refused the request because the limit of calls was reached. Try again later.',
  timeout: 'Google did not answer in time, so the real visitor data could not be fetched.',
  error: 'The real visitor data could not be fetched.',
};

const unavailable = (reason, extra = {}) => ({ available: false, reason, message: MESSAGES[reason], ...extra });

// Whole number or null. The API gives a number for the INP; a text with a number is accepted too.
function toNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const number = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(number) ? number : null;
}

const density = (bin) => {
  const value = toNumber(bin && bin.density);
  return value === null || value < 0 || value > 1.0001 ? null : Math.min(value, 1);
};

function dateText(date) {
  if (!date || !Number.isInteger(date.year) || !Number.isInteger(date.month) || !Number.isInteger(date.day)) return null;
  if (date.month < 1 || date.month > 12 || date.day < 1 || date.day > 31) return null;
  return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`;
}

// The useful part of an answer of the API, or null if the answer has no usable INP.
function parseRecord(body) {
  const record = body && body.record;
  const metric = record && record.metrics && record.metrics[CRUX.metric];
  const p75 = toNumber(metric && metric.percentiles && metric.percentiles.p75);
  if (p75 === null || p75 < 0) return null;
  const bins = Array.isArray(metric.histogram) ? metric.histogram : [];
  const period = record.collectionPeriod || {};
  return {
    p75Ms: Math.round(p75),
    good: density(bins[0]),
    needsImprovement: density(bins[1]),
    poor: density(bins[2]),
    periodFirst: dateText(period.firstDate),
    periodLast: dateText(period.lastDate),
  };
}

// One call. Returns { status: 'ok', data } | { status: 'none' } (404: no data) | { status: 'fail', reason }.
async function query(target, { apiKey, fetchFn, endpoint, timeoutMs }) {
  let response;
  let text;
  try {
    response = await fetchFn(`${endpoint}?key=${encodeURIComponent(apiKey)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ ...target.body, metrics: [CRUX.metric] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    text = await response.text();
  } catch (err) {
    return { status: 'fail', reason: err && (err.name === 'TimeoutError' || err.name === 'AbortError') ? 'timeout' : 'error' };
  }
  if (response.status === 404) return { status: 'none' };
  let body = null;
  try {
    body = text.length <= CRUX.maxBodyChars ? JSON.parse(text) : null;
  } catch (err) {
    body = null;
  }
  if (response.status === 429) return { status: 'fail', reason: 'limit' };
  if (response.status === 401 || response.status === 403) return { status: 'fail', reason: 'key-refused' };
  if (response.status === 400) {
    // Google answers 400 for a key that is not valid ("API key not valid"). Any other 400 is a problem of the request.
    const details = JSON.stringify((body && body.error) || {});
    return { status: 'fail', reason: /api[_ ]key/i.test(details) ? 'key-refused' : 'error' };
  }
  if (!response.ok) return { status: 'fail', reason: 'error' };
  const data = parseRecord(body);
  return data ? { status: 'ok', data } : { status: 'none' };
}

// Asks for the real visitor INP of an address.
//   options.formFactor   "mobile" (PHONE, default) or "desktop" (DESKTOP): the same setting as the lab test
//   options.apiKey       the Google key (default: CRUX_API_KEY from the environment)
//   options.fetchFn / endpoint / timeoutMs   replacements, only for the tests
// Returns { available: true, level: 'page' | 'site', formFactor, p75Ms, good, needsImprovement, poor, periodFirst, periodLast }
// or { available: false, reason, message }.
async function fetchFieldInp(address, options = {}) {
  const apiKey = (options.apiKey !== undefined ? options.apiKey : process.env.CRUX_API_KEY || '').trim();
  if (!apiKey) return unavailable('no-key');
  const formFactor = FORM_FACTORS[options.formFactor === 'desktop' ? 'desktop' : 'mobile'];
  const settings = {
    apiKey,
    fetchFn: options.fetchFn || globalThis.fetch,
    endpoint: options.endpoint || CRUX.endpoint,
    timeoutMs: options.timeoutMs || CRUX.timeoutMs,
  };

  let url;
  try {
    url = new URL(address);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return unavailable('no-data');
  } catch (err) {
    return unavailable('no-data');
  }
  url.hash = '';
  const levels = [
    { level: 'page', body: { url: url.href, formFactor } },
    { level: 'site', body: { origin: url.origin, formFactor } },
  ];
  for (const target of levels) {
    const outcome = await query(target, settings);
    if (outcome.status === 'ok') return { available: true, level: target.level, formFactor, ...outcome.data };
    if (outcome.status === 'fail') return unavailable(outcome.reason);
  }
  return unavailable('no-data');
}

module.exports = { fetchFieldInp, parseRecord, CRUX, MESSAGES, FORM_FACTORS };
