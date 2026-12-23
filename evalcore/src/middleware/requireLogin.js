// Protects a route. A person who is not logged in cannot use it.
//
//   requireLogin()                 a page: the person is sent to the login page
//   requireLogin({ json: true })   an answer for a script: 401 with a short JSON message
function requireLogin({ json = false } = {}) {
  return function requireLoginMiddleware(req, res, next) {
    if (req.session && req.session.userId !== undefined) return next();
    if (json) return res.status(401).json({ error: 'login_required' });
    return res.redirect(303, '/login');
  };
}

module.exports = { requireLogin };
