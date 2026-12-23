// Helpers for the tests with a real browser (they are not tests themselves).
const fs = require('fs');
const os = require('os');
const http = require('http');
const { safeLookup } = require('../../src/services/ssrfGuard');

// A small web server that records every request it receives.
async function startServer(handler) {
  const hits = [];
  const server = http.createServer((req, res) => {
    hits.push(req.url);
    handler(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    port: server.address().port,
    hits,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}

// Test settings for the proxy: the name "site.test" points to this computer and the
// given ports are allowed. Every other name and every number still goes through the real rules.
function testProxy(ports) {
  return {
    allowedPorts: ports,
    lookup: (hostname, options, callback) => {
      if (hostname !== 'site.test') return safeLookup(hostname, options, callback);
      return options && options.all ? callback(null, [{ address: '127.0.0.1', family: 4 }]) : callback(null, '127.0.0.1', 4);
    },
  };
}

const chromeFolders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('evalcore-chrome-'));
const isClosed = (browser) => !browser.connected && browser.process().exitCode !== null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const DOT = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const htmlPage = (body, lang = ' lang="en"') =>
  `<!DOCTYPE html><html${lang}><head><title>Test page</title></head><body><main>${body}</main></body></html>`;

module.exports = { startServer, testProxy, chromeFolders, isClosed, sleep, DOT, htmlPage };