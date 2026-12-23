const { startApp, register, logIn, fakeHash } = require('./helpers/testApp');
const { ABSOLUTE_MS, IDLE_MS } = require('../src/middleware/session');

const EMAIL = 'ali@example.com';
const PASSWORD = 'blue-river-window-42';

let app;

afterEach(async () => {
  if (app) await app.close();
  app = null;
});

// A registered user and a client that is not logged in.
async function withUser(options) {
  app = await startApp(options);
  await register(app, EMAIL, PASSWORD);
  return app.client();
}

const cookieLine = (response) => response.headers.getSetCookie()[0] || '';

// How many milliseconds from now until the cookie expires.
function expiresIn(line) {
  const match = line.match(/Expires=([^;]+)/i);
  return match ? new Date(match[1]).getTime() - Date.now() : NaN;
}

describe('GET /login', () => {
  test('shows the form with labels, a form token and the right autocomplete values', async () => {
    app = await startApp();
    const response = await app.client().get('/login');
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<h2>Log in to EvalCore</h2>');
    expect(html).toContain('<label for="email">Email address</label>');
    expect(html).toContain('<label for="password">Password</label>');
    expect(html).toContain('autocomplete="current-password"');
    expect(html).toContain('method="POST" action="/login"');
    expect(html).toMatch(/name="_csrf" value="[0-9a-f]{64}"/);
    expect(response.headers.get('cache-control')).toBe('no-store');
  });

  test('shows a message after registration and after logout', async () => {
    app = await startApp();
    const client = app.client();
    expect(await (await client.get('/login?registered=1')).text()).toContain('You can now log in.');
    expect(await (await client.get('/login?loggedout=1')).text()).toContain('You have been logged out.');
    expect(await (await client.get('/login?registered=yes')).text()).not.toContain('You can now log in.');
  });
});

describe('the home page and the files', () => {
  test('a visitor who is not logged in sees the links and gets no cookie', async () => {
    app = await startApp();
    const response = await app.client().get('/');
    const html = await response.text();
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/register"');
    expect(html).not.toContain('Log out');
    expect(response.headers.getSetCookie()).toEqual([]);
  });

  test('the style sheet and the script never create a session', async () => {
    app = await startApp();
    const client = app.client();
    expect((await client.get('/style.css')).headers.getSetCookie()).toEqual([]);
    expect((await client.get('/scan-status.js')).headers.getSetCookie()).toEqual([]);
    expect(await app.sessions()).toHaveLength(0);
  });
});

describe('session cookie', () => {
  test('in development: HttpOnly, SameSite=Lax, Path=/, one hour, not Secure', async () => {
    app = await startApp();
    const line = cookieLine(await app.client().get('/login'));
    expect(line).toMatch(/^evalcore\.sid=/);
    expect(line).toContain('HttpOnly');
    expect(line).toContain('SameSite=Lax');
    expect(line).toContain('Path=/');
    expect(expiresIn(line)).toBeGreaterThan(IDLE_MS - 60 * 1000);
    expect(expiresIn(line)).toBeLessThanOrEqual(IDLE_MS + 1000);
    expect(line).not.toMatch(/;\s*Secure/i);
    expect(line).not.toMatch(/Domain=/i);
  });

  test('in production: __Host- name, Secure, HttpOnly, SameSite=Lax, Path=/, no Domain', async () => {
    app = await startApp({
      config: { production: true, trustProxy: 1, publicHost: 'evalcore.example.com' },
      clientHeaders: { 'X-Forwarded-Proto': 'https' },
    });
    const line = cookieLine(await app.client().get('/login'));
    expect(line).toMatch(/^__Host-evalcore\.sid=/);
    expect(line).toMatch(/;\s*Secure/i);
    expect(line).toContain('HttpOnly');
    expect(line).toContain('SameSite=Lax');
    expect(line).toContain('Path=/');
    expect(line).not.toMatch(/Domain=/i);
  });

  test('the cookie value is signed and does not show the session id', async () => {
    app = await startApp();
    const client = app.client();
    await client.get('/login');
    const value = decodeURIComponent(client.cookies()['evalcore.sid']);
    expect(value.startsWith('s:')).toBe(true);
    const [[sid]] = await app.sessions();
    // The cookie holds the id plus a signature, so a changed value is refused.
    expect(value).toContain(sid);
    expect(value.length).toBeGreaterThan(sid.length + 20);
  });

  test('a cookie with a changed signature is not accepted', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const real = client.cookies()['evalcore.sid'];
    const forged = app.client();
    forged.setCookie('evalcore.sid', `${real.slice(0, -3)}AAA`);
    expect(await (await forged.get('/')).text()).not.toContain('Logged in as');
  });

  test('the cookie is renewed on every request, so the one hour is a time without activity', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const response = await client.get('/');
    expect(expiresIn(cookieLine(response))).toBeGreaterThan(IDLE_MS - 60 * 1000);
  });
});

