// The plain HTTP probe, tested against real HTTP servers on this computer.
const { probeHttp, HTTP_PROBE, REDIRECT_CODES } = require('../src/services/httpProbe');
const { localLookup, allowAll, startHttpServer, startTcpServer, freePort } = require('./helpers/tlsServers');

const servers = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});
const httpServer = async (handler) => {
  const server = await startHttpServer(handler);
  servers.push(server);
  return server;
};
const redirect = (location, status = 301) => (req, res) => {
  res.writeHead(status, { Location: location });
  res.end();
};
const probe = (server, extra = {}) => probeHttp('site.test', { port: server.port, lookup: localLookup, isBlocked: allowAll, ...extra });

describe('what a website does with a plain HTTP request', () => {
  test.each(REDIRECT_CODES)('a redirect (%i) to an HTTPS address: "redirects-to-https"', async (status) => {
    const server = await httpServer(redirect('https://site.test/home', status));
    expect(await probe(server)).toEqual({ kind: 'redirects-to-https', status, hops: 1, finalUrl: 'https://site.test/home' });
  });

  test('a relative address stays on HTTP, so it is not an HTTPS redirect', async () => {
    const server = await httpServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(301, { Location: '/next' });
        return res.end();
      }
      res.writeHead(200);
      return res.end('page');
    });
    expect(await probe(server)).toMatchObject({ kind: 'redirects-to-http', status: 200, hops: 1 });
  });

  test('the redirects that stay on HTTP are followed until the first HTTPS address', async () => {
    const server = await httpServer((req, res) => {
      if (req.url === '/') {
        res.writeHead(301, { Location: '/a' });
        return res.end();
      }
      if (req.url === '/a') {
        res.writeHead(302, { Location: '/b' });
        return res.end();
      }
      res.writeHead(301, { Location: 'https://site.test/final' });
      return res.end();
    });
    expect(await probe(server)).toMatchObject({ kind: 'redirects-to-https', hops: 3, finalUrl: 'https://site.test/final' });
  });

  test('a page that is served without a redirect: "serves-http"', async () => {
    const server = await httpServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      res.end('<h1>hello</h1>');
    });
    expect(await probe(server)).toMatchObject({ kind: 'serves-http', status: 200, hops: 0 });
  });

  test('an error page is also a page that is served: "serves-http"', async () => {
    const server = await httpServer((req, res) => {
      res.writeHead(403);
      res.end();
    });
    expect(await probe(server)).toMatchObject({ kind: 'serves-http', status: 403 });
  });

  test('a redirect without a Location is not a redirect', async () => {
    const server = await httpServer((req, res) => {
      res.writeHead(301);
      res.end();
    });
    expect(await probe(server)).toMatchObject({ kind: 'serves-http', status: 301 });
  });

  test('redirects that go round in a circle stop after the most hops: "redirects-to-http"', async () => {
    const loop = await httpServer((req, res) => {
      res.writeHead(302, { Location: `http://site.test:${loop.port}/again` });
      res.end();
    });
    const result = await probe(loop);
    expect(result).toMatchObject({ kind: 'redirects-to-http', code: 'TOO_MANY' });
    expect(loop.state.requests.length).toBe(HTTP_PROBE.maxHops + 1);
  });

  test('a redirect to another kind of address (not HTTP, not HTTPS) is "redirects-to-http"', async () => {
    const server = await httpServer(redirect('ftp://site.test/'));
    expect(await probe(server)).toMatchObject({ kind: 'redirects-to-http', code: 'OTHER_PROTOCOL' });
  });

  test('a Location that cannot be read is "redirects-to-http"', async () => {
    const server = await httpServer(redirect('http://[::1'));
    expect(await probe(server)).toMatchObject({ kind: 'redirects-to-http', code: 'BAD_LOCATION' });
  });

  test('the body is never read: a page with a huge body answers at once', async () => {
    const server = await httpServer((req, res) => {
      res.writeHead(200);
      const timer = setInterval(() => res.write('x'.repeat(65536)), 5);
      res.on('close', () => clearInterval(timer));
    });
    const started = Date.now();
    expect(await probe(server)).toMatchObject({ kind: 'serves-http' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('the request is a plain GET with a program name, and the connection is closed afterwards', async () => {
    const server = await httpServer(redirect('https://site.test/'));
    await probe(server);
    expect(server.state.requests).toHaveLength(1);
    expect(server.state.requests[0]).toMatchObject({ url: '/' });
    expect(server.state.requests[0].headers['user-agent']).toBe('EvalCore-Scanner/1.0');
    expect(server.state.requests[0].headers.host).toBe(`site.test:${server.port}`);
    expect(server.state.requests[0].headers.cookie).toBeUndefined();
    expect(server.state.requests[0].headers.authorization).toBeUndefined();
  });
});

describe('a website that does not answer', () => {
  test('a closed port: "not-listening"', async () => {
    const port = await freePort();
    expect(await probeHttp('site.test', { port, lookup: localLookup, isBlocked: allowAll })).toMatchObject({ kind: 'not-listening', code: 'ECONNREFUSED' });
  });

  test('no answer in time: "unknown"', async () => {
    const silent = await startTcpServer(() => {});
    servers.push(silent);
    const started = Date.now();
    const result = await probeHttp('site.test', { port: silent.port, lookup: localLookup, isBlocked: allowAll, requestTimeoutMs: 300 });
    expect(result).toMatchObject({ kind: 'unknown', code: 'TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(2000);
  });

  test('a closed port after the first redirect is not "not-listening", it is "unknown"', async () => {
    const closed = await freePort();
    const server = await httpServer(redirect(`http://site.test:${closed}/`));
    expect(await probe(server)).toMatchObject({ kind: 'unknown', hops: 1 });
  });

  test('a name that cannot be found: "unknown"', async () => {
    const lookup = (host, options, callback) => callback(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }));
    expect(await probeHttp('nothing.test', { port: 1, lookup, isBlocked: allowAll })).toMatchObject({ kind: 'unknown', code: 'ENOTFOUND' });
  });

  test('the whole test has a time limit', async () => {
    let n = 0;
    const slow = await httpServer((req, res) => {
      n += 1;
      setTimeout(() => {
        res.writeHead(302, { Location: `http://site.test:${slow.port}/${n}` });
        res.end();
      }, 150);
    });
    const result = await probeHttp('site.test', { port: slow.port, lookup: localLookup, isBlocked: allowAll, totalTimeoutMs: 400 });
    expect(result).toMatchObject({ kind: 'unknown', code: 'TIMEOUT' });
    expect(n).toBeLessThan(HTTP_PROBE.maxHops + 1);
  });

  test('a host name that is not an address gives "unknown"', async () => {
    expect(await probeHttp('bad host', { port: 80, lookup: localLookup, isBlocked: allowAll })).toMatchObject({ kind: 'unknown', code: 'BAD_HOST' });
  });
});

describe('safety', () => {
  test('an address that is a number and is not allowed is refused, and no request is made', async () => {
    const server = await httpServer((req, res) => res.end('x'));
    expect(await probeHttp('127.0.0.1', { port: server.port })).toMatchObject({ kind: 'blocked', code: 'BLOCKED' });
    expect(server.state.requests).toHaveLength(0);
  });

  test.each(['10.0.0.1', '169.254.169.254', '[::1]'])('%s is refused', async (address) => {
    expect((await probeHttp(address, { port: 1 })).kind).toBe('blocked');
  });

  test('a name that points to an internal address is refused by the safe lookup', async () => {
    const server = await httpServer((req, res) => res.end('x'));
    expect(await probeHttp('localhost', { port: server.port })).toMatchObject({ kind: 'blocked' });
    expect(server.state.requests).toHaveLength(0);
  });

  test('a redirect to an internal address (a number) is refused on the way, and the internal server is never asked', async () => {
    const internal = await httpServer((req, res) => res.end('secret'));
    const server = await httpServer(redirect(`http://127.0.0.1:${internal.port}/`));
    // the first address is a name (allowed here), the second one is the number 127.0.0.1, which the check refuses
    const result = await probeHttp('site.test', { port: server.port, lookup: localLookup, isBlocked: (ip) => ip === '127.0.0.1' });
    expect(result).toMatchObject({ kind: 'blocked', hops: 1 });
    expect(internal.state.requests).toHaveLength(0);
  });

  test('the limits are small', () => {
    expect(HTTP_PROBE.requestTimeoutMs).toBeLessThanOrEqual(10 * 1000);
    expect(HTTP_PROBE.totalTimeoutMs).toBeLessThanOrEqual(20 * 1000);
    expect(HTTP_PROBE.maxHops).toBeLessThanOrEqual(5);
  });
});
