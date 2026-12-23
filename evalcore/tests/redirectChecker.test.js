const net = require('net');
const { followRedirects, defaultRequest, MAX_REDIRECTS } = require('../src/services/redirectChecker');
const { validateUrlFormat } = require('../src/services/urlValidator');
const { UserError } = require('../src/services/errors');

// A fake lookup, so these tests do not need the internet.
function fakeLookup(map) {
  return async (host) => {
    if (net.isIP(host)) {
      return [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
    }
    if (map[host]) {
      return [{ address: map[host], family: 4 }];
    }
    throw new Error('ENOTFOUND');
  };
}

// A fake request that returns the answers we prepared, and remembers what was asked.
function fakeRequests(responses) {
  const calls = [];
  const fn = async (url) => {
    calls.push(url.href);
    const response = responses[url.href];
    if (!response) throw new Error('Unexpected request to ' + url.href);
    return response;
  };
  fn.calls = calls;
  return fn;
}

const start = (text) => validateUrlFormat(text).url;

const lookupFn = fakeLookup({
  'example.com': '93.184.216.34',
  'www.example.com': '93.184.216.35',
  'evil.test': '93.184.216.40',
  'sneaky.test': '10.0.0.5',
});

describe('followRedirects', () => {
  test('returns the same address when there is no redirect', async () => {
    const requestFn = fakeRequests({ 'https://example.com/': { status: 200 } });
    const result = await followRedirects(start('example.com'), { requestFn, lookupFn });
    expect(result.href).toBe('https://example.com/');
  });

  test('follows a redirect to another public address', async () => {
    const requestFn = fakeRequests({
      'https://example.com/': { status: 301, location: 'https://www.example.com/' },
      'https://www.example.com/': { status: 200 },
    });
    const result = await followRedirects(start('example.com'), { requestFn, lookupFn });
    expect(result.href).toBe('https://www.example.com/');
  });

  test('follows a relative redirect', async () => {
    const requestFn = fakeRequests({
      'https://example.com/': { status: 302, location: '/home' },
      'https://example.com/home': { status: 200 },
    });
    const result = await followRedirects(start('example.com'), { requestFn, lookupFn });
    expect(result.href).toBe('https://example.com/home');
  });

  test('refuses a redirect to the cloud metadata address', async () => {
    const requestFn = fakeRequests({
      'https://evil.test/': { status: 302, location: 'http://169.254.169.254/latest/meta-data/' },
    });
    await expect(
      followRedirects(start('https://evil.test'), { requestFn, lookupFn })
    ).rejects.toThrow('This address is not allowed.');
    // The internal address must never be requested.
    expect(requestFn.calls).toEqual(['https://evil.test/']);
  });

  test('refuses a redirect to a name that points to a private address', async () => {
    const requestFn = fakeRequests({
      'https://evil.test/': { status: 302, location: 'https://sneaky.test/' },
    });
    await expect(
      followRedirects(start('https://evil.test'), { requestFn, lookupFn })
    ).rejects.toThrow('This address is not allowed.');
    expect(requestFn.calls).toEqual(['https://evil.test/']);
  });

  test('refuses a redirect to a different type of address', async () => {
    const requestFn = fakeRequests({
      'https://evil.test/': { status: 302, location: 'ftp://example.com/file' },
    });
    await expect(
      followRedirects(start('https://evil.test'), { requestFn, lookupFn })
    ).rejects.toThrow('The website redirects to an address that is not allowed.');
  });

  test('stops after too many redirects', async () => {
    const requestFn = fakeRequests({
      'https://example.com/': { status: 302, location: 'https://example.com/' },
    });
    await expect(
      followRedirects(start('example.com'), { requestFn, lookupFn })
    ).rejects.toThrow('The website redirects too many times.');
    expect(requestFn.calls.length).toBe(MAX_REDIRECTS + 1);
  });

  test('gives a safe message when the website cannot be reached', async () => {
    const requestFn = async () => {
      throw new Error('connect ECONNREFUSED 93.184.216.34:443');
    };
    const promise = followRedirects(start('example.com'), { requestFn, lookupFn });
    await expect(promise).rejects.toThrow('We could not reach this website.');
    await expect(promise).rejects.toBeInstanceOf(UserError);
  });

  test('refuses a starting address that is internal, without sending any request', async () => {
    const requestFn = fakeRequests({});
    await expect(
      followRedirects(start('http://127.0.0.1'), { requestFn, lookupFn })
    ).rejects.toThrow('This address is not allowed.');
    expect(requestFn.calls).toEqual([]);
  });
});

// The real request function. These tests need no internet, because the
// connection is refused before anything is sent.
describe('defaultRequest', () => {
  test('refuses an internal IP address without connecting', async () => {
    await expect(defaultRequest(new URL('http://127.0.0.1:9/'))).rejects.toThrow(
      'This address is not allowed.'
    );
  });

  test('refuses a name that points to our own computer, checked at connect time', async () => {
    await expect(defaultRequest(new URL('http://localhost:9/'))).rejects.toThrow(
      'This address is not allowed.'
    );
  });
});

// A website with a bad certificate is still followed (the Security module reports the problem).
describe('defaultRequest with a bad certificate', () => {
  const https = require('https');
  const { read, localLookup } = require('./helpers/tlsServers');
  const servers = [];
  afterAll(() => Promise.all(servers.map((server) => new Promise((done) => { server.closeAllConnections(); server.close(done); }))));
  const start = async (name, handler) => {
    const server = https.createServer({ key: read(`${name}.key`), cert: read(`${name}.pem`) }, handler);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    servers.push(server);
    return server.address().port;
  };
  const lookup = (host, options, callback) => localLookup(host, options, callback);

  test.each(['expired', 'selfsigned', 'wronghost', 'notyet'])('reads the answer of a website with a %s certificate', async (name) => {
    const port = await start(name, (req, res) => { res.writeHead(301, { Location: '/next' }); res.end(); });
    await expect(defaultRequest(new URL(`https://site.test:${port}/`), lookup)).resolves.toEqual({ status: 301, location: '/next' });
  });

  test('still refuses an internal address first', async () => {
    await expect(defaultRequest(new URL('https://127.0.0.1:9/'))).rejects.toThrow('This address is not allowed.');
  });
});