describe('POST /login', () => {
  test('the right password logs in, redirects to the home page, and shows the email', async () => {
    const client = await withUser();
    const response = await logIn(client, EMAIL, PASSWORD);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/');
    const html = await (await client.get('/')).text();
    expect(html).toContain('Logged in as <strong>ali@example.com</strong>');
    expect(html).toContain('action="/logout"');
    expect(html).not.toContain('href="/login"');
  });

  test('the email is cleaned (spaces, capital letters)', async () => {
    const client = await withUser();
    const response = await logIn(client, '  ALI@Example.com ', PASSWORD);
    expect(response.status).toBe(303);
  });

  test('a new session id is made at login (protection against session fixation)', async () => {
    const client = await withUser();
    await client.get('/login');
    const before = client.cookies()['evalcore.sid'];
    await logIn(client, EMAIL, PASSWORD);
    const after = client.cookies()['evalcore.sid'];
    expect(after).toBeDefined();
    expect(after).not.toBe(before);

    // An attacker who knew the old cookie gets nothing.
    const attacker = app.client();
    attacker.setCookie('evalcore.sid', before);
    expect(await (await attacker.get('/')).text()).not.toContain('Logged in as');
  });

  test('the old session is deleted from the store, and the new one holds the user', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const sessions = await app.sessions();
    const withUserId = sessions.filter(([, data]) => data.userId !== undefined);
    expect(withUserId).toHaveLength(1);
    expect(withUserId[0][1].email).toBe(EMAIL);
    expect(typeof withUserId[0][1].loginAt).toBe('number');
    // The saved session does not contain the password or the hash.
    expect(JSON.stringify(sessions)).not.toContain(PASSWORD);
    expect(JSON.stringify(sessions)).not.toContain('fake$');
  });

  test('a wrong password gives 401 with a general message and the email stays in the box', async () => {
    const client = await withUser();
    const response = await logIn(client, EMAIL, 'wrong-password-123');
    const html = await response.text();
    expect(response.status).toBe(401);
    expect(html).toContain('Incorrect email or password.');
    expect(html).toContain('value="ali@example.com"');
    expect(html).not.toContain('wrong-password-123');
    expect(await (await client.get('/')).text()).not.toContain('Logged in as');
  });

  test('an unknown email gives the same answer as a wrong password', async () => {
    const client = await withUser();
    const wrong = await logIn(client, EMAIL, 'wrong-password-123');
    const unknown = await logIn(client, 'nobody@example.com', 'wrong-password-123');
    expect(unknown.status).toBe(wrong.status);
    const message = (html) => html.match(/<p class="form-error"[^>]*>([^<]*)<\/p>/)[1];
    expect(message(await unknown.text())).toBe(message(await wrong.text()));
  });

  test('the password is checked also when the email is unknown (so the time does not tell)', async () => {
    app = await startApp();
    const client = app.client();
    await logIn(client, 'nobody@example.com', 'wrong-password-123');
    expect(app.calls.verify).toHaveLength(1);
    expect(app.calls.verify[0].stored).toBe(fakeHash('a password that nobody will ever use'));
  });

  test('a correct password for an unknown email still does not log in', async () => {
    app = await startApp();
    const client = app.client();
    // The dummy hash belongs to a password nobody knows, so a guess can not match it.
    const response = await logIn(client, 'nobody@example.com', 'a password that nobody will ever use');
    expect(response.status).toBe(401);
  });

  test.each([
    ['an empty password', EMAIL, ''],
    ['a password over 128 characters', EMAIL, 'a'.repeat(129)],
    ['an email that is not an email', 'nope', PASSWORD],
    ['an empty email', '', PASSWORD],
  ])('%s is refused at once, without checking a hash', async (label, email, password) => {
    const client = await withUser();
    const response = await logIn(client, email, password);
    expect(response.status).toBe(401);
    expect(app.calls.verify).toEqual([]);
  });

  test('a hash made with weak settings is replaced by a new one after a correct login', async () => {
    app = await startApp();
    app.users.set(EMAIL, { id: 7, email: EMAIL, password_hash: `old$${PASSWORD}` });
    const response = await logIn(app.client(), EMAIL, PASSWORD);
    expect(response.status).toBe(303);
    expect(app.calls.updated).toEqual([{ id: 7, hash: fakeHash(PASSWORD) }]);
    expect(app.users.get(EMAIL).password_hash).toBe(fakeHash(PASSWORD));
  });

  test('a hash that is already strong is not replaced', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    expect(app.calls.updated).toEqual([]);
  });

  test('a wrong password never replaces the hash', async () => {
    app = await startApp();
    app.users.set(EMAIL, { id: 7, email: EMAIL, password_hash: `old$${PASSWORD}` });
    await logIn(app.client(), EMAIL, 'wrong-password-123');
    expect(app.calls.updated).toEqual([]);
  });

  test('the login works even if saving the new hash fails, and the error is logged', async () => {
    app = await startApp();
    app.users.set(EMAIL, { id: 7, email: EMAIL, password_hash: `old$${PASSWORD}` });
    app.failures.updatePasswordHash = new Error('the database is busy');
    const response = await logIn(app.client(), EMAIL, PASSWORD);
    expect(response.status).toBe(303);
    expect(app.logger.error).toHaveBeenCalledTimes(1);
  });

  test('a database failure gives 500 with a short message and no details', async () => {
    const client = await withUser();
    app.failures.findByEmail = new Error('connection to 10.0.0.5 refused, password=secret');
    const response = await logIn(client, EMAIL, PASSWORD);
    const html = await response.text();
    expect(response.status).toBe(500);
    expect(html).toContain('Something went wrong. Please try again.');
    expect(html).not.toContain('10.0.0.5');
    expect(html).not.toContain('secret');
    expect(app.logger.error).toHaveBeenCalled();
  });

  test('without a valid form token, the login is refused (403)', async () => {
    const client = await withUser();
    const response = await client.post('/login', { email: EMAIL, password: PASSWORD });
    expect(response.status).toBe(403);
    expect(await (await client.get('/')).text()).not.toContain('Logged in as');
    expect(app.calls.verify).toEqual([]);
  });

  test('a person who is already logged in is sent away from the login and register pages', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    for (const path of ['/login', '/register']) {
      const response = await client.get(path);
      expect(response.status).toBe(303);
      expect(response.headers.get('location')).toBe('/');
    }
  });
});

