// Turns what the probes saw (see tlsProbe.js and httpProbe.js) into the result of criterion A16,
// "HTTPS enforcement and SSL certificate validity". This file has no network code: it only judges facts, so it is tested with
// made-up facts. A module only MEASURES: the score (0 to 5) is made later by the Scoring Engine.
//
// The measured value is the number of COUNTED checks that passed (A14 does the same). The framework names the criterion
// "HTTPS enforcement and SSL certificate validity", so four checks are counted: https, certificate, expiry and redirect.
// protocol and strength are still measured, but they are only extra information (saved in "extras", not counted): they are
// about the quality of the encryption, which the name of the criterion does not mention. The checks:
//   https         the page is served over HTTPS (the final address is https and a TLS connection works on port 443)
//   certificate   the certificate is valid and trusted: a trusted issuer, not expired, made for this website name
//   expiry        the certificate does not run out within the next 14 days
//   protocol      only modern TLS (1.2 or 1.3) is accepted: the connection uses it, and TLS 1.0 and 1.1 are refused
//   strength      the key is strong (RSA 2048 bits or more, or an elliptic curve of 256 bits or more) and the certificate is not
//                 signed with SHA-1 or MD5
//   redirect      a plain HTTP request is sent on to HTTPS (or nothing answers on port 80)
// A check that could not be tested (for example when our own program cannot try the old protocol versions, or the HTTP port did
// not answer in time) is "inconclusive": it is left out of the total, so the website is not blamed for it.
// "gate" tells the Scoring Engine what no other check can make good: "no-https" (no HTTPS at all) or "invalid-certificate".

const CHECKS = ['https', 'certificate', 'expiry', 'redirect']; // counted in the value
const EXTRA_CHECKS = ['protocol', 'strength']; // measured and saved, but not counted

const TITLES = {
  https: 'The page is served over HTTPS',
  certificate: 'The certificate is valid and trusted',
  expiry: 'The certificate does not expire within 14 days',
  protocol: 'Only modern TLS (1.2 or 1.3) is accepted',
  strength: 'The certificate key and signature are strong',
  redirect: 'Plain HTTP requests are sent on to HTTPS',
};

const SETTINGS = {
  expiryWarningDays: 14,
  minRsaBits: 2048,
  minCurveBits: 256,
};

const DAY_MS = 24 * 60 * 60 * 1000;
const MODERN_PROTOCOLS = ['TLSv1.2', 'TLSv1.3'];
const STRONG_CURVES = { prime256v1: 256, secp256r1: 256, secp384r1: 384, secp521r1: 521, 'P-256': 256, 'P-384': 384, 'P-521': 521, brainpoolP256r1: 256, brainpoolP384r1: 384, brainpoolP512r1: 512, secp256k1: 256 };

// What an authorization error of the TLS library means in plain words.
const AUTHORIZATION_REASONS = {
  CERT_HAS_EXPIRED: { code: 'expired', text: 'The certificate has expired.' },
  CERT_NOT_YET_VALID: { code: 'not-yet-valid', text: 'The certificate is not valid yet.' },
  DEPTH_ZERO_SELF_SIGNED_CERT: { code: 'self-signed', text: 'The certificate is self-signed: no trusted issuer has signed it.' },
  SELF_SIGNED_CERT_IN_CHAIN: { code: 'untrusted-issuer', text: 'The chain ends in a certificate that is not trusted.' },
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: { code: 'untrusted-issuer', text: 'The issuer of the certificate is not trusted.' },
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: { code: 'incomplete-chain', text: 'The website does not send the full certificate chain, so the certificate cannot be verified.' },
  ERR_TLS_CERT_ALTNAME_INVALID: { code: 'wrong-name', text: 'The certificate was not made for this website name.' },
  CERT_REVOKED: { code: 'revoked', text: 'The certificate has been revoked.' },
  CERT_UNTRUSTED: { code: 'untrusted-issuer', text: 'The certificate is not trusted.' },
  UNSPECIFIED: { code: 'weak-or-invalid', text: 'The certificate was refused by the security rules of the program (for example a weak key or signature).' },
};

const FAILURE_TEXTS = {
  refused: 'Nothing answers on the HTTPS port (443).',
  'no-tls': 'The HTTPS port answers, but not with TLS.',
  rejected: 'The HTTPS port refused the connection.',
  unreachable: 'The HTTPS port did not answer in time.',
  blocked: 'The address is not allowed.',
};

