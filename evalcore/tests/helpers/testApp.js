const session = require('express-session');
const { createApp } = require('../../src/app');
const { createScanRouter } = require('../../src/routes/scan');
const { createAuthRouter } = require('../../src/routes/auth');
const { createLimiters } = require('../../src/middleware/rateLimit');
const { createClient } = require('./httpClient');

// Starts the real web server on a free port. The database, the hashing and the
// scan parts are fake, so the tests need no PostgreSQL and run fast.
//
// Fake hash: "fake$" + the password. A hash "old$" + the password also works, but
// counts as a hash made with weak settings (it must be replaced after a login).
function fakeHash(password) {
  return `fake$${password}`;
}

async function startApp({
  config = { production: false, trustProxy: 1, publicHost: 'evalcore.example.com' },
  limits,
  clientHeaders = {},
} = {}) {
  const calls = { findByEmail: [], created: [], hash: [], verify: [], updated: [] };

  // Fake parts for the scans: no internet, no database, no real scanning.
  const SCAN_ID = '11111111-1111-4111-8111-111111111111';
  const scan = {
    calls: { followRedirects: [], startScan: [], getScan: [], renderPdf: [], deleted: [] },
    scans: new Map(), // id -> { id, user_id, url, final_url, status, error_message }
    results: [],
    // Replace this function in a test to make the safety check refuse an address.
    followRedirectsFn: async () => new URL('https://www.example.com/'),
    // Replace this function in a test to make the PDF maker fail or return something else (no Chrome is started).
    renderPdfFn: async () => Buffer.from('%PDF-1.4 fake'),
    // The id of the scan that the fake orchestrator creates.
    newScanId: SCAN_ID,
  };
  scan.add = (data) => {
    const record = {
      id: SCAN_ID,
      user_id: 1,
      url: 'https://example.com/',
      final_url: 'https://www.example.com/',
      status: 'done',
      error_message: null,
      ...data,
    };
    scan.scans.set(record.id, record);
    return record;
  };
  const users = new Map(); // email -> { id, email, password_hash }
  const failures = { findByEmail: null, hash: null, updatePasswordHash: null };
  const logger = { error: jest.fn() };
  let nextId = 1;

  const userRepository = {
    findByEmail: async (email) => {
      calls.findByEmail.push(email);
      if (failures.findByEmail) throw failures.findByEmail;
      return users.get(email) || null;
    },
    createUser: async ({ email, passwordHash }) => {
      calls.created.push({ email, passwordHash });
      if (users.has(email)) return null;
      const user = { id: nextId++, email, password_hash: passwordHash };
      users.set(email, user);
      return { id: user.id, email };
    },
    updatePasswordHash: async (id, hash) => {
      if (failures.updatePasswordHash) throw failures.updatePasswordHash;
      calls.updated.push({ id, hash });
      for (const user of users.values()) if (user.id === id) user.password_hash = hash;
      return true;
    },
  };

  const hashPassword = async (password) => {
    calls.hash.push(password);
    if (failures.hash) throw failures.hash;
    return fakeHash(password);
  };
  const verifyPassword = async (password, stored) => {
    calls.verify.push({ password, stored });
    return stored === fakeHash(password) || stored === `old$${password}`;
  };
  const needsRehash = (stored) => String(stored).startsWith('old$');

  const sessionStore = new session.MemoryStore();
  const secrets = { sessionSecret: 'a-secret-for-the-tests-that-is-long-enough-123456' };

  const app = createApp({
    config,
    secrets,
    sessionStore,
    limiters: createLimiters(limits),
    authRouter: createAuthRouter({
      userRepository,
      hashPassword,
      verifyPassword,
      needsRehash,
      config,
      logger,
    }),
    scanRouter: createScanRouter({
      followRedirectsFn: async (url) => {
        scan.calls.followRedirects.push(url.href);
        return scan.followRedirectsFn(url);
      },
      orchestrator: {
        startScan: async (data) => {
          scan.calls.startScan.push(data);
          return { id: scan.newScanId, status: 'queued' };
        },
      },
      repository: {
        getScanForUser: async (id, userId) => {
          scan.calls.getScan.push([id, userId]);
          const found = scan.scans.get(id);
          return found && found.user_id === userId ? found : null;
        },
        getResults: async () => scan.results,
        listScansForUser: async (userId) => [...scan.scans.values()].filter((item) => item.user_id === userId),
        deleteScanForUser: async (id, userId) => {
          scan.calls.deleted.push([id, userId]);
          const found = scan.scans.get(id);
          if (!found || found.user_id !== userId || !['done', 'failed'].includes(found.status)) return false;
          scan.scans.delete(id);
          return true;
        },
      },
      renderPdf: async (html) => {
        scan.calls.renderPdf.push(html);
        return scan.renderPdfFn(html);
      },
      // No getUserId here: the real one reads the logged-in user from the session.
      logger,
    }),
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  return {
    base,
    calls,
    users,
    failures,
    logger,
    scan,
    sessionStore,
    client: () => createClient(base, clientHeaders),
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections(); // do not wait for connections the client keeps open
      }),
    // The sessions saved in the store, as a list of [id, data].
    sessions: () =>
      new Promise((resolve, reject) => {
        sessionStore.all((err, all) => (err ? reject(err) : resolve(Object.entries(all || {}))));
      }),
    saveSession: (sid, data) =>
      new Promise((resolve, reject) => {
        sessionStore.set(sid, data, (err) => (err ? reject(err) : resolve()));
      }),
  };
}

// Registers a user through the real form and returns the client (still not logged in).
async function register(app, email, password) {
  const client = app.client();
  const token = await client.csrfFrom('/register');
  await client.post('/register', { _csrf: token, email, password, confirmPassword: password });
  return client;
}

// Logs a client in through the real form. Returns the answer of the server.
async function logIn(client, email, password) {
  const token = await client.csrfFrom('/login');
  return client.post('/login', { _csrf: token, email, password });
}

// Registers a user and logs in. Returns a client that is logged in.
async function loggedInClient(app, email = 'ali@example.com', password = 'blue-river-window-42') {
  const client = await register(app, email, password);
  await logIn(client, email, password);
  return client;
}

module.exports = { startApp, register, logIn, loggedInClient, fakeHash };