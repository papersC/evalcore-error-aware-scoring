// Helpers for the TLS tests: real TLS and HTTP servers on this computer, with the test certificates of
// tests/fixtures/tls (made by make-fixtures.sh). The name "site.test" points to this computer in these tests, and the test root
// certificate is trusted by the probe (option "ca"). The real program never does either.
const tls = require('tls');
const net = require('net');
const http = require('http');
const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'fixtures', 'tls');
const read = (name) => fs.readFileSync(path.join(DIR, name));

// A lookup that points every name to this computer, and an address check that allows it.
const localLookup = (host, options, callback) => {
  const list = [{ address: '127.0.0.1', family: 4 }];
  if (options && options.all) return callback(null, list);
  return callback(null, '127.0.0.1', 4);
};
const allowAll = () => false;

// The options that make the probes talk to a local server.
const localProbeOptions = (port) => ({ port, lookup: localLookup, isBlocked: allowAll, ca: read('ca.pem') });

// A TLS server with one of the test certificates. Counts the connections. close() closes the server and every socket.
//   name    'good', 'ec', 'weak', 'sha1', 'expired', 'notyet', 'wronghost', 'selfsigned', 'viaint'
//   extra   more options for tls.createServer (for example versions)
//   chain   more certificates to send after the first one (for example ['int.pem'])
function startTlsServer(name, extra = {}, chain = []) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const state = { connections: 0, open: () => sockets.size };
    const server = tls.createServer({ key: read(`${name}.key`), cert: Buffer.concat([read(`${name}.pem`), ...chain.map(read)]), ciphers: 'DEFAULT:@SECLEVEL=0', ...extra }, (socket) => {
      socket.on('error', () => {});
      socket.end();
    });
    server.on('connection', (socket) => {
      state.connections += 1;
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: server.address().port, state, close: () => new Promise((done) => { sockets.forEach((s) => s.destroy()); server.close(() => done()); }) });
    });
  });
}

// A server that accepts the connection and then says nothing, or a plain TCP server that answers with plain text.
function startTcpServer(handler) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const state = { connections: 0 };
    const server = net.createServer((socket) => {
      state.connections += 1;
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
      handler(socket);
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: server.address().port, state, close: () => new Promise((done) => { sockets.forEach((s) => s.destroy()); server.close(() => done()); }) });
    });
  });
}

// An HTTP server. handler(req, res) answers.
function startHttpServer(handler) {
  return new Promise((resolve) => {
    const sockets = new Set();
    const state = { requests: [] };
    const server = http.createServer((req, res) => {
      state.requests.push({ url: req.url, headers: req.headers });
      handler(req, res, state);
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
      socket.on('error', () => {});
    });
    server.listen(0, '127.0.0.1', () => {
      resolve({ port: server.address().port, state, close: () => new Promise((done) => { sockets.forEach((s) => s.destroy()); server.close(() => done()); }) });
    });
  });
}

// A port that nothing listens on.
function freePort() {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

const OLD_ONLY = { minVersion: 'TLSv1', maxVersion: 'TLSv1' };
const ACCEPTS_ALL = { minVersion: 'TLSv1', maxVersion: 'TLSv1.3' };
const TLS12_ONLY = { minVersion: 'TLSv1.2', maxVersion: 'TLSv1.2' };

module.exports = { read, localLookup, allowAll, localProbeOptions, startTlsServer, startTcpServer, startHttpServer, freePort, OLD_ONLY, ACCEPTS_ALL, TLS12_ONLY };
