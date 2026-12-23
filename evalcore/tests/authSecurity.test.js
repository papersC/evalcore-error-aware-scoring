const express = require('express');
const session = require('express-session');
const { createApp } = require('../src/app');
const { createAuthRouter } = require('../src/routes/auth');
const { createScanRouter } = require('../src/routes/scan');
const { createLimiters } = require('../src/middleware/rateLimit');
const { startApp, register, logIn, loggedInClient } = require('./helpers/testApp');

const PASSWORD = 'blue-river-window-42';
const EMAIL = 'ali@example.com';
const NOT_FOUND_ID = '11111111-1111-4111-8111-111111111111';

// ---------------------------------------------------------------------------------------
// 1. A list of every route that changes something. If someone adds a new one later, this
//    test fails until the list is updated, so a new form cannot be forgotten.
// ---------------------------------------------------------------------------------------
function listRoutes(stack, found = []) {
  for (const layer of stack) {
    if (layer.route) {
      for (const method of Object.keys(layer.route.methods)) {
        found.push(`${method.toUpperCase()} ${layer.route.path}`);
      }
    } else if (layer.handle && layer.handle.stack) {
      listRoutes(layer.handle.stack, found);
    }
  }
  return found;
}

describe('the routes of the program', () => {
  const app = createApp({
    config: { production: false, trustProxy: 0, publicHost: null },
    sessionStore: new session.MemoryStore(),
    limiters: createLimiters(),
    authRouter: createAuthRouter({
      userRepository: {}, hashPassword: async () => '', verifyPassword: async () => false, needsRehash: () => false,
      config: { production: false },
    }),
    scanRouter: createScanRouter({ orchestrator: {}, repository: {}, followRedirectsFn: async () => null }),
  });
  const routes = listRoutes(app.router.stack);

  test('the only routes that change something are these five forms (all POST)', () => {
    const changing = [...new Set(routes.filter((route) => !route.startsWith('GET ') && !route.startsWith('HEAD ')))];
    expect(changing.sort()).toEqual(['POST /login', 'POST /logout', 'POST /register', 'POST /scan', 'POST /scan/:id/delete']);
  });

  test('the pages that anyone can open are only these three', () => {
    const publicPages = ['GET /', 'GET /login', 'GET /register'];
    const pages = [...new Set(routes.filter((route) => route.startsWith('GET ')))];
    // The scan pages (and the report downloads) are not public: the next tests show that they need a login.
    expect(pages.sort()).toEqual([...publicPages, 'GET /scan/:id', 'GET /scan/:id/findings', 'GET /scan/:id/recommendations', 'GET /scan/:id/report', 'GET /scan/:id/report.html', 'GET /scan/:id/report.pdf', 'GET /scan/:id/status', 'GET /scans'].sort());
  });
});

