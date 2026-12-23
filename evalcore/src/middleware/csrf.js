const crypto = require('crypto');

// Protection against CSRF (a bad site that makes the browser of a
// logged-in person send a request to EvalCore).
//
// Every form contains a secret token that is also kept in the session. A form
// without the right token is refused. A bad site cannot read the token, so it
// cannot build a valid form.

// Makes the token for this session the first time, and returns it.
function ensureCsrfToken(req) {
  if (!req.session.csrfToken) {
    req.session.csrfToken = crypto.randomBytes(32).toString('hex');
  }
  return req.session.csrfToken;
}

// Compares two texts in the same time whatever the difference is.
function tokensMatch(sent, expected) {
  if (typeof sent !== 'string' || typeof expected !== 'string') return false;
  const a = Buffer.from(sent);
  const b = Buffer.from(expected);
  return a.length === b.length && a.length > 0 && crypto.timingSafeEqual(a, b);
}

function reject(res) {
  return res.status(403).render('error', {
    title: 'Request not accepted',
    message: 'The form could not be checked. Go back, reload the page and try again.',
  });
}

// Put this before the handler of every route that changes something (POST).
function verifyCsrf(req, res, next) {
  // A modern browser says which site started the request. "cross-site" is refused at once.
  if (req.get('sec-fetch-site') === 'cross-site') return reject(res);

  const sent = req.body && typeof req.body._csrf === 'string' ? req.body._csrf : '';
  const expected = req.session && req.session.csrfToken;
  if (!tokensMatch(sent, expected)) return reject(res);
  return next();
}

module.exports = { ensureCsrfToken, verifyCsrf, tokensMatch };