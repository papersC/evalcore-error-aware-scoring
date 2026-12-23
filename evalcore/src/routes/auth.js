const express = require('express');
const {
  validateRegistration,
  normalizeEmail,
  isValidEmail,
  MAX_PASSWORD_LENGTH,
} = require('../services/registrationValidator');
const defaultPasswordHasher = require('../services/passwordHasher');
const defaultUserRepository = require('../db/userRepository');
const { ensureCsrfToken, verifyCsrf } = require('../middleware/csrf');
const { clearSessionCookie } = require('../middleware/session');
const { loadConfig } = require('../config');

const EMAIL_TAKEN = 'An account with this email already exists.';
const WRONG_LOGIN = 'Incorrect email or password.';

// Calls a function that uses a callback (like the session functions) as a promise.
function callback(object, method) {
  return new Promise((resolve, reject) => {
    object[method]((err) => (err ? reject(err) : resolve()));
  });
}

// Registration, login and logout.
// The parts can be replaced, so the tests can use fake ones.
function createAuthRouter({
  userRepository = defaultUserRepository,
  hashPassword = defaultPasswordHasher.hashPassword,
  verifyPassword = defaultPasswordHasher.verifyPassword,
  needsRehash = defaultPasswordHasher.needsRehash,
  config = loadConfig(),
  logger = console,
} = {}) {
  const router = express.Router();

  // A hash of a password nobody knows. When the email does not exist, the program
  // still checks the password against this hash, so the answer takes the same
  // time and nobody can find out which emails have accounts by measuring time.
  let dummyHash = null;
  function getDummyHash() {
    if (!dummyHash) {
      dummyHash = hashPassword('a password that nobody will ever use').catch((err) => {
        dummyHash = null;
        throw err;
      });
    }
    return dummyHash;
  }

  // Shows a form with the token it needs.
  function showForm(req, res, view, data, status = 200) {
    res.locals.csrfToken = ensureCsrfToken(req);
    return res.status(status).render(view, { email: '', errors: {}, notice: null, ...data });
  }

  const isLoggedIn = (req) => req.session && req.session.userId !== undefined;

  // ---- Registration ----------------------------------------------------------

  router.get('/register', (req, res) => {
    if (isLoggedIn(req)) return res.redirect(303, '/');
    return showForm(req, res, 'register', {});
  });

  router.post('/register', verifyCsrf, async (req, res) => {
    const body = req.body || {};
    const result = validateRegistration({
      email: body.email,
      password: body.password,
      confirmPassword: body.confirmPassword,
    });

    // Show the form again with the email the person typed (never the password).
    if (!result.ok) {
      return showForm(req, res, 'register', { email: result.email, errors: result.errors }, 400);
    }

    try {
      // A quick check first, so the slow hashing is not done for an email that is taken.
      if (await userRepository.findByEmail(result.email)) {
        return showForm(req, res, 'register', { email: result.email, errors: { email: EMAIL_TAKEN } }, 400);
      }

      // Only the hash is saved. The password itself is never saved or logged.
      const passwordHash = await hashPassword(body.password);
      const user = await userRepository.createUser({ email: result.email, passwordHash });

      // null means someone else saved this email a moment ago. The database decides.
      if (!user) {
        return showForm(req, res, 'register', { email: result.email, errors: { email: EMAIL_TAKEN } }, 400);
      }

      // Redirect, so that refreshing the page does not send the form again.
      return res.redirect(303, '/login?registered=1');
    } catch (err) {
      logger.error(err);
      return showForm(
        req,
        res,
        'register',
        { email: result.email, errors: { form: 'Something went wrong. Please try again.' } },
        500
      );
    }
  });

  // ---- Login -----------------------------------------------------------------

  router.get('/login', (req, res) => {
    if (isLoggedIn(req)) return res.redirect(303, '/');
    let notice = null;
    if (req.query.registered === '1') notice = 'Your account was created. You can now log in.';
    if (req.query.loggedout === '1') notice = 'You have been logged out.';
    return showForm(req, res, 'login', { notice });
  });

  // The limiter for wrong passwords runs before this (see app.js).
  router.post('/login', verifyCsrf, async (req, res) => {
    const body = req.body || {};
    const email = normalizeEmail(body.email);
    const password = typeof body.password === 'string' ? body.password : '';
    const wrong = () => showForm(req, res, 'login', { email, errors: { form: WRONG_LOGIN } }, 401);

    // Input that cannot be right is refused at once, without any hashing.
    // The message is the same as for a wrong password.
    if (!isValidEmail(email) || password.length === 0 || password.length > MAX_PASSWORD_LENGTH) {
      return wrong();
    }

    try {
      const user = await userRepository.findByEmail(email);
      // The check is always done, also when the email is unknown.
      const stored = user ? user.password_hash : await getDummyHash();
      const correct = await verifyPassword(password, stored);
      if (!user || !correct) return wrong();

      // The hash was made with older, weaker settings: save a new one. This must
      // never stop the login, so an error here is only logged.
      if (needsRehash(user.password_hash)) {
        try {
          await userRepository.updatePasswordHash(user.id, await hashPassword(password));
        } catch (err) {
          logger.error(err);
        }
      }

      // A new session id is made at login. An attacker who knew the old id
      // (session fixation) can then not use it.
      await callback(req.session, 'regenerate');
      req.session.userId = user.id;
      req.session.email = user.email;
      req.session.loginAt = Date.now();
      ensureCsrfToken(req);
      // Save now, so the next request (after the redirect) always finds the session.
      await callback(req.session, 'save');
      return res.redirect(303, '/');
    } catch (err) {
      logger.error(err);
      return showForm(req, res, 'login', { email, errors: { form: 'Something went wrong. Please try again.' } }, 500);
    }
  });

  // ---- Logout ----------------------------------------------------------------

  router.post('/logout', verifyCsrf, async (req, res) => {
    try {
      await callback(req.session, 'destroy'); // the session is deleted on the server too
      clearSessionCookie(res, config);
      return res.redirect(303, '/login?loggedout=1');
    } catch (err) {
      logger.error(err);
      return res.status(500).render('error', {
        title: 'Something went wrong',
        message: 'You could not be logged out. Please try again.',
      });
    }
  });

  return router;
}

module.exports = { createAuthRouter };