// ---------------------------------------------------------------------------------------
// 2. Every form that changes something is refused without its token, and every scan page
//    is refused without a login.
// ---------------------------------------------------------------------------------------
describe('protection of every route', () => {
  let app;
  beforeEach(async () => {
    app = await startApp();
  });
  afterEach(() => app.close());

  test.each([
    ['/register', { email: 'new@example.com', password: PASSWORD, confirmPassword: PASSWORD }],
    ['/login', { email: EMAIL, password: PASSWORD }],
    ['/logout', {}],
    ['/scan', { url: 'https://example.com' }],
  ])('POST %s without a form token gives 403 and changes nothing (logged-in person)', async (path, fields) => {
    const client = await loggedInClient(app);
    const before = { created: app.calls.created.length, scans: app.scan.calls.startScan.length };
    const response = await client.post(path, fields);
    expect(response.status).toBe(403);
    expect(app.calls.created.length).toBe(before.created);
    expect(app.scan.calls.startScan.length).toBe(before.scans);
    // The person is still logged in after the refused request.
    expect((await (await client.get('/')).text())).toContain(`Logged in as <strong>${EMAIL}</strong>`);
  });

  test.each([
    ['GET', `/scan/${NOT_FOUND_ID}`, 303],
    ['GET', `/scan/${NOT_FOUND_ID}/status`, 401],
    ['GET', `/scan/${NOT_FOUND_ID}/report.html`, 303],
    ['GET', `/scan/${NOT_FOUND_ID}/report.pdf`, 303],
  ])('%s %s without a login gives %i', async (method, path, status) => {
    const client = app.client();
    const response = await client.get(path);
    expect(response.status).toBe(status);
    expect(app.scan.calls.getScan).toEqual([]); // the database was not even asked
  });

  test('a visitor who is not logged in cannot start a scan, even with a valid token', async () => {
    const client = app.client();
    const token = await client.csrfFrom('/login'); // a token of an anonymous session
    const response = await client.post('/scan', { _csrf: token, url: 'https://example.com' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login');
    expect(app.scan.calls.startScan).toEqual([]);
  });

  test('the pages that depend on the person are not kept by the browser or a shared cache', async () => {
    const client = await loggedInClient(app);
    for (const path of ['/', '/login', '/register']) {
      expect((await client.get(path)).headers.get('cache-control')).toContain('no-store');
    }
  });
});

// ---------------------------------------------------------------------------------------
// 3. Text that looks like an attack is treated as plain text.
// ---------------------------------------------------------------------------------------
describe('text that looks like an attack', () => {
  let app;
  beforeEach(async () => {
    app = await startApp();
  });
  afterEach(() => app.close());

  const SQL_EMAILS = ["' OR '1'='1", "admin'--", "x'; DROP TABLE users; --@example.com"];

  test.each(SQL_EMAILS)('the email "%s" cannot log anyone in', async (email) => {
    await register(app, EMAIL, PASSWORD);
    const client = app.client();
    const response = await logIn(client, email, "' OR '1'='1");
    expect(response.status).toBe(401);
    expect(await (await client.get('/')).text()).not.toContain('Logged in as');
  });

  test.each(SQL_EMAILS)('the email "%s" is refused at registration, before it reaches the database', async (email) => {
    const client = app.client();
    const token = await client.csrfFrom('/register');
    const response = await client.post('/register', { _csrf: token, email, password: PASSWORD, confirmPassword: PASSWORD });
    expect(response.status).toBe(400);
    expect(app.calls.created).toEqual([]);
  });

  test('a password with quotes and SQL words is only text: it is hashed and works at login', async () => {
    const tricky = `pa'ss"word; DROP TABLE users; -- 123`;
    await register(app, EMAIL, tricky);
    expect(app.calls.hash).toContain(tricky);
    const client = app.client();
    expect((await logIn(client, EMAIL, tricky)).status).toBe(303);
  });

  test('script text in the email box is shown escaped on the login page', async () => {
    const client = app.client();
    const attack = '"><script>alert(1)</script>';
    const response = await logIn(client, attack, PASSWORD);
    const html = await response.text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  test('a very long password is refused before it is hashed', async () => {
    const client = app.client();
    const response = await logIn(client, EMAIL, 'a'.repeat(5000));
    expect(response.status).toBe(401);
    expect(app.calls.verify).toEqual([]);
    expect(app.calls.hash).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------
// 4. The password and the secrets are never shown or written anywhere they should not be.
// ---------------------------------------------------------------------------------------
describe('where the password can and cannot appear', () => {
  let app;
  let output;
  let spies;
  beforeEach(async () => {
    app = await startApp();
    output = [];
    spies = ['log', 'error', 'warn', 'info'].map((level) =>
      jest.spyOn(console, level).mockImplementation((...args) => output.push(args))
    );
  });
  afterEach(async () => {
    spies.forEach((spy) => spy.mockRestore());
    await app.close();
  });

  test('never in a log message, whatever goes wrong', async () => {
    const client = await register(app, EMAIL, PASSWORD);
    await logIn(client, EMAIL, PASSWORD); // a good login
    await logIn(app.client(), EMAIL, 'wrong-password-123'); // a bad login

    app.failures.hash = new Error('hash failed');
    await register(app, 'second@example.com', PASSWORD); // a hashing failure
    app.failures.hash = null;
    app.failures.findByEmail = new Error('database down');
    await logIn(app.client(), EMAIL, PASSWORD); // a database failure

    const written = JSON.stringify([...output, ...app.logger.error.mock.calls]);
    expect(written).not.toContain(PASSWORD);
    expect(written).not.toContain('wrong-password-123');
  });

  test('never in a page, a redirect, a cookie or the session of the server', async () => {
    const client = app.client();
    const token = await client.csrfFrom('/register');
    const registered = await client.post('/register', { _csrf: token, email: EMAIL, password: PASSWORD, confirmPassword: PASSWORD });
    const login = await logIn(client, EMAIL, PASSWORD);
    const home = await client.get('/');
    const wrong = await logIn(app.client(), EMAIL, 'wrong-password-123');

    for (const response of [registered, login, home, wrong]) {
      const everything = JSON.stringify([...response.headers.entries()]) + (await response.text());
      expect(everything).not.toContain(PASSWORD);
      expect(everything).not.toContain('wrong-password-123');
      expect(everything).not.toContain('fake$'); // the stored hash of the tests
    }
    const sessions = JSON.stringify(await app.sessions());
    expect(sessions).not.toContain(PASSWORD);
    expect(sessions).not.toContain('fake$');
  });

  test('the login cookie holds no email, no user id and no password', async () => {
    const client = await loggedInClient(app, EMAIL, PASSWORD);
    const cookie = decodeURIComponent(Object.values(client.cookies()).join(' '));
    expect(cookie).not.toContain(EMAIL);
    expect(cookie).not.toContain(PASSWORD);
    expect(cookie).not.toMatch(/userId/i);
  });
});

// ---------------------------------------------------------------------------------------
// 5. A visitor cannot learn who has an account from the login page.
// ---------------------------------------------------------------------------------------
describe('the login page does not tell who has an account', () => {
  test('an unknown email and a wrong password give the same status and the same message', async () => {
    const app = await startApp();
    try {
      await register(app, EMAIL, PASSWORD);
      const unknown = await logIn(app.client(), 'nobody@example.com', PASSWORD);
      const wrong = await logIn(app.client(), EMAIL, 'wrong-password-123');
      const message = (html) => (html.match(/class="error"[^>]*>([^<]*)</) || html.match(/Incorrect[^<]*/) || [])[0];
      const [a, b] = [await unknown.text(), await wrong.text()];
      expect(unknown.status).toBe(401);
      expect(wrong.status).toBe(401);
      expect(message(a)).toBeTruthy();
      expect(message(a)).toBe(message(b));
      expect(message(a)).not.toMatch(/no account|not registered|unknown (user|email)|not found/i);
    } finally {
      await app.close();
    }
  });
});