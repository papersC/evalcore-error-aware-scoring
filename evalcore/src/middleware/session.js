const crypto = require('crypto');
const session = require('express-session');

// Sessions and the session cookie.

const IDLE_MS = 60 * 60 * 1000; // logged out after 1 hour without activity
const ABSOLUTE_MS = 12 * 60 * 60 * 1000; // and always after 12 hours, even if active

// In production the name starts with "__Host-". A browser then accepts such a
// cookie only if it is Secure, has Path=/ and has no Domain, so no other
// (sub)domain can set or replace it.
function cookieName(config) {
  return config.production ? '__Host-evalcore.sid' : 'evalcore.sid';
}

function cookieOptions(config) {
  return {
    httpOnly: true, // JavaScript on the page cannot read the cookie
    secure: config.production, // sent only over https (a local http test server cannot use it)
    sameSite: 'lax', // not sent with requests that other sites start in the background
    path: '/',
    maxAge: IDLE_MS, // renewed on every request, so it is an "idle" time
  };
}

// The store can be replaced. Without one, the memory is used (for the tests).
// server.js always gives the PostgreSQL store.
function createSessionMiddleware({ config, secrets = {}, store } = {}) {
  // Without a secret, a temporary one is made. Sessions then stop working after
  // a restart. server.js refuses to start without a real secret.
  const secret = secrets.sessionSecret || crypto.randomBytes(32).toString('hex');
  return session({
    name: cookieName(config),
    secret,
    store,
    resave: false, // do not save a session that did not change
    saveUninitialized: false, // do not create a session for a visitor who has nothing to store
    rolling: true,
    unset: 'destroy',
    cookie: cookieOptions(config),
  });
}

// Removes the cookie from the browser (used at logout).
function clearSessionCookie(res, config) {
  const options = cookieOptions(config);
  delete options.maxAge;
  res.clearCookie(cookieName(config), options);
}

// Runs for every page. It ends a login that is older than 12 hours and gives the
// pages the values they need (who is logged in, and the form token).
function attachUser(req, res, next) {
  const expired =
    req.session.userId !== undefined &&
    (typeof req.session.loginAt !== 'number' || Date.now() - req.session.loginAt > ABSOLUTE_MS);

  const finish = () => {
    res.locals.currentUser = req.session.userId
      ? { id: req.session.userId, email: req.session.email }
      : null;
    res.locals.csrfToken = req.session.csrfToken || null;
    // Pages can show the name of the person and a form token, so they must not be stored.
    res.set('Cache-Control', 'no-store');
    next();
  };

  if (!expired) return finish();
  // A new, empty session replaces the old one.
  return req.session.regenerate((err) => (err ? next(err) : finish()));
}

module.exports = {
  createSessionMiddleware,
  clearSessionCookie,
  attachUser,
  cookieName,
  cookieOptions,
  IDLE_MS,
  ABSOLUTE_MS,
};