const pass = (extra = {}) => ({ passed: true, inconclusive: false, ...extra });
const fail = (reason, extra = {}) => ({ passed: false, inconclusive: false, reason, ...extra });
const unknown = (reason, extra = {}) => ({ passed: false, inconclusive: true, reason, ...extra });

// The day count until a date, rounded down (negative when the date has passed). null if the date is not known.
function daysUntil(isoDate, now) {
  const time = Date.parse(isoDate);
  if (!Number.isFinite(time)) return null;
  return Math.floor((time - now) / DAY_MS);
}

function authorizationReason(code) {
  return AUTHORIZATION_REASONS[code] || { code: 'untrusted', text: 'The certificate could not be verified.' };
}

function checkHttps(finalUrl, main) {
  if (!main || !main.connected) {
    const failure = main && main.failure;
    return fail(FAILURE_TEXTS[failure] || 'No HTTPS connection could be made.', { code: failure || 'unreachable' });
  }
  if (finalUrl.protocol !== 'https:') return fail('The page that is shown to the visitor is on plain HTTP.', { code: 'final-http' });
  return pass();
}

function checkCertificate(main) {
  if (!main || !main.connected) return fail('There is no HTTPS connection, so there is no certificate to check.', { code: 'no-https' });
  if (main.authorized) return pass();
  const reason = authorizationReason(main.authorizationError);
  return fail(reason.text, { code: reason.code, library: main.authorizationError });
}

function checkExpiry(main, now) {
  if (!main || !main.connected || !main.certificate) return fail('There is no certificate to check.', { code: 'no-https' });
  const days = daysUntil(main.certificate.validTo, now);
  if (days === null) return unknown('The end date of the certificate could not be read.', { code: 'unreadable' });
  if (days < 0) return fail('The certificate has expired.', { code: 'expired', daysLeft: days });
  if (days < SETTINGS.expiryWarningDays) return fail(`The certificate expires in ${days} day${days === 1 ? '' : 's'}.`, { code: 'expires-soon', daysLeft: days });
  return pass({ daysLeft: days });
}

// legacy: { tls10: 'accepted'|'refused'|'untested', tls11: ... }
function checkProtocol(main, legacy) {
  if (!main || !main.connected) return fail('There is no HTTPS connection.', { code: 'no-https' });
  const negotiated = main.protocol || '';
  if (!MODERN_PROTOCOLS.includes(negotiated)) return fail(`The connection uses ${negotiated || 'an unknown protocol'}, which is outdated.`, { code: 'outdated-negotiated', negotiated });
  const accepted = ['tls10', 'tls11'].filter((key) => legacy && legacy[key] === 'accepted');
  if (accepted.length > 0) {
    const names = accepted.map((key) => (key === 'tls10' ? 'TLS 1.0' : 'TLS 1.1'));
    return fail(`The website still accepts ${names.join(' and ')}, which are outdated.`, { code: 'legacy-accepted', negotiated, accepted });
  }
  const refused = ['tls10', 'tls11'].filter((key) => legacy && legacy[key] === 'refused');
  if (refused.length === 0) return unknown('Our program could not test whether the website still accepts TLS 1.0 and 1.1.', { code: 'legacy-untested', negotiated });
  return pass({ negotiated, ...(refused.length < 2 ? { note: 'One of the old versions could not be tested.' } : {}) });
}

function checkStrength(main) {
  if (!main || !main.connected) return fail('There is no HTTPS connection.', { code: 'no-https' });
  const cert = main.certificate;
  if (!cert || !cert.key || !cert.key.type) return unknown('The key of the certificate could not be read.', { code: 'unreadable' });
  const problems = [];
  const { type, bits, curve } = cert.key;
  if (type === 'rsa' || type === 'rsa-pss') {
    if (!Number.isInteger(bits)) return unknown('The size of the key could not be read.', { code: 'unreadable' });
    if (bits < SETTINGS.minRsaBits) problems.push({ code: 'weak-key', text: `The RSA key has only ${bits} bits (at least ${SETTINGS.minRsaBits} are needed).` });
  } else if (type === 'ec') {
    const curveBits = STRONG_CURVES[curve];
    if (!curveBits || curveBits < SETTINGS.minCurveBits) problems.push({ code: 'weak-key', text: `The elliptic curve ${curve || 'of the key'} is too small or unknown.` });
  } else if (type !== 'ed25519' && type !== 'ed448') {
    problems.push({ code: 'weak-key', text: `The key type ${type} is not accepted.` });
  }
  const signature = cert.signature;
  if (signature && signature.weak === true) problems.push({ code: 'weak-signature', text: `The certificate is signed with ${signature.name} (SHA-1 or older), which is not safe.` });
  if (problems.length > 0) return fail(problems.map((problem) => problem.text).join(' '), { code: problems[0].code, problems: problems.map((problem) => problem.code) });
  return pass(signature && signature.name === null ? { note: 'The signature algorithm is not known to this program.' } : {});
}