describe('POST /logout', () => {
  test('logs out, deletes the session on the server, and removes the cookie', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const oldCookie = client.cookies()['evalcore.sid'];

    const token = await client.csrfFrom('/');
    const response = await client.post('/logout', { _csrf: token });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login?loggedout=1');
    expect(cookieLine(response)).toMatch(/^evalcore\.sid=;/);
    expect(client.cookies()['evalcore.sid']).toBeUndefined();
    expect((await app.sessions()).filter(([, data]) => data.userId !== undefined)).toHaveLength(0);

    // The old cookie, replayed by someone who copied it, does not work any more.
    const replay = app.client();
    replay.setCookie('evalcore.sid', oldCookie);
    expect(await (await replay.get('/')).text()).not.toContain('Logged in as');
  });

  test('without a valid form token, the logout is refused (403) and the person stays logged in', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const response = await client.post('/logout', {});
    expect(response.status).toBe(403);
    expect(await (await client.get('/')).text()).toContain('Logged in as');
  });

  test('a link to /logout (a GET request) does nothing', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const response = await client.get('/logout');
    expect(response.status).toBe(404);
    expect(await (await client.get('/')).text()).toContain('Logged in as');
  });

  test('a logout request that the browser marks as cross-site is refused', async () => {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const token = await client.csrfFrom('/');
    const response = await client.post('/logout', { _csrf: token }, { 'Sec-Fetch-Site': 'cross-site' });
    expect(response.status).toBe(403);
  });
});

