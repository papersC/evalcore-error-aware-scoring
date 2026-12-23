const { startApp } = require('./helpers/testApp');

const GOOD_PASSWORD = 'blue-river-window-42';
const goodFields = {
  email: 'ali@example.com',
  password: GOOD_PASSWORD,
  confirmPassword: GOOD_PASSWORD,
};

let app;
let client;
let token;

beforeEach(async () => {
  app = await startApp();
  client = app.client();
  token = await client.csrfFrom('/register');
});

afterEach(async () => {
  await app.close();
});

// Sends the form with the token the page gave, like a browser. Fields that are given
// replace the correct ones.
const send = (fields, headers) =>
  client.post('/register', { _csrf: token, ...goodFields, ...fields }, headers);

describe('GET /register', () => {
  test('shows the form with three labelled boxes, a form token and the right input types', async () => {
    const response = await client.get('/register');
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<h2>Create your account</h2>');
    expect(html).toContain('<label for="email">Email address</label>');
    expect(html).toContain('<label for="password">Password</label>');
    expect(html).toContain('<label for="confirmPassword">Confirm password</label>');
    expect(html).toContain('type="email"');
    expect(html).toContain('type="password" id="password"');
    expect(html).toContain('autocomplete="new-password"');
    expect(html).toContain('method="POST" action="/register"');
    expect(html).toMatch(/name="_csrf" value="[0-9a-f]{64}"/);
  });

  test('has the security headers and is not stored by the browser', async () => {
    const response = await client.get('/register');
    expect(response.headers.get('x-frame-options')).toBe('DENY');
    expect(response.headers.get('content-security-policy')).toContain("script-src 'self'");
    expect(response.headers.get('cache-control')).toBe('no-store');
  });
});