function checkRedirect(http) {
  if (!http) return unknown('The plain HTTP request was not tested.', { code: 'not-tested' });
  switch (http.kind) {
    case 'redirects-to-https':
      return pass({ kind: http.kind });
    case 'not-listening':
      return pass({ kind: http.kind, note: 'Nothing answers on the plain HTTP port, so no visitor is served without HTTPS (but a visitor who types http:// gets no answer).' });
    case 'serves-http':
      return fail('The website answers a plain HTTP request with a page, instead of sending the visitor to HTTPS.', { code: http.kind, kind: http.kind });
    case 'redirects-to-http':
      return fail('The plain HTTP request is sent on, but never to an HTTPS address.', { code: http.kind, kind: http.kind });
    default:
      return unknown('The plain HTTP request could not be tested (no answer in time).', { code: http.kind || 'unknown', kind: http.kind });
  }
}

// The facts about the certificate that are shown to the person (all texts are already cut and cleaned by tlsProbe.js).
function certificateFacts(main, now) {
  if (!main || !main.connected || !main.certificate) return null;
  const cert = main.certificate;
  return {
    subject: cert.subject,
    issuer: cert.issuer,
    validFrom: cert.validFrom,
    validTo: cert.validTo,
    daysLeft: daysUntil(cert.validTo, now),
    alternativeNames: cert.alternativeNames,
    alternativeNameCount: cert.alternativeNameCount,
    key: cert.key,
    signature: cert.signature ? { name: cert.signature.name, oid: cert.signature.oid } : null,
    fingerprint256: cert.fingerprint256,
    chainLength: main.chainLength,
  };
}

// The judgement. Input: { finalUrl (a URL object), main (the result of probeTls), legacy ({tls10, tls11}), http (the result of probeHttp), now (ms) }.
// Output: { measuredValue, measurement (with the checks and the gate), certificate, tls, redirect } or null when nothing can be told (the website did not answer at all).
function analyze({ finalUrl, main, legacy, http, now = Date.now() }) {
  // The website did not answer on either port, so we cannot say that it has no HTTPS: the test could not be made.
  const httpsUnknown = main && !main.connected && main.failure === 'unreachable';
  const httpUnknown = !http || http.kind === 'unknown';
  if (httpsUnknown && httpUnknown) return null;

  const checks = {
    https: checkHttps(finalUrl, main),
    certificate: checkCertificate(main),
    expiry: checkExpiry(main, now),
    protocol: checkProtocol(main, legacy),
    strength: checkStrength(main),
    redirect: checkRedirect(http),
  };
  for (const name of [...CHECKS, ...EXTRA_CHECKS]) checks[name].title = TITLES[name];
  const extras = Object.fromEntries(EXTRA_CHECKS.map((name) => [name, checks[name]]));
  const counted = CHECKS.filter((name) => !checks[name].inconclusive);
  const passed = counted.filter((name) => checks[name].passed).length;

  let gate = 'ok';
  if (!main || !main.connected) gate = 'no-https';
  else if (!main.authorized) gate = 'invalid-certificate';

  return {
    measuredValue: passed,
    measurement: {
      unit: 'checks',
      metric: 'tls-checks',
      applicable: true,
      passed,
      total: counted.length,
      checks: Object.fromEntries(CHECKS.map((name) => [name, checks[name]])),
      extras,
      gate,
    },
    certificate: certificateFacts(main, now),
    tls: main && main.connected ? { protocol: main.protocol, cipher: main.cipher, authorized: main.authorized, authorizationError: main.authorizationError, legacy: legacy || null } : { connected: false, failure: main ? main.failure : null, code: main ? main.code : null },
    redirect: http ? { kind: http.kind, status: http.status, hops: http.hops, finalUrl: http.finalUrl || null } : null,
  };
}

module.exports = { analyze, CHECKS, EXTRA_CHECKS, TITLES, SETTINGS, AUTHORIZATION_REASONS, daysUntil };
