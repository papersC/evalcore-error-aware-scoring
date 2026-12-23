const dns = require('dns');
const http = require('http');
const net = require('net');
const { createSafeProxy } = require('../src/browser/safeProxy');

// ---------------------------------------------------------------------------------------
// Helpers: a small web server that records what it receives, and two ways to talk to the
// proxy like Chrome does (a plain request, and a CONNECT tunnel).
// ---------------------------------------------------------------------------------------
async function startOrigin(handler) {
  const received = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    received.push({ method: req.method, url: req.url, headers: req.headers });
    handler(req, res);
  });
  server.on('connection', (socket) => {
    received.push({ connection: true });
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    received,
    requests: () => received.filter((r) => r.method),
    connections: () => received.filter((r) => r.connection),
    close: () => {
      sockets.forEach((s) => s.destroy());
      return new Promise((resolve) => server.close(resolve));
    },
  };
}

// A plain request through the proxy: the path is the complete address, as Chrome sends it.
function viaProxy(proxy, absoluteUrl, { method = 'GET', headers = {}, body } = {}) {
  const hostHeader = /^[a-z]+:\/\//.test(absoluteUrl) ? { Host: new URL(absoluteUrl).host } : {};
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: proxy.host, port: proxy.port, method, path: absoluteUrl, headers: { ...hostHeader, ...headers } },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString() }));
        res.on('error', reject);
        res.on('aborted', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString(), aborted: true }));
      }
    );
    req.on('error', (err) => resolve({ error: err.code || err.message }));
    if (body) req.write(body);
    req.end();
  });
}

// A CONNECT request. Resolves with the status line and the socket (still open on success).
function connectViaProxy(proxy, target) {
  return new Promise((resolve) => {
    const req = http.request({ host: proxy.host, port: proxy.port, method: 'CONNECT', path: target });
    req.on('connect', (res, socket) => resolve({ status: res.statusCode, socket }));
    req.on('response', (res) => {
      res.resume();
      resolve({ status: res.statusCode });
    });
    req.on('error', (err) => resolve({ error: err.code || err.message }));
    req.end();
  });
}

// Permissive options: only for the tests, so the proxy can reach the local test server.
const plainLookup = (hostname, options, callback) => dns.lookup(hostname, options, callback);
const permissive = (origin, extra = {}) => ({
  lookup: plainLookup,
  isBlocked: () => false,
  allowedPorts: [origin.port],
  ...extra,
});

let proxy;
let proxies;
let origins;
async function newProxy(options) {
  const instance = createSafeProxy(options);
  const address = await instance.start();
  proxies.push(instance);
  return { ...address, instance };
}
async function newOrigin(handler = (req, res) => res.end('hello')) {
  const origin = await startOrigin(handler);
  origins.push(origin);
  return origin;
}

beforeEach(() => {
  proxies = [];
  origins = [];
});
afterEach(async () => {
  await Promise.all(proxies.map((p) => p.stop()));
  await Promise.all(origins.map((o) => o.close()));
});

