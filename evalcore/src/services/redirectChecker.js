const http = require('http');
const https = require('https');
const net = require('net');
const { validateUrlFormat } = require('./urlValidator');
const { assertPublicHost, safeLookup, isBlockedIp } = require('./ssrfGuard');
const { UserError } = require('./errors');

const MAX_REDIRECTS = 5;
const REQUEST_TIMEOUT_MS = 8000;
const REDIRECT_CODES = [301, 302, 303, 307, 308];

// Sends one GET request and returns only the status code and the Location header.
// It does not download the page body.
function defaultRequest(url, lookup = safeLookup) {
  return new Promise((resolve, reject) => {
    // Node does not use our safe lookup when the address is already a number,
    // so a number such as 127.0.0.1 is checked here.
    const host = url.hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(host) && isBlockedIp(host)) {
      return reject(new UserError('This address is not allowed.'));
    }

    const client = url.protocol === 'https:' ? https : http;

    const req = client.request(
      url,
      {
        method: 'GET',
        lookup,
        timeout: REQUEST_TIMEOUT_MS,
        // A website with a bad certificate (expired, self-signed, wrong name) must still be scanned: the Security module
        // reports the problem. This request only reads the status and the Location header, sends no cookies or login data,
        // and every address it leads to is checked again, so the certificate is not needed here.
        rejectUnauthorized: false,
        headers: { 'User-Agent': 'EvalCore-Scanner/1.0' },
      },
      (res) => {
        res.destroy(); // We only need the headers.
        resolve({ status: res.statusCode, location: res.headers.location });
      }
    );

    req.on('timeout', () => req.destroy(new Error('Request timed out')));
    req.on('error', reject);
    req.end();
  });
}

// Follows the redirects of a website one by one.
// Every address in the chain is checked again, so a safe address cannot
// redirect us to an internal one. Returns the final URL object.
async function followRedirects(startUrl, { requestFn = defaultRequest, lookupFn } = {}) {
  let current = startUrl;

  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    await assertPublicHost(current.hostname, lookupFn);

    let response;
    try {
      response = await requestFn(current);
    } catch (err) {
      if (err instanceof UserError) throw err;
      throw new UserError('We could not reach this website.');
    }

    if (!REDIRECT_CODES.includes(response.status) || !response.location) {
      return current; // No more redirects.
    }

    let next;
    try {
      // The Location header can be a relative path, so we build it from the current URL.
      next = validateUrlFormat(new URL(response.location, current).href);
    } catch (err) {
      throw new UserError('The website redirects to an address that is not allowed.');
    }
    if (!next.ok) {
      throw new UserError('The website redirects to an address that is not allowed.');
    }
    current = next.url;
  }

  throw new UserError('The website redirects too many times.');
}

module.exports = { followRedirects, defaultRequest, MAX_REDIRECTS };
