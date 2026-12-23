// In production, every request that came over http is sent to the https address.
// In development (on your own computer) this does nothing.
function createHttpsOnly({ production, publicHost }) {
  if (!production) {
    return (req, res, next) => next();
  }

  return (req, res, next) => {
    // req.secure is true when the request came over https. Behind a proxy that
    // handles https, it is true only if TRUST_PROXY is set correctly.
    if (req.secure) {
      return next();
    }
    // We use our own host name from the settings, and never the Host header of the
    // request, because a visitor can send any Host header they like.
    // 308 keeps the method, so a form that was sent with POST is sent again with POST.
    return res.redirect(308, `https://${publicHost}${req.originalUrl}`);
  };
}

module.exports = { createHttpsOnly };