// ---------------------------------------------------------------------------------------
describe('the proxy with the real safety rules (nothing internal is reachable)', () => {
  test.each([
    ['the cloud metadata address', 'http://169.254.169.254/latest/meta-data/'],
    ['a private address (10.x)', 'http://10.0.0.1/'],
    ['a private address (172.16.x)', 'http://172.16.0.1/'],
    ['a private address (192.168.x)', 'http://192.168.1.1/'],
    ['the IPv6 loopback address', 'http://[::1]/'],
    ['an IPv4 loopback address written inside IPv6', 'http://[::ffff:127.0.0.1]/'],
    ['"this network" (0.0.0.0)', 'http://0.0.0.0/'],
  ])('a plain request to %s is refused (403)', async (label, url) => {
    proxy = await newProxy();
    const answer = await viaProxy(proxy, url);
    expect(answer.status).toBe(403);
    expect(answer.headers['x-evalcore-blocked']).toBe('1'); // marked, so it is not mistaken for the website's own 403
    expect(proxy.instance.stats().blocked[0].reason).toBe('address');
  });

  test.each([
    ['the cloud metadata address', '169.254.169.254:443'],
    ['a private address', '10.0.0.1:443'],
    ['the IPv6 loopback address', '[::1]:443'],
  ])('a tunnel (CONNECT) to %s is refused (403)', async (label, target) => {
    proxy = await newProxy();
    const answer = await connectViaProxy(proxy, target);
    expect(answer.status).toBe(403);
  });

  test('a local web server is not reachable by its number, even if its port is allowed', async () => {
    const origin = await newOrigin();
    proxy = await newProxy({ allowedPorts: [origin.port] });
    expect((await viaProxy(proxy, `http://127.0.0.1:${origin.port}/secret`)).status).toBe(403);
    expect((await connectViaProxy(proxy, `127.0.0.1:${origin.port}`)).status).toBe(403);
    expect(origin.connections()).toHaveLength(0); // the server was never even contacted
  });

  test('a NAME that points to an internal address is refused when the connection is made', async () => {
    const origin = await newOrigin();
    proxy = await newProxy({ allowedPorts: [origin.port] });
    // "localhost" is a name. The check happens at the moment of connecting (DNS rebinding protection).
    expect((await viaProxy(proxy, `http://localhost:${origin.port}/secret`)).status).toBe(403);
    expect((await connectViaProxy(proxy, `localhost:${origin.port}`)).status).toBe(403);
    expect(origin.connections()).toHaveLength(0);
    expect(proxy.instance.stats().blocked.map((b) => b.reason)).toEqual(['address', 'address']);
  });

  test('only ports 80 and 443 are allowed by default', async () => {
    const origin = await newOrigin();
    proxy = await newProxy({ lookup: plainLookup, isBlocked: () => false }); // everything open except the port rule
    expect((await viaProxy(proxy, `http://127.0.0.1:${origin.port}/`)).status).toBe(403);
    expect((await connectViaProxy(proxy, `127.0.0.1:${origin.port}`)).status).toBe(403);
    expect(proxy.instance.stats().blocked.map((b) => b.reason)).toEqual(['port', 'port']);
    expect(origin.connections()).toHaveLength(0);
  });

  test('the default allowed ports are exactly 80 and 443', () => {
    expect(require('../src/browser/safeProxy').DEFAULT_OPTIONS.allowedPorts).toEqual([80, 443]);
  });
});

// ---------------------------------------------------------------------------------------
describe('the proxy passes allowed requests', () => {
  test('a plain GET: status, headers and body arrive unchanged', async () => {
    const origin = await newOrigin((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html', 'X-Test': 'yes' });
      res.end('<h1>Hello</h1>');
    });
    proxy = await newProxy(permissive(origin));
    const answer = await viaProxy(proxy, `http://127.0.0.1:${origin.port}/page?x=1`);
    expect(answer.status).toBe(200);
    expect(answer.body).toBe('<h1>Hello</h1>');
    expect(answer.headers['x-test']).toBe('yes');
    expect(origin.requests()[0].url).toBe('/page?x=1'); // the server sees a normal path
  });

  test('a POST body is passed on', async () => {
    const origin = await newOrigin((req, res) => {
      const chunks = [];
      req.on('data', (c) => chunks.push(c));
      req.on('end', () => res.end(`got:${Buffer.concat(chunks)}`));
    });
    proxy = await newProxy(permissive(origin));
    const answer = await viaProxy(proxy, `http://127.0.0.1:${origin.port}/`, { method: 'POST', body: 'a=1&b=2', headers: { 'Content-Length': 7 } });
    expect(answer.body).toBe('got:a=1&b=2');
  });

  test('a redirect is passed on, not followed (Chrome follows it, and the next request is checked again)', async () => {
    const origin = await newOrigin((req, res) => {
      res.writeHead(302, { Location: 'http://169.254.169.254/latest/meta-data/' });
      res.end();
    });
    proxy = await newProxy(permissive(origin));
    const answer = await viaProxy(proxy, `http://127.0.0.1:${origin.port}/go`);
    expect(answer.status).toBe(302);
    expect(answer.headers.location).toBe('http://169.254.169.254/latest/meta-data/');
    expect(origin.requests()).toHaveLength(1);
  });

  test('headers that belong to the proxy connection are not passed to the website', async () => {
    const origin = await newOrigin();
    proxy = await newProxy(permissive(origin));
    await viaProxy(proxy, `http://127.0.0.1:${origin.port}/`, {
      headers: { 'Proxy-Authorization': 'Basic c2VjcmV0', 'Proxy-Connection': 'keep-alive', 'X-Keep': 'ok' },
    });
    const seen = origin.requests()[0].headers;
    expect(seen['proxy-authorization']).toBeUndefined();
    expect(seen['proxy-connection']).toBeUndefined();
    expect(seen['x-keep']).toBe('ok');
  });

  test('a tunnel (CONNECT) carries data in both directions', async () => {
    const origin = await newOrigin((req, res) => res.end('through the tunnel'));
    proxy = await newProxy(permissive(origin));
    const tunnel = await connectViaProxy(proxy, `127.0.0.1:${origin.port}`);
    expect(tunnel.status).toBe(200);
    const text = await new Promise((resolve) => {
      let data = '';
      tunnel.socket.on('data', (c) => (data += c));
      tunnel.socket.on('end', () => resolve(data));
      tunnel.socket.write('GET / HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n');
    });
    expect(text).toContain('through the tunnel');
  });

  test('an unreachable website gives 502 (not 403)', async () => {
    const spare = await newOrigin();
    const port = spare.port;
    await spare.close();
    proxy = await newProxy({ lookup: plainLookup, isBlocked: () => false, allowedPorts: [port] });
    expect((await viaProxy(proxy, `http://127.0.0.1:${port}/`)).status).toBe(502);
    expect((await connectViaProxy(proxy, `127.0.0.1:${port}`)).status).toBe(502);
  });
});

