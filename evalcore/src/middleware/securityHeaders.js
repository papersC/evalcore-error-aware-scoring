const helmet = require('helmet');

// Adds the security headers to every answer of the server.
// "production" is true when the program runs on the real server (with HTTPS).
function createSecurityHeaders({ production = false } = {}) {
  const directives = {
    defaultSrc: ["'self'"],          // By default, load things only from our own site.
    scriptSrc: ["'self'"],           // Scripts only from our own files (no inline scripts).
    styleSrc: ["'self'"],            // Styles only from our own files (no inline styles).
    imgSrc: ["'self'", 'data:'],
    connectSrc: ["'self'"],          // The status page may only talk to our own server.
    objectSrc: ["'none'"],           // No plug-ins.
    baseUri: ["'self'"],
    formAction: ["'self'"],          // Our form can only send data to our own site.
    frameAncestors: ["'none'"],      // Nobody can show our pages inside a frame.
  };

  // This tells the browser to change http:// links to https://. It is only for the
  // real server, because on http://localhost it would break the style sheet.
  if (production) {
    directives.upgradeInsecureRequests = [];
  }

  const helmetMiddleware = helmet({
    contentSecurityPolicy: { useDefaults: false, directives },
    frameguard: { action: 'deny' },       // X-Frame-Options, for old browsers.
    referrerPolicy: { policy: 'no-referrer' }, // The address of a scan is never sent to other sites.
    // HSTS makes the browser use only https for our site. It is ignored on http,
    // and on localhost it could affect other projects, so it is only for production.
    strictTransportSecurity: production
      ? { maxAge: 15552000, includeSubDomains: false } // 180 days
      : false,
  });

  // Turns off browser features that EvalCore does not use.
  function permissionsPolicy(req, res, next) {
    res.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    next();
  }

  return [helmetMiddleware, permissionsPolicy];
}

module.exports = { createSecurityHeaders };