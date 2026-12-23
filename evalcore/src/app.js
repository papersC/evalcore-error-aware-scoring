const express = require('express');
const path = require('path');
const { createScanRouter } = require('./routes/scan');
const { createAuthRouter } = require('./routes/auth');
const { createLimiters } = require('./middleware/rateLimit');
const { createSecurityHeaders } = require('./middleware/securityHeaders');
const { createHttpsOnly } = require('./middleware/httpsOnly');
const { createSessionMiddleware, attachUser } = require('./middleware/session');
const { requireLogin } = require('./middleware/requireLogin');
const { loadConfig } = require('./config');
const viewHelpers = require('./viewHelpers');

// The routers, the limiters and the settings can be replaced, so the tests can use fake parts.
function createApp({
  config = loadConfig(),
  secrets = {}, // secret values are kept apart from the normal settings. server.js gives the checked ones.
  authRouter = createAuthRouter({ config }),
  scanRouter = createScanRouter(),
  limiters = createLimiters(),
  logger = console, // server.js gives a logger that hides the secret values
  sessionStore, // server.js gives the PostgreSQL store. Without one, the memory is used (tests).
} = {}) {
  const app = express();

  // How many proxies are in front of the program. This makes the IP
  // address of the visitor and the "https" check correct on a real server.
  app.set('trust proxy', config.trustProxy);

  // Do not tell visitors that the site runs on Express.
  app.disable('x-powered-by');

  // In production, send http requests to https. This is the first
  // step, so an http request is never answered with a page.
  app.use(createHttpsOnly(config));

  // Security headers. They are before everything else, so every answer
  // has them, including the style sheet, the script and the error pages.
  app.use(createSecurityHeaders({ production: config.production }));

  // Use EJS for the pages and look for them in src/views.
  app.set('view engine', 'ejs');
  app.set('views', path.join(__dirname, 'views'));
  // The helpers of the pages (icons, rating classes, bar widths).
  Object.assign(app.locals, viewHelpers);

  // Read the data sent by HTML forms.
  app.use(express.urlencoded({ extended: false }));

  // Serve the files in the public folder (the style sheet and the script).
  app.use(express.static(path.join(__dirname, '..', 'public')));

  // Limit how often one address (IP) can send requests.
  // This comes after the style sheet and script, so loading them is not counted.
  app.use(limiters.general);

  // Sessions (who is logged in). This comes after the general limiter,
  // so a flood of requests is stopped before the session store is used.
  app.use(createSessionMiddleware({ config, secrets, store: sessionStore }));
  app.use(attachUser);

  // These routes have their own, stricter limits. Starting a scan needs a login first,
  // so a visitor who is not logged in does not use up the limit.
  app.post('/scan', requireLogin(), limiters.scan);
  app.get('/scan/:id/report.pdf', requireLogin(), limiters.pdf);
  app.post('/login', limiters.login);
  app.post('/register', limiters.register);

  // The home page is in the scan router (it shows the recent scans of the person).

  // Registration, login and logout.
  app.use(authRouter);

  // The scan routes. They need a login.
  app.use(scanRouter);

  // If anything unexpected goes wrong, show a short message and never the details.
  app.use((err, req, res, next) => {
    logger.error(err);
    res.status(500).send('Something went wrong. Please try again.');
  });

  return app;
}

module.exports = { createApp };