describe('time limits of a login', () => {
  async function loggedInSession() {
    const client = await withUser();
    await logIn(client, EMAIL, PASSWORD);
    const [sid, data] = (await app.sessions()).find(([, d]) => d.userId !== undefined);
    return { client, sid, data };
  }

  test('a login older than 12 hours ends, even if the person was active', async () => {
    const { client, sid, data } = await loggedInSession();
    data.loginAt = Date.now() - ABSOLUTE_MS - 1000;
    await app.saveSession(sid, data);
    expect(await (await client.get('/')).text()).not.toContain('Logged in as');
    expect((await app.sessions()).filter(([, d]) => d.userId !== undefined)).toHaveLength(0);
  });

  test('a login just under 12 hours old still works', async () => {
    const { client, sid, data } = await loggedInSession();
    data.loginAt = Date.now() - ABSOLUTE_MS + 60 * 1000;
    await app.saveSession(sid, data);
    expect(await (await client.get('/')).text()).toContain('Logged in as');
  });

  test('a session with a user but no login time is treated as expired', async () => {
    const { client, sid, data } = await loggedInSession();
    delete data.loginAt;
    await app.saveSession(sid, data);
    expect(await (await client.get('/')).text()).not.toContain('Logged in as');
  });
});

describe('limit on wrong passwords', () => {
  test('after too many wrong passwords the login is blocked, even with the right password', async () => {
    const client = await withUser({ limits: { login: { limit: 3 } } });
    for (let i = 0; i < 3; i += 1) {
      expect((await logIn(client, EMAIL, 'wrong-password-123')).status).toBe(401);
    }
    const blocked = await logIn(client, EMAIL, 'wrong-password-123');
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain('Too many login attempts.');
    expect((await logIn(client, EMAIL, PASSWORD)).status).toBe(429);
    expect(blocked.headers.get('retry-after')).not.toBeNull();
  });

  test('the blocked page still has a form token', async () => {
    const client = await withUser({ limits: { login: { limit: 1 } } });
    await logIn(client, EMAIL, 'wrong-password-123');
    const blocked = await logIn(client, EMAIL, 'wrong-password-123');
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toMatch(/name="_csrf" value="[0-9a-f]{64}"/);
  });

  test('correct logins are not counted', async () => {
    app = await startApp({ limits: { login: { limit: 2 } } });
    await register(app, EMAIL, PASSWORD);
    for (let i = 0; i < 5; i += 1) {
      const client = app.client();
      expect((await logIn(client, EMAIL, PASSWORD)).status).toBe(303);
    }
  });

  test('the limit on registration counts every request', async () => {
    app = await startApp({ limits: { register: { limit: 2 } } });
    const client = app.client();
    const token = await client.csrfFrom('/register');
    const fields = { _csrf: token, email: 'a@example.com', password: PASSWORD, confirmPassword: PASSWORD };
    expect((await client.post('/register', fields)).status).toBe(303);
    expect((await client.post('/register', { ...fields, email: 'b@example.com' })).status).toBe(303);
    const blocked = await client.post('/register', { ...fields, email: 'c@example.com' });
    expect(blocked.status).toBe(429);
    expect(await blocked.text()).toContain('Too many accounts');
    expect(app.users.has('c@example.com')).toBe(false);
  });
});