// ---------------------------------------------------------------------------------------
describe('limits', () => {
  test('after the maximum number of requests, every request is refused', async () => {
    const origin = await newOrigin();
    proxy = await newProxy(permissive(origin, { maxRequests: 3 }));
    const statuses = [];
    for (let i = 0; i < 5; i += 1) statuses.push((await viaProxy(proxy, `http://127.0.0.1:${origin.port}/${i}`)).status);
    expect(statuses).toEqual([200, 200, 200, 403, 403]);
    expect(proxy.instance.stats().limitHit).toBe('too-many-requests');
    expect(origin.requests()).toHaveLength(3);
  });

  test('a page that is too big is cut off, and then nothing more is allowed', async () => {
    const origin = await newOrigin((req, res) => {
      res.writeHead(200, { 'Content-Length': 5 * 1024 * 1024 });
      res.write(Buffer.alloc(2 * 1024 * 1024));
      setTimeout(() => res.end(Buffer.alloc(3 * 1024 * 1024)), 50);
    });
    proxy = await newProxy(permissive(origin, { maxBytes: 100 * 1024 }));
    const first = await viaProxy(proxy, `http://127.0.0.1:${origin.port}/big`);
    expect(first.aborted === true || first.error !== undefined || first.body.length < 5 * 1024 * 1024).toBe(true);
    expect(proxy.instance.stats().limitHit).toBe('too-big');
    expect((await viaProxy(proxy, `http://127.0.0.1:${origin.port}/small`)).status).toBe(403);
  });

  test('stats count requests and bytes', async () => {
    const origin = await newOrigin((req, res) => res.end('12345'));
    proxy = await newProxy(permissive(origin));
    await viaProxy(proxy, `http://127.0.0.1:${origin.port}/`);
    const stats = proxy.instance.stats();
    expect(stats.requests).toBe(1);
    expect(stats.bytes).toBeGreaterThanOrEqual(5);
    expect(stats.limitHit).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------
describe('the proxy itself', () => {
  test('it listens only on this computer (127.0.0.1)', async () => {
    proxy = await newProxy();
    expect(proxy.host).toBe('127.0.0.1');
    expect(proxy.instance).toBeDefined();
  });

  test.each([
    ['a request that is not a complete address', (p) => viaProxy(p, '/just-a-path'), 400],
    ['an address that is not http', (p) => viaProxy(p, 'ftp://example.com/file'), 403],
    ['a tunnel to something that is not host:port', (p) => connectViaProxy(p, ':::'), 400],
  ])('%s is refused', async (label, send, status) => {
    proxy = await newProxy();
    expect((await send(proxy)).status).toBe(status);
  });

  test('stop() closes the port and the open connections', async () => {
    const origin = await newOrigin((req, res) => res.write('start')); // never ends
    proxy = await newProxy(permissive(origin));
    const tunnel = await connectViaProxy(proxy, `127.0.0.1:${origin.port}`);
    const closed = new Promise((resolve) => tunnel.socket.on('close', resolve));
    await proxy.instance.stop();
    await closed;
    const refused = await new Promise((resolve) => {
      const socket = net.connect(proxy.port, '127.0.0.1');
      socket.on('error', (err) => resolve(err.code));
      socket.on('connect', () => resolve('connected'));
    });
    expect(refused).toBe('ECONNREFUSED');
  });

  test('two proxies use different ports', async () => {
    const a = await newProxy();
    const b = await newProxy();
    expect(a.port).not.toBe(b.port);
  });
});