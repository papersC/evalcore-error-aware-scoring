// Reads the answer headers of the page that is scanned, for the security headers (A17) and the cookies (A19).
// One GET request to the final address. Only the status and the headers are read: the body is never read, and the connection is
// closed at once. A bad certificate does not stop the request (A16 reports it), as in redirectChecker.js, because no cookie or
// login data is sent. Safety is the same as everywhere: safeLookup at the moment of connecting, numbers checked here, a time limit.
const http = require('http');
const https = require('https');
const net = require('net');
const { safeLookup, isBlockedIp } = require('./ssrfGuard');
const { UserError } = require('./errors');
const { clean } = require('./tlsProbe');

const HEADER_PROBE = {
  timeoutMs: 10000, // the most time for the whole request
  maxValueLength: 2000, // a header value is cut to this length
  maxCookies: 50, // the most cookies that are kept
};

// The headers that are kept (lower case). All other headers are ignored.
const KEPT_HEADERS = [
  'content-security-policy',
  'content-security-policy-report-only',
  'x-frame-options',
  'strict-transport-security',
  'x-content-type-options',
  'referrer-policy',
  'permissions-policy',
];

// All values of one header. Node joins repeated headers; rawHeaders keeps them apart ([name, value, name, value, ...]).
function valuesOf(rawHeaders, name) {
  const values = [];
  for (let i = 0; i + 1 < rawHeaders.length; i += 2) {
    if (String(rawHeaders[i]).toLowerCase() === name) values.push(String(rawHeaders[i + 1]));
  }
  return values;
}

// Asks for the page and returns one of:
//   { kind: 'ok', status, headers: { name: [values] }, cookies: [raw Set-Cookie texts] }
//   { kind: 'redirected', status, location }   the page itself redirects (its headers are not the headers of the final page)
//   { kind: 'blocked' }                         our own safety rules refused the address
//   { kind: 'timeout' } or { kind: 'unreachable', code }
function probeHeaders(url, options = {}) {
  const limits = { ...HEADER_PROBE, ...options };
  const lookup = options.lookup || safeLookup;
  const isBlocked = options.isBlocked || isBlockedIp;
  return new Promise((resolve) => {
    let finished = false;
    let req;
    let timer;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (req) req.destroy();
      resolve(value);
    };
    try {
      const host = url.hostname.replace(/^\[|\]$/g, '');
      if (net.isIP(host) && isBlocked(host)) return finish({ kind: 'blocked' });
      if (url.protocol !== 'https:' && url.protocol !== 'http:') return finish({ kind: 'unreachable', code: 'PROTOCOL' });
      const client = url.protocol === 'https:' ? https : http;
      timer = setTimeout(() => finish({ kind: 'timeout' }), limits.timeoutMs);
      req = client.request(
        url,
        { method: 'GET', lookup, rejectUnauthorized: false, headers: { 'User-Agent': 'EvalCore-Scanner/1.0', Accept: 'text/html,*/*;q=0.8', Connection: 'close' } },
        (res) => {
          const raw = res.rawHeaders || [];
          const headers = {};
          for (const name of KEPT_HEADERS) {
            const values = valuesOf(raw, name);
            if (values.length > 0) headers[name] = values.map((value) => clean(value, limits.maxValueLength));
          }
          const cookies = valuesOf(raw, 'set-cookie').slice(0, limits.maxCookies).map((value) => clean(value, limits.maxValueLength));
          const status = res.statusCode;
          const location = typeof res.headers.location === 'string' ? clean(res.headers.location, 200) : '';
          if ([301, 302, 303, 307, 308].includes(status) && location) return finish({ kind: 'redirected', status, location });
          return finish({ kind: 'ok', status, headers, cookies });
        }
      );
      req.on('error', (err) => finish(err instanceof UserError ? { kind: 'blocked' } : { kind: 'unreachable', code: clean((err && err.code) || 'ERROR', 40) }));
      req.end();
    } catch (err) {
      finish({ kind: 'unreachable', code: clean((err && err.code) || 'ERROR', 40) });
    }
    return undefined;
  });
}

module.exports = { probeHeaders, valuesOf, HEADER_PROBE, KEPT_HEADERS };