describe('POST /register', () => {
  test('a correct form saves the user and redirects to the login page', async () => {
    const response = await send(goodFields);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login?registered=1');
    expect(app.calls.created).toHaveLength(1);
    expect(app.calls.created[0].email).toBe('ali@example.com');
  });

  test('only the hash is passed to the database, never the password', async () => {
    await send(goodFields);
    expect(app.calls.hash).toEqual([GOOD_PASSWORD]);
    expect(app.calls.created[0].passwordHash).toBe(`fake$${GOOD_PASSWORD}`);
    expect(app.calls.created[0].passwordHash).not.toBe(GOOD_PASSWORD);
  });

  test('the email is cleaned before it is looked up and saved', async () => {
    await send({ email: '  Ali@Example.COM ' });
    expect(app.calls.findByEmail).toEqual(['ali@example.com']);
    expect(app.calls.created[0].email).toBe('ali@example.com');
  });

  test('a bad email gives 400, an error message, and nothing is hashed or saved', async () => {
    const response = await send({ email: 'nope' });
    const html = await response.text();
    expect(response.status).toBe(400);
    expect(html).toContain('Please correct the problems below.');
    expect(html).toContain('Enter a valid email address');
    expect(html).toContain('aria-invalid="true"');
    expect(html).toContain('id="email-error"');
    expect(app.calls.findByEmail).toEqual([]);
    expect(app.calls.hash).toEqual([]);
    expect(app.calls.created).toEqual([]);
  });

  test('passwords that do not match give 400', async () => {
    const response = await send({ confirmPassword: 'something else entirely' });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('The two passwords do not match.');
  });

  test('a short password gives 400', async () => {
    const response = await send({ password: 'short', confirmPassword: 'short' });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('at least 12 characters');
  });

  test('the form shown again still has a working token', async () => {
    const response = await send({ email: 'nope' });
    const html = await response.text();
    const again = html.match(/name="_csrf" value="([0-9a-f]{64})"/)[1];
    expect(again).toBe(token);
  });

  test('the email stays in the box, but the password is never sent back', async () => {
    const response = await send({ confirmPassword: 'different-password-1' });
    const html = await response.text();
    expect(html).toContain('value="ali@example.com"');
    expect(html).not.toContain(GOOD_PASSWORD);
    expect(html).not.toContain('different-password-1');
  });

  test('text typed in the email box is escaped, so it cannot run as code', async () => {
    const response = await send({ email: '"><script>alert(1)</script>' });
    const html = await response.text();
    expect(response.status).toBe(400);
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  test('an email that is already used gives 400 and nothing is hashed', async () => {
    app.users.set('taken@example.com', { id: 9, email: 'taken@example.com', password_hash: 'x' });
    const response = await send({ email: 'taken@example.com' });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('An account with this email already exists.');
    expect(app.calls.hash).toEqual([]);
    expect(app.calls.created).toEqual([]);
  });

  test('if someone else saved the same email a moment earlier, the person is told it is taken', async () => {
    // The quick check finds nothing, but the save is refused by the database.
    const original = app.users.get.bind(app.users);
    let first = true;
    app.users.get = (key) => {
      if (first) {
        first = false;
        return undefined;
      }
      return original(key);
    };
    app.users.set('ali@example.com', { id: 5, email: 'ali@example.com', password_hash: 'x' });
    const response = await send(goodFields);
    expect(response.status).toBe(400);
    expect(await response.text()).toContain('An account with this email already exists.');
  });

  test('a hashing failure gives 500, saves nothing, and shows no details', async () => {
    app.failures.hash = new Error('scrypt failed: secret detail');
    const response = await send(goodFields);
    const html = await response.text();
    expect(response.status).toBe(500);
    expect(html).toContain('Something went wrong. Please try again.');
    expect(html).not.toContain('secret detail');
    expect(app.calls.created).toEqual([]);
  });

  test('a database failure gives 500 with a short message and no details', async () => {
    app.failures.findByEmail = new Error('connection to server at 10.0.0.5 failed, password=secret');
    const response = await send(goodFields);
    const html = await response.text();
    expect(response.status).toBe(500);
    expect(html).toContain('Something went wrong. Please try again.');
    expect(html).not.toContain('10.0.0.5');
    expect(html).not.toContain('secret');
    expect(html).not.toContain(GOOD_PASSWORD);
    expect(app.logger.error).toHaveBeenCalledTimes(1);
    expect(app.calls.created).toEqual([]);
  });

  test('the same field sent twice (a list) is refused', async () => {
    const response = await client.request('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `_csrf=${token}&email=ali%40example.com&email=bob%40example.com&password=${GOOD_PASSWORD}&confirmPassword=${GOOD_PASSWORD}`,
    });
    expect(response.status).toBe(400);
    expect(app.calls.created).toEqual([]);
  });
});

describe('POST /register without a valid form token', () => {
  test('no token at all gives 403 and nothing is saved', async () => {
    const response = await client.post('/register', goodFields);
    expect(response.status).toBe(403);
    expect(await response.text()).toContain('The form could not be checked');
    expect(app.calls.created).toEqual([]);
    expect(app.calls.hash).toEqual([]);
  });

  test('a wrong token gives 403', async () => {
    const response = await client.post('/register', { ...goodFields, _csrf: 'a'.repeat(64) });
    expect(response.status).toBe(403);
    expect(app.calls.created).toEqual([]);
  });

  test('a token of another session gives 403', async () => {
    const other = app.client();
    const otherToken = await other.csrfFrom('/register');
    expect(otherToken).not.toBe(token);
    const response = await client.post('/register', { ...goodFields, _csrf: otherToken });
    expect(response.status).toBe(403);
  });

  test('a request without a cookie (like one sent from another site) gives 403', async () => {
    const stranger = app.client();
    const response = await stranger.post('/register', { ...goodFields, _csrf: token });
    expect(response.status).toBe(403);
    expect(app.calls.created).toEqual([]);
  });

  test('a request that the browser marks as cross-site is refused, even with a good token', async () => {
    const response = await send(goodFields, { 'Sec-Fetch-Site': 'cross-site' });
    expect(response.status).toBe(403);
    expect(app.calls.created).toEqual([]);
  });

  test('a request marked same-origin is accepted', async () => {
    const response = await send(goodFields, { 'Sec-Fetch-Site': 'same-origin' });
    expect(response.status).toBe(303);
  });

  test('the token sent twice (a list) gives 403', async () => {
    const response = await client.request('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: `_csrf=${token}&_csrf=${token}&email=ali%40example.com&password=${GOOD_PASSWORD}&confirmPassword=${GOOD_PASSWORD}`,
    });
    expect(response.status).toBe(403);
  });

  test('a JSON body is not accepted', async () => {
    const response = await client.request('/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...goodFields, _csrf: token }),
    });
    expect(response.status).toBe(403);
    expect(app.calls.created).toEqual([]);
  });

  test('a request with no form data gives 403 and does not crash', async () => {
    const response = await client.request('/register', { method: 'POST' });
    expect(response.status).toBe(403);
  });
});