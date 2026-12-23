const { requireLogin } = require('../src/middleware/requireLogin');

// A small fake answer that remembers what was done with it.
function fakeRes() {
  const res = { statusCode: null, location: null, body: null };
  res.redirect = (status, location) => { res.statusCode = status; res.location = location; return res; };
  res.status = (status) => { res.statusCode = status; return res; };
  res.json = (body) => { res.body = body; return res; };
  return res;
}

describe('requireLogin', () => {
  test('lets a logged-in person through', () => {
    const next = jest.fn();
    const res = fakeRes();
    requireLogin()({ session: { userId: 5 } }, res, next);
    expect(next).toHaveBeenCalledTimes(1);
    expect(res.statusCode).toBeNull();
  });

  test('user id 0 would still count as logged in (only "undefined" means no login)', () => {
    const next = jest.fn();
    requireLogin()({ session: { userId: 0 } }, fakeRes(), next);
    expect(next).toHaveBeenCalledTimes(1);
  });

  test('sends a visitor to the login page with 303', () => {
    const next = jest.fn();
    const res = fakeRes();
    requireLogin()({ session: {} }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(303);
    expect(res.location).toBe('/login');
  });

  test('answers 401 JSON in json mode', () => {
    const next = jest.fn();
    const res = fakeRes();
    requireLogin({ json: true })({ session: {} }, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect(res.body).toEqual({ error: 'login_required' });
  });

  test('treats a missing session object as not logged in', () => {
    const next = jest.fn();
    const res = fakeRes();
    requireLogin()({}, res, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(303);
  });
});
