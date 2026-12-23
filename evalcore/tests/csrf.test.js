const { ensureCsrfToken, verifyCsrf, tokensMatch } = require('../src/middleware/csrf');

describe('ensureCsrfToken', () => {
  test('makes a 64-character random token and keeps it in the session', () => {
    const req = { session: {} };
    const token = ensureCsrfToken(req);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(req.session.csrfToken).toBe(token);
  });

  test('gives the same token again within a session', () => {
    const req = { session: {} };
    expect(ensureCsrfToken(req)).toBe(ensureCsrfToken(req));
  });

  test('two sessions get different tokens', () => {
    expect(ensureCsrfToken({ session: {} })).not.toBe(ensureCsrfToken({ session: {} }));
  });
});

describe('tokensMatch', () => {
  const token = 'a'.repeat(64);

  test('is true for the same token', () => {
    expect(tokensMatch(token, token)).toBe(true);
  });

  test.each([
    ['a different token', 'b'.repeat(64)],
    ['a shorter token', 'a'.repeat(63)],
    ['a longer token', 'a'.repeat(65)],
    ['an empty token', ''],
    ['no token', undefined],
    ['a list', [token]],
    ['an object', { token }],
    ['a number', 12345],
  ])('is false for %s', (label, sent) => {
    expect(tokensMatch(sent, token)).toBe(false);
  });

  test('is false when the session has no token (even if the form has none either)', () => {
    expect(tokensMatch('', undefined)).toBe(false);
    expect(tokensMatch('', '')).toBe(false);
    expect(tokensMatch(undefined, undefined)).toBe(false);
  });
});

describe('verifyCsrf', () => {
  function run({ body, session, headers = {} }) {
    const req = { body, session, get: (name) => headers[name.toLowerCase()] };
    const res = {
      statusCode: null,
      view: null,
      status(code) {
        this.statusCode = code;
        return this;
      },
      render(view) {
        this.view = view;
      },
    };
    const next = jest.fn();
    verifyCsrf(req, res, next);
    return { res, next };
  }

  test('lets a request with the right token through', () => {
    const { next, res } = run({ body: { _csrf: 'x'.repeat(64) }, session: { csrfToken: 'x'.repeat(64) } });
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBeNull();
  });

  test('refuses a wrong token with 403 and the error page', () => {
    const { next, res } = run({ body: { _csrf: 'y'.repeat(64) }, session: { csrfToken: 'x'.repeat(64) } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
    expect(res.view).toBe('error');
  });

  test.each([
    ['no body', undefined, { csrfToken: 'x'.repeat(64) }],
    ['no session', { _csrf: 'x'.repeat(64) }, undefined],
    ['a session without a token', { _csrf: 'x'.repeat(64) }, {}],
  ])('refuses a request with %s', (label, body, session) => {
    const { next, res } = run({ body, session });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  test('refuses a request marked cross-site, even with the right token', () => {
    const { next, res } = run({
      body: { _csrf: 'x'.repeat(64) },
      session: { csrfToken: 'x'.repeat(64) },
      headers: { 'sec-fetch-site': 'cross-site' },
    });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  test.each(['same-origin', 'same-site', 'none'])('accepts a request marked %s', (value) => {
    const { next } = run({
      body: { _csrf: 'x'.repeat(64) },
      session: { csrfToken: 'x'.repeat(64) },
      headers: { 'sec-fetch-site': value },
    });
    expect(next).toHaveBeenCalledTimes(1);
  });
});