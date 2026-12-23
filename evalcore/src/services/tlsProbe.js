// Opens a TLS connection to a website, looks at the certificate and at the protocol, and closes it again.
// Nothing is sent after the handshake, and no page is downloaded.
//
// The connection is checked, but not stopped, when the certificate is wrong: we want to SEE the certificate to tell what is
// wrong with it (expired, wrong name, self-signed ...). So the result says "authorized: false" and why.
//
// Safety (the same rules as the rest of the project): the name is looked up with safeLookup (a blocked address is refused at the
// moment of connecting, so a website cannot show a public address first and an internal one later), an address that is a number is
// checked here too, every connection has a time limit, and the socket is closed at once. Nothing from the website is trusted:
// all texts are cut and cleaned before they leave this file.
const tls = require('tls');
const net = require('net');
const crypto = require('crypto');
const { safeLookup, isBlockedIp } = require('./ssrfGuard');
const { UserError } = require('./errors');

const TLS_PROBE = {
  timeoutMs: 8000, // the most time for one connection, handshake included
  port: 443,
  maxTextLength: 200, // texts that come from the certificate are cut to this length
  maxNames: 20, // the most alternative names that are kept
};

// Old protocol versions are tried with a security level of 0, because the program itself refuses them otherwise.
const LEGACY_VERSIONS = {
  tls10: { minVersion: 'TLSv1', maxVersion: 'TLSv1', ciphers: 'ALL:@SECLEVEL=0' },
  tls11: { minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1', ciphers: 'ALL:@SECLEVEL=0' },
};

// What a failed connection means.
//   unreachable   no answer at all (time ran out, name not found, network error): we cannot tell if there is HTTPS
//   refused       the port is closed
//   no-tls        the port answers, but not with TLS (for example plain HTTP on port 443)
//   rejected      a TLS answer that refuses this protocol version or this handshake
//   blocked       our own safety rules refused the address
const REFUSED_PORT_CODES = ['ECONNREFUSED'];
const NO_TLS_CODES = ['ERR_SSL_WRONG_VERSION_NUMBER', 'ERR_SSL_PACKET_LENGTH_TOO_LONG', 'ERR_SSL_HTTP_REQUEST', 'ERR_SSL_HTTPS_PROXY_REQUEST', 'ERR_SSL_UNKNOWN_PROTOCOL'];
const REJECTED_CODES = [
  'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION',
  'ERR_SSL_UNSUPPORTED_PROTOCOL',
  'ERR_SSL_SSLV3_ALERT_HANDSHAKE_FAILURE',
  'ERR_SSL_TLSV1_ALERT_INTERNAL_ERROR',
  'ERR_SSL_TLSV1_ALERT_INSUFFICIENT_SECURITY',
  'ERR_SSL_NO_SHARED_CIPHER',
  'ERR_SSL_NO_CIPHERS_AVAILABLE',
  'ERR_SSL_VERSION_TOO_LOW',
  'ERR_SSL_UNEXPECTED_MESSAGE',
  'ECONNRESET',
  'EPIPE',
];

function classifyTlsError(err) {
  if (err instanceof UserError) return 'blocked';
  const code = err && err.code;
  if (REFUSED_PORT_CODES.includes(code)) return 'refused';
  if (NO_TLS_CODES.includes(code)) return 'no-tls';
  if (REJECTED_CODES.includes(code)) return 'rejected';
  return 'unreachable';
}

// Cuts a text that comes from the website and removes control characters.
function clean(value, max = TLS_PROBE.maxTextLength) {
  // eslint-disable-next-line no-control-regex
  const text = typeof value === 'string' ? value.replace(/[\u0000-\u001F\u007F]/g, ' ').trim() : '';
  return text.length > max ? `${text.slice(0, max)}...` : text;
}

// ---- the signature algorithm of a certificate (read from the certificate itself: Node does not give it) ----------------------

// Reads one DER element at "offset": { tag, start, end (of the content), next }.
function readDer(buffer, offset) {
  if (offset + 2 > buffer.length) return null;
  const tag = buffer[offset];
  let length = buffer[offset + 1];
  let start = offset + 2;
  if (length & 0x80) {
    const count = length & 0x7f;
    if (count === 0 || count > 4 || start + count > buffer.length) return null;
    length = 0;
    for (let i = 0; i < count; i += 1) length = length * 256 + buffer[start + i];
    start += count;
  }
  const end = start + length;
  if (end > buffer.length) return null;
  return { tag, start, end, next: end };
}

function oidToString(buffer, start, end) {
  if (end <= start) return '';
  const parts = [];
  const first = buffer[start];
  parts.push(Math.floor(first / 40), first % 40);
  let value = 0;
  for (let i = start + 1; i < end; i += 1) {
    value = value * 128 + (buffer[i] & 0x7f);
    if (!(buffer[i] & 0x80)) {
      parts.push(value);
      value = 0;
    }
  }
  return parts.join('.');
}

const SIGNATURE_NAMES = {
  '1.2.840.113549.1.1.2': { name: 'md2WithRSA', weak: true },
  '1.2.840.113549.1.1.4': { name: 'md5WithRSA', weak: true },
  '1.2.840.113549.1.1.5': { name: 'sha1WithRSA', weak: true },
  '1.3.14.3.2.29': { name: 'sha1WithRSA', weak: true },
  '1.2.840.113549.1.1.11': { name: 'sha256WithRSA', weak: false },
  '1.2.840.113549.1.1.12': { name: 'sha384WithRSA', weak: false },
  '1.2.840.113549.1.1.13': { name: 'sha512WithRSA', weak: false },
  '1.2.840.113549.1.1.10': { name: 'RSASSA-PSS', weak: false },
  '1.2.840.10045.4.1': { name: 'ecdsaWithSHA1', weak: true },
  '1.2.840.10045.4.3.2': { name: 'ecdsaWithSHA256', weak: false },
  '1.2.840.10045.4.3.3': { name: 'ecdsaWithSHA384', weak: false },
  '1.2.840.10045.4.3.4': { name: 'ecdsaWithSHA512', weak: false },
  '1.3.101.112': { name: 'Ed25519', weak: false },
  '1.3.101.113': { name: 'Ed448', weak: false },
};

// The signature algorithm of a certificate (a DER buffer): { oid, name, weak }, or null if it cannot be read.
// Certificate ::= SEQUENCE { tbsCertificate, signatureAlgorithm (SEQUENCE { OID ... }), signatureValue }
function signatureAlgorithmOf(der) {
  try {
    if (!Buffer.isBuffer(der)) return null;
    const certificate = readDer(der, 0);
    if (!certificate || certificate.tag !== 0x30) return null;
    const tbs = readDer(der, certificate.start);
    if (!tbs || tbs.tag !== 0x30) return null;
    const algorithm = readDer(der, tbs.next);
    if (!algorithm || algorithm.tag !== 0x30) return null;
    const oid = readDer(der, algorithm.start);
    if (!oid || oid.tag !== 0x06) return null;
    const text = oidToString(der, oid.start, oid.end);
    const known = SIGNATURE_NAMES[text];
    return known ? { oid: text, name: known.name, weak: known.weak } : { oid: text, name: null, weak: null };
  } catch (err) {
    return null;
  }
}

// ---- the certificate ---------------------------------------------------------------------------------------------------------

const nameOf = (value) => {
  // Node writes a name as lines "CN=...\nO=..." : the common name (CN) and the organisation (O) are what a person needs.
  const text = typeof value === 'string' ? value : '';
  const find = (key) => {
    const line = text.split('\n').find((entry) => entry.startsWith(`${key}=`));
    return line ? clean(line.slice(key.length + 1), 120) : '';
  };
  return { commonName: find('CN'), organization: find('O') };
};

// The facts of one certificate (a DER buffer) that the checks need. Never throws: a certificate that cannot be read gives null.
function describeCertificate(der) {
  try {
    const cert = new crypto.X509Certificate(der);
    const key = cert.publicKey;
    const details = key.asymmetricKeyDetails || {};
    const validFrom = Date.parse(cert.validFrom);
    const validTo = Date.parse(cert.validTo);
    const alternativeNames = typeof cert.subjectAltName === 'string' ? cert.subjectAltName.split(',').map((entry) => clean(entry.trim().replace(/^DNS:|^IP Address:/, ''), 120)).filter(Boolean) : [];
    return {
      subject: nameOf(cert.subject),
      issuer: nameOf(cert.issuer),
      validFrom: Number.isFinite(validFrom) ? new Date(validFrom).toISOString() : null,
      validTo: Number.isFinite(validTo) ? new Date(validTo).toISOString() : null,
      alternativeNames: alternativeNames.slice(0, TLS_PROBE.maxNames),
      alternativeNameCount: alternativeNames.length,
      key: { type: key.asymmetricKeyType || null, bits: Number.isInteger(details.modulusLength) ? details.modulusLength : null, curve: details.namedCurve || null },
      signature: signatureAlgorithmOf(der),
      fingerprint256: clean(cert.fingerprint256, 100),
      selfIssued: cert.subject === cert.issuer,
    };
  } catch (err) {
    return null;
  }
}

// How many certificates the server sent (the chain that the server presents), counted from the top.
function chainLength(peer) {
  let count = 0;
  const seen = new Set();
  let current = peer;
  while (current && typeof current === 'object' && !seen.has(current) && count < 10) {
    seen.add(current);
    count += 1;
    current = current.issuerCertificate;
  }
  return count;
}

// ---- the probe ------------------------------------------------------------------------------------------------------------------

// Opens one TLS connection.
//   host          the website name (also sent as the server name, so the right certificate is shown)
//   options.port, options.timeoutMs     replace TLS_PROBE (for the tests)
//   options.legacy                      'tls10' or 'tls11': try only that old protocol version
//   options.lookup, options.isBlocked   replace the safe lookup and the address check (only for the tests)
//   options.ca                          extra trusted certificates (only for the tests: the real program never sets it)
// Returns { connected: true, protocol, cipher, authorized, authorizationError, certificate, chainLength }
//       or { connected: false, failure: 'unreachable'|'refused'|'no-tls'|'rejected'|'blocked', code }
function probeTls(host, options = {}) {
  const port = options.port || TLS_PROBE.port;
  const timeoutMs = options.timeoutMs || TLS_PROBE.timeoutMs;
  const lookup = options.lookup || safeLookup;
  const isBlocked = options.isBlocked || isBlockedIp;
  const name = String(host).replace(/^\[|\]$/g, '');

  return new Promise((resolve) => {
    let done = false;
    let socket = null;
    const finish = (result) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (socket) socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => finish({ connected: false, failure: 'unreachable', code: 'TIMEOUT' }), timeoutMs);

    // Node does not use our safe lookup when the address is already a number, so a number is checked here.
    if (net.isIP(name) && isBlocked(name)) {
      return finish({ connected: false, failure: 'blocked', code: 'BLOCKED' });
    }

    const legacy = options.legacy ? LEGACY_VERSIONS[options.legacy] : null;
    try {
      socket = tls.connect({
        host: name,
        port,
        // An address that is a number cannot be used as a server name.
        servername: net.isIP(name) ? undefined : name,
        rejectUnauthorized: false,
        lookup,
        ...(legacy || {}),
        ...(options.ca ? { ca: options.ca } : {}),
      });
    } catch (err) {
      return finish({ connected: false, failure: classifyTlsError(err), code: clean(err && err.code, 60) || 'ERROR' });
    }
    socket.on('secureConnect', () => {
      let result;
      try {
        const peer = socket.getPeerCertificate(true);
        const cipher = socket.getCipher();
        result = {
          connected: true,
          protocol: clean(socket.getProtocol() || '', 20),
          cipher: clean((cipher && cipher.name) || '', 60),
          authorized: socket.authorized === true,
          authorizationError: socket.authorized === true ? null : clean(String(socket.authorizationError || 'UNKNOWN'), 80),
          certificate: peer && peer.raw ? describeCertificate(peer.raw) : null,
          chainLength: chainLength(peer),
        };
      } catch (err) {
        result = { connected: false, failure: 'unreachable', code: 'READ_ERROR' };
      }
      finish(result);
    });
    socket.on('error', (err) => finish({ connected: false, failure: classifyTlsError(err), code: clean(err && err.code, 60) || 'ERROR' }));
    return undefined;
  });
}

module.exports = { probeTls, describeCertificate, signatureAlgorithmOf, classifyTlsError, chainLength, clean, TLS_PROBE, LEGACY_VERSIONS };
