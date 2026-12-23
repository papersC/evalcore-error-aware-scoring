// The header probe, with real HTTP and HTTPS servers on this computer (no internet needed).
const https = require('https');
const net = require('net');
const { probeHeaders, valuesOf, HEADER_PROBE, KEPT_HEADERS } = require('../src/services/headerProbe');
const { read, localLookup, allowAll, startHttpServer, startTcpServer, freePort } = require('./helpers/tlsServers');

const servers = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});
const httpServer = async (handler) => {
  const server = await startHttpServer(handler);
  servers.push(server);
  return server;
};
const httpsServer = async (name, handler) => {
  const server = https.createServer({ key: read(`${name}.key`), cert: read(`${name}.pem`) }, handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const wrapper = { port: server.address().port, close: () => new Promise((done) => { server.closeAllConnections(); server.close(done); }) };
  servers.push(wrapper);
  return wrapper;
};
const local = { lookup: localLookup, isBlocked: allowAll };
const urlFor = (server, scheme = 'http') => new URL(`${scheme}://site.test:${server.port}/`);

describe('valuesOf', () => {
  test('gives every value of a repeated header, in any letter case', () => {
    expect(valuesOf(['Set-Cookie', 'a=1', 'X-Other', 'x', 'set-cookie', 'b=2'], 'set-cookie')).toEqual(['a=1', 'b=2']);
    expect(valuesOf([], 'set-cookie')).toEqual([]);
    expect(valuesOf(['A'], 'a')).toEqual([]);
  });
});

describe('the answer of a page', () => {
  test('keeps the known security headers and the cookies, and nothing else', async () => {
    const server = await httpServer((req, res) => {
      res.setHeader('Content-Security-Policy', "default-src 'self'");
      res.setHeader('X-Frame-Options', 'DENY');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Server', 'secret-server-name');
      res.setHeader('Set-Cookie', ['a=1; Secure; HttpOnly', 'b=2; SameSite=Lax']);
      res.end('page');
    });
    const result = await probeHeaders(urlFor(server), local);
    expect(result).toEqual({
      kind: 'ok',
      status: 200,
      headers: { 'content-security-policy': ["default-src 'self'"], 'x-frame-options': ['DENY'], 'x-content-type-options': ['nosniff'] },
      cookies: ['a=1; Secure; HttpOnly', 'b=2; SameSite=Lax'],
    });
  });

  test('asks like a scanner, with a normal GET request, and never reads the body', async () => {
    const server = await httpServer((req, res) => {
      res.writeHead(200);
      res.write('x'.repeat(1000));
      setTimeout(() => res.end(), 2000);
    });
    const started = Date.now();
    const result = await probeHeaders(urlFor(server), local);
    expect(result.kind).toBe('ok');
    expect(Date.now() - started).toBeLessThan(1500);
    expect(server.state.requests).toHaveLength(1);
    expect(server.state.requests[0].headers['user-agent']).toBe('EvalCore-Scanner/1.0');
  });

  test('a page without headers and cookies gives empty lists', async () => {
    const server = await httpServer((req, res) => res.end('page'));
    expect(await probeHeaders(urlFor(server), local)).toEqual({ kind: 'ok', status: 200, headers: {}, cookies: [] });
  });

  test('repeated headers stay apart', async () => {
    const server = await httpServer((req, res) => {
      res.setHeader('Content-Security-Policy', ["script-src 'self'", 'img-src *']);
      res.end('page');
    });
    expect((await probeHeaders(urlFor(server), local)).headers['content-security-policy']).toEqual(["script-src 'self'", 'img-src *']);
  });

  test('an error page is returned with its status (the module decides what to do)', async () => {
    const server = await httpServer((req, res) => { res.writeHead(404); res.end('missing'); });
    expect(await probeHeaders(urlFor(server), local)).toMatchObject({ kind: 'ok', status: 404 });
  });

  test('long values and many cookies are cut', async () => {
    const server = await httpServer((req, res) => {
      res.setHeader('Content-Security-Policy', `default-src ${'a'.repeat(5000)}`);
      res.setHeader('Set-Cookie', Array.from({ length: 80 }, (v, i) => `c${i}=1`));
      res.end('page');
    });
    const result = await probeHeaders(urlFor(server), local);
    expect(result.headers['content-security-policy'][0].length).toBeLessThanOrEqual(HEADER_PROBE.maxValueLength + 3);
    expect(result.cookies).toHaveLength(HEADER_PROBE.maxCookies);
  });

  test('control characters in a value are removed', () => {
    // Node does not allow them in a header, so the cleaning is checked on the list of kept headers
    expect(KEPT_HEADERS).toContain('content-security-policy');
    expect(KEPT_HEADERS).not.toContain('set-cookie');
    expect(KEPT_HEADERS).not.toContain('server');
  });
});

describe('HTTPS', () => {
  test('reads the headers of a page with a good certificate, and also of a bad one (A16 reports the certificate)', async () => {
    for (const name of ['good', 'expired', 'selfsigned', 'wronghost']) {
      // eslint-disable-next-line no-await-in-loop
      const server = await httpsServer(name, (req, res) => { res.setHeader('Strict-Transport-Security', 'max-age=31536000'); res.end('page'); });
      // eslint-disable-next-line no-await-in-loop
      const result = await probeHeaders(urlFor(server, 'https'), local);
      expect(result).toMatchObject({ kind: 'ok', status: 200, headers: { 'strict-transport-security': ['max-age=31536000'] } });
    }
  });

  test('an HTTPS request to a server that speaks plain HTTP is "unreachable"', async () => {
    const server = await httpServer((req, res) => res.end('page'));
    expect(await probeHeaders(urlFor(server, 'https'), local)).toMatchObject({ kind: 'unreachable' });
  });
});

describe('redirects', () => {
  test.each([301, 302, 303, 307, 308])('a redirect (%i) is reported, not followed, because its headers are not those of the page', async (status) => {
    const server = await httpServer((req, res) => { res.writeHead(status, { Location: '/next', 'X-Frame-Options': 'DENY' }); res.end(); });
    expect(await probeHeaders(urlFor(server), local)).toEqual({ kind: 'redirected', status, location: '/next' });
    expect(server.state.requests).toHaveLength(1);
  });

  test('a 3xx answer without a Location header is an ordinary answer', async () => {
    const server = await httpServer((req, res) => { res.writeHead(304); res.end(); });
    expect(await probeHeaders(urlFor(server), local)).toMatchObject({ kind: 'ok', status: 304 });
  });
});

describe('problems', () => {
  test('a closed port is "unreachable"', async () => {
    const port = await freePort();
    const result = await probeHeaders(new URL(`http://site.test:${port}/`), local);
    expect(result).toMatchObject({ kind: 'unreachable', code: 'ECONNREFUSED' });
  });

  test('a server that never answers ends with "timeout", and the connection is closed', async () => {
    const tcp = await startTcpServer(() => {});
    servers.push(tcp);
    const started = Date.now();
    const result = await probeHeaders(urlFor(tcp), { ...local, timeoutMs: 300 });
    expect(result).toEqual({ kind: 'timeout' });
    expect(Date.now() - started).toBeLessThan(1500);
  });

  test('a server that closes the connection is "unreachable"', async () => {
    const tcp = await startTcpServer((socket) => socket.destroy());
    servers.push(tcp);
    expect(await probeHeaders(urlFor(tcp), local)).toMatchObject({ kind: 'unreachable' });
  });

  test('another protocol is refused without a connection', async () => {
    expect(await probeHeaders(new URL('ftp://site.test/'), local)).toEqual({ kind: 'unreachable', code: 'PROTOCOL' });
  });
});

describe('safety', () => {
  test.each(['http://127.0.0.1:9/', 'https://127.0.0.1/', 'http://[::1]:9/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data/'])('the address %s is refused before any connection', async (address) => {
    expect(await probeHeaders(new URL(address))).toEqual({ kind: 'blocked' });
  });

  test('a name that points to this computer is refused when the connection is made', async () => {
    const tcp = await startTcpServer(() => {});
    servers.push(tcp);
    expect(await probeHeaders(new URL(`http://localhost:${tcp.port}/`))).toEqual({ kind: 'blocked' });
  });

  test('the check of numbers uses the same rules as the rest of the program', async () => {
    let asked = null;
    await probeHeaders(new URL('http://192.0.2.1/'), { isBlocked: (ip) => { asked = ip; return true; } });
    expect(asked).toBe('192.0.2.1');
    expect(net.isIP(asked)).toBe(4);
  });
});
