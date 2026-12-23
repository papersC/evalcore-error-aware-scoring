const http = require('http');
const net = require('net');
const { safeLookup, isBlockedIp } = require('../services/ssrfGuard');

//  a small proxy that stands between Chrome and the internet.
//
// Chrome is told to send ALL its traffic here (pages, images, scripts, frames, redirects).
// For every request the proxy decides if it is allowed. It only allows:
//   - ports 80 and 443,
//   - addresses that are not internal (the same rules as the SSRF guard).
// The address is checked at the moment of connecting (safeLookup), so a website cannot
// show a safe address first and an internal one a second later (DNS rebinding).
//
// It also counts requests and bytes, and stops a page that is too big.

const DEFAULT_OPTIONS = {
  allowedPorts: [80, 443],
  maxRequests: 1000, // requests for one scan
  maxBytes: 50 * 1024 * 1024, // 50 MB in both directions
  idleTimeoutMs: 20000, // a connection with no data for this time is closed
  connectTimeoutMs: 10000,
};

// Every refusal carries this header, so the page loader can tell "refused by our rules"
// from "the website itself answered 403".
const BLOCKED_HEADER = 'x-evalcore-blocked';

// Headers that belong to one connection only. They are not passed on.
const HOP_BY_HOP = new Set([
  'connection',
  'proxy-connection',
  'proxy-authorization',
  'keep-alive',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

// The options "lookup" and "isBlocked" exist only so the tests can use local test pages.
// The real program never sets them.
function createSafeProxy(options = {}) {
  const settings = { ...DEFAULT_OPTIONS, ...options };
  const lookup = options.lookup || safeLookup;
  const isBlocked = options.isBlocked || isBlockedIp;

  const sockets = new Set(); // every open connection, so stop() can close them
  const stats = { requests: 0, bytes: 0, blocked: [], limitHit: null };
  let server = null;

  function recordBlocked(host, port, reason) {
    if (stats.blocked.length < 50) stats.blocked.push({ host, port, reason });
  }

  // Decides if a request may be sent. Returns null if it is allowed, or the reason.
  function refusal(hostname, port) {
    if (stats.limitHit) return stats.limitHit;
    // The request is already counted, so the limit is passed when the count is above it.
    if (stats.requests > settings.maxRequests) {
      stats.limitHit = 'too-many-requests';
      return stats.limitHit;
    }
    if (!settings.allowedPorts.includes(port)) return 'port';
    // A name is checked when we connect. A number (127.0.0.1) is checked here,
    // because Node does not look up an address that is already a number.
    const literal = hostname.replace(/^\[|\]$/g, '');
    if (net.isIP(literal) && isBlocked(literal)) return 'address';
    return null;
  }

  function addBytes(count) {
    stats.bytes += count;
    if (stats.bytes > settings.maxBytes && !stats.limitHit) {
      stats.limitHit = 'too-big';
      for (const socket of sockets) socket.destroy(); // stop everything at once
    }
  }

  function track(socket) {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    socket.on('error', () => socket.destroy());
    socket.setTimeout(settings.idleTimeoutMs, () => socket.destroy());
  }

  // Reasons why the connection failed: our own rule, or a normal network problem.
  const failureStatus = (err) => (err && err.message === 'This address is not allowed.' ? 403 : 502);

  // ---------- HTTPS (and everything else that Chrome sends through a tunnel) ----------
  function handleConnect(req, clientSocket, head) {
    stats.requests += 1;

    let target;
    try {
      target = new URL(`http://${req.url}`);
    } catch (err) {
      return clientSocket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    }
    const host = target.hostname;
    const port = Number(target.port || 80);

    const reason = refusal(host, port);
    if (reason) {
      recordBlocked(host, port, reason);
      return clientSocket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
    }

    const upstream = net.connect({
      host: host.replace(/^\[|\]$/g, ''),
      port,
      lookup,
      timeout: settings.connectTimeoutMs,
    });
    track(upstream);

    let established = false;
    upstream.once('connect', () => {
      established = true;
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head && head.length > 0) upstream.write(head);
      upstream.on('data', (chunk) => addBytes(chunk.length));
      clientSocket.on('data', (chunk) => addBytes(chunk.length));
      upstream.pipe(clientSocket);
      clientSocket.pipe(upstream);
    });
    upstream.once('error', (err) => {
      // After the tunnel is open, the data belongs to Chrome, so we only close it.
      if (established) return clientSocket.destroy();
      const status = failureStatus(err);
      if (status === 403) recordBlocked(host, port, 'address');
      return clientSocket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Bad Gateway'}\r\n\r\n`);
    });
    clientSocket.once('close', () => upstream.destroy());
  }

  // ---------- plain http:// requests ----------
  function handleRequest(req, res) {
    stats.requests += 1;

    let target;
    try {
      target = new URL(req.url); // a proxy request holds the complete address
    } catch (err) {
      res.writeHead(400);
      return res.end();
    }
    const port = Number(target.port || 80);
    if (target.protocol !== 'http:') {
      res.writeHead(403, { [BLOCKED_HEADER]: '1' });
      return res.end();
    }

    const reason = refusal(target.hostname, port);
    if (reason) {
      recordBlocked(target.hostname, port, reason);
      res.writeHead(403, { [BLOCKED_HEADER]: '1' });
      return res.end();
    }

    const headers = {};
    for (const [name, value] of Object.entries(req.headers)) {
      if (!HOP_BY_HOP.has(name)) headers[name] = value;
    }
    headers.connection = 'close';

    const upstream = http.request(
      {
        host: target.hostname.replace(/^\[|\]$/g, ''),
        port,
        path: `${target.pathname}${target.search}`,
        method: req.method,
        headers,
        lookup,
        agent: false,
        timeout: settings.connectTimeoutMs,
      },
      (upstreamRes) => {
        const answerHeaders = {};
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          if (!HOP_BY_HOP.has(name)) answerHeaders[name] = value;
        }
        res.writeHead(upstreamRes.statusCode, answerHeaders);
        upstreamRes.on('data', (chunk) => addBytes(chunk.length));
        upstreamRes.pipe(res);
        upstreamRes.on('error', () => res.destroy());
      }
    );
    upstream.on('timeout', () => upstream.destroy(new Error('timeout')));
    upstream.on('error', (err) => {
      const status = failureStatus(err);
      if (status === 403) recordBlocked(target.hostname, port, 'address');
      if (!res.headersSent) res.writeHead(status, status === 403 ? { [BLOCKED_HEADER]: '1' } : {});
      res.end();
    });
    req.on('data', (chunk) => addBytes(chunk.length));
    req.pipe(upstream);
    res.on('close', () => upstream.destroy());
  }

  return {
    // Starts the proxy on a free port of this computer. Only this computer can reach it.
    async start() {
      server = http.createServer(handleRequest);
      server.on('connect', handleConnect);
      server.on('connection', track);
      server.on('clientError', (err, socket) => socket.destroy());
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      return { host: '127.0.0.1', port: server.address().port };
    },

    // What happened so far: number of requests, bytes, the refused requests, and the limit.
    stats: () => ({ ...stats, blocked: [...stats.blocked] }),

    // Closes the proxy and every connection that is still open.
    async stop() {
      if (!server) return;
      for (const socket of sockets) socket.destroy();
      await new Promise((resolve) => server.close(resolve));
      server = null;
    },
  };
}

module.exports = { createSafeProxy, DEFAULT_OPTIONS, BLOCKED_HEADER };