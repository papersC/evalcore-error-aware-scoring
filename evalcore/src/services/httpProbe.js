// What a website does with a plain HTTP request (port 80). A website that cares about HTTPS sends such a request on to
// HTTPS. Only the answer line and the Location header are read (the body is never read), and the request is a normal GET.
//
// The redirects are followed by hand, but only while they stay on plain HTTP: the first HTTPS address ends the test (what the
// website does after that is the business of the HTTPS side). Safety is the same as in redirectChecker.js: safeLookup at the moment
// of connecting, numbers checked here, a time limit for every request and for the whole test.
const http = require('http');
const net = require('net');
const { safeLookup, isBlockedIp } = require('./ssrfGuard');
const { UserError } = require('./errors');
const { clean } = require('./tlsProbe');

const HTTP_PROBE = {
  requestTimeoutMs: 6000, // the most time for one request
  totalTimeoutMs: 15000, // the most time for the whole test
  maxHops: 4, // the most redirects that are followed while they stay on plain HTTP
};

const REDIRECT_CODES = [301, 302, 303, 307, 308];
const CLOSED_CODES = ['ECONNREFUSED', 'EHOSTUNREACH', 'ENETUNREACH', 'ECONNRESET'];

// One GET request: { status, location } or { error: code, blocked }.
function requestOnce(url, options) {
  const lookup = options.lookup || safeLookup;
  const isBlocked = options.isBlocked || isBlockedIp;
  return new Promise((resolve) => {
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isBlocked(host)) return resolve({ error: 'BLOCKED', blocked: true });
    let finished = false;
    const finish = (value) => {
      if (finished) return;
      finished = true;
      resolve(value);
    };
    let req;
    try {
      req = http.request(
        url,
        { method: 'GET', lookup, timeout: options.requestTimeoutMs || HTTP_PROBE.requestTimeoutMs, headers: { 'User-Agent': 'EvalCore-Scanner/1.0', Connection: 'close' } },
        (res) => {
          res.destroy(); // only the headers are needed
          finish({ status: res.statusCode, location: typeof res.headers.location === 'string' ? res.headers.location : '' });
        }
      );
    } catch (err) {
      return finish({ error: clean((err && err.code) || 'ERROR', 40) });
    }
    req.on('timeout', () => {
      req.destroy();
      finish({ error: 'TIMEOUT' });
    });
    req.on('error', (err) => finish({ error: err instanceof UserError ? 'BLOCKED' : clean((err && err.code) || 'ERROR', 40), blocked: err instanceof UserError }));
    req.end();
    return undefined;
  });
}

// Asks "http://host/" and follows the redirects while they stay on HTTP.
// Returns { kind, status, hops, finalUrl?, code? } with kind one of:
//   redirects-to-https   the website sends the visitor to an HTTPS address
//   serves-http          the website answers on plain HTTP without sending the visitor to HTTPS
//   redirects-to-http    the redirects stay on plain HTTP (or loop, or are too many)
//   not-listening        nothing answers on port 80 (the website cannot be reached without HTTPS)
//   unknown              no answer in time, or another network problem: it cannot be told
//   blocked              our own safety rules refused an address on the way
async function probeHttp(host, options = {}) {
  const limits = { ...HTTP_PROBE, ...options };
  const started = Date.now();
  let current;
  try {
    const bare = String(host).replace(/^\[|\]$/g, '');
    current = new URL(`http://${net.isIPv6(bare) ? `[${bare}]` : bare}${options.port ? `:${options.port}` : ''}/`);
  } catch (err) {
    return { kind: 'unknown', status: null, hops: 0, code: 'BAD_HOST' };
  }

  for (let hop = 0; hop <= limits.maxHops; hop += 1) {
    if (Date.now() - started > limits.totalTimeoutMs) return { kind: 'unknown', status: null, hops: hop, code: 'TIMEOUT' };
    // eslint-disable-next-line no-await-in-loop
    const answer = await requestOnce(current, limits);
    if (answer.blocked) return { kind: 'blocked', status: null, hops: hop, code: 'BLOCKED' };
    if (answer.error) {
      if (hop === 0 && CLOSED_CODES.includes(answer.error)) return { kind: 'not-listening', status: null, hops: 0, code: answer.error };
      return { kind: 'unknown', status: null, hops: hop, code: answer.error };
    }
    if (!REDIRECT_CODES.includes(answer.status) || !answer.location) {
      // Without a redirect, the page is served on plain HTTP. (After the first hop it is another address that stays on HTTP.)
      return { kind: hop === 0 ? 'serves-http' : 'redirects-to-http', status: answer.status, hops: hop, finalUrl: clean(current.href, 200) };
    }
    let next;
    try {
      next = new URL(answer.location, current);
    } catch (err) {
      return { kind: 'redirects-to-http', status: answer.status, hops: hop, code: 'BAD_LOCATION' };
    }
    if (next.protocol === 'https:') return { kind: 'redirects-to-https', status: answer.status, hops: hop + 1, finalUrl: clean(next.href, 200) };
    if (next.protocol !== 'http:') return { kind: 'redirects-to-http', status: answer.status, hops: hop + 1, code: 'OTHER_PROTOCOL' };
    current = next;
  }
  return { kind: 'redirects-to-http', status: null, hops: limits.maxHops + 1, code: 'TOO_MANY' };
}

module.exports = { probeHttp, requestOnce, HTTP_PROBE, REDIRECT_CODES };
