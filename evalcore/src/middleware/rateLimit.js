const rateLimit = require('express-rate-limit');
const { ipKeyGenerator } = require('express-rate-limit');
const { ensureCsrfToken } = require('./csrf');

const MINUTE = 60 * 1000;

// The default limits. Each address (IP) gets its own count.
const DEFAULT_LIMITS = {
  // Starting a scan is expensive, so it has a strict limit.
  scan: { windowMs: 15 * MINUTE, limit: 10 },
  // All other requests have a generous limit. The status page asks for an update
  // every 2 seconds while a scan runs, so this must not be too low.
  general: { windowMs: 15 * MINUTE, limit: 600 },
  // Wrong passwords. Only failed logins are counted, so a person who
  // logs in correctly is never blocked. This slows down password guessing.
  login: { windowMs: 15 * MINUTE, limit: 10 },
  // Registration is slow on purpose (password hashing), so it has a limit too.
  register: { windowMs: 60 * MINUTE, limit: 10 },
  // Making a PDF starts a Chrome, so it has a limit too. It is counted for each person.
  pdf: { windowMs: 15 * MINUTE, limit: 10 },
};

// Builds the limiters. The limits can be changed, so the tests can use small numbers.
function createLimiters(limits = {}) {
  const scan = { ...DEFAULT_LIMITS.scan, ...limits.scan };
  const general = { ...DEFAULT_LIMITS.general, ...limits.general };
  const login = { ...DEFAULT_LIMITS.login, ...limits.login };
  const register = { ...DEFAULT_LIMITS.register, ...limits.register };
  const pdf = { ...DEFAULT_LIMITS.pdf, ...limits.pdf };

  // "draft-7" sends the standard RateLimit headers, so a client can see how many
  // requests are left. A refused request also gets a Retry-After header.
  const common = { standardHeaders: 'draft-7', legacyHeaders: false };

  const generalLimiter = rateLimit({
    ...common,
    ...general,
    handler: (req, res) => {
      res
        .status(429)
        .type('text/plain')
        .send('Too many requests. Please wait a few minutes and try again.');
    },
  });

  // This one is used on the form. The user sees the form again, with a message
  // and with the address still in the box.
  // The count belongs to the logged-in person, so changing the IP address
  // does not give more scans. (Without a login, the IP address is used.)
  const scanLimiter = rateLimit({
    ...common,
    ...scan,
    keyGenerator: (req) =>
      req.session && req.session.userId !== undefined
        ? `user:${req.session.userId}`
        : ipKeyGenerator(req.ip),
    handler: (req, res) => {
      const url = typeof req.body?.url === 'string' ? req.body.url.slice(0, 2048) : '';
      res.status(429).render('index', {
        error: 'You have started too many scans. Please wait a few minutes and try again.',
        url,
      });
    },
  });

  // The PDF download. Counted for each logged-in person (the route needs a login first).
  const pdfLimiter = rateLimit({
    ...common,
    ...pdf,
    keyGenerator: (req) =>
      req.session && req.session.userId !== undefined
        ? `user:${req.session.userId}`
        : ipKeyGenerator(req.ip),
    handler: (req, res) => {
      res
        .status(429)
        .type('text/plain')
        .send('You have made too many PDF reports. Please wait a few minutes and try again.');
    },
  });

  // The login and registration forms: show the form again with a message. The form
  // needs its token, so the token is added here.
  function formLimiter(settings, view, message, extra = {}) {
    return rateLimit({
      ...common,
      ...settings,
      ...extra,
      handler: (req, res) => {
        if (req.session) res.locals.csrfToken = ensureCsrfToken(req);
        const email = typeof req.body?.email === 'string' ? req.body.email.trim().slice(0, 254) : '';
        res.status(429).render(view, { email, errors: { form: message }, notice: null });
      },
    });
  }

  const loginLimiter = formLimiter(
    login,
    'login',
    'Too many login attempts. Please wait a few minutes and try again.',
    { skipSuccessfulRequests: true }
  );
  const registerLimiter = formLimiter(
    register,
    'register',
    'Too many accounts were created from this address. Please try again later.'
  );

  return { general: generalLimiter, scan: scanLimiter, login: loginLimiter, register: registerLimiter, pdf: pdfLimiter };
}

module.exports = { createLimiters, DEFAULT_LIMITS };