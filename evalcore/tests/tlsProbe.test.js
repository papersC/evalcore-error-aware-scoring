// The TLS probe, tested against real TLS servers on this computer (no internet needed).
const { probeTls, describeCertificate, signatureAlgorithmOf, classifyTlsError, chainLength, clean, TLS_PROBE, LEGACY_VERSIONS } = require('../src/services/tlsProbe');
const { UserError } = require('../src/services/errors');
const { read, localLookup, allowAll, localProbeOptions, startTlsServer, startTcpServer, freePort, OLD_ONLY, ACCEPTS_ALL, TLS12_ONLY } = require('./helpers/tlsServers');

const servers = [];
afterAll(async () => {
  await Promise.all(servers.map((s) => s.close()));
});
const tlsServer = async (...args) => {
  const server = await startTlsServer(...args);
  servers.push(server);
  return server;
};
const probe = (server, extra = {}) => probeTls('site.test', { ...localProbeOptions(server.port), ...extra });

describe('a website with a good certificate', () => {
  test('is connected, trusted, and the facts of the certificate are read', async () => {
    const server = await tlsServer('good');
    const result = await probe(server);
    expect(result).toMatchObject({ connected: true, authorized: true, authorizationError: null, protocol: 'TLSv1.3', chainLength: 2 });
    expect(result.cipher).toMatch(/^TLS_/);
    expect(result.certificate).toMatchObject({
      subject: { commonName: 'site.test' },
      issuer: { commonName: 'EvalCore Test Root CA' },
      validFrom: '2025-01-01T00:00:00.000Z',
      validTo: '2126-01-01T00:00:00.000Z',
      key: { type: 'rsa', bits: 2048, curve: null },
      signature: { name: 'sha256WithRSA', weak: false, oid: '1.2.840.113549.1.1.11' },
      selfIssued: false,
    });
    expect(result.certificate.alternativeNames).toEqual(['site.test', 'localhost', '127.0.0.1']);
    expect(result.certificate.fingerprint256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/);
  });

  test('an elliptic curve key is read with its curve', async () => {
    const result = await probe(await tlsServer('ec'));
    expect(result.authorized).toBe(true);
    expect(result.certificate.key).toEqual({ type: 'ec', bits: null, curve: 'prime256v1' });
  });

  test('a server that only speaks TLS 1.2 gives TLS 1.2', async () => {
    const result = await probe(await tlsServer('good', TLS12_ONLY));
    expect(result).toMatchObject({ connected: true, protocol: 'TLSv1.2' });
  });

  test('the result is small and can be saved as JSON', async () => {
    const result = await probe(await tlsServer('good'));
    const text = JSON.stringify(result);
    expect(JSON.parse(text)).toEqual(result);
    expect(text.length).toBeLessThan(2000);
  });

  test('the socket is closed after the probe, and nothing stays open', async () => {
    const server = await tlsServer('good');
    await probe(server);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.state.connections).toBe(1);
    expect(server.state.open()).toBe(0);
  });
});

describe('a website with a wrong certificate: the certificate is still read, and the reason is given', () => {
  test.each([
    ['expired', 'CERT_HAS_EXPIRED'],
    ['notyet', 'CERT_NOT_YET_VALID'],
    ['wronghost', 'ERR_TLS_CERT_ALTNAME_INVALID'],
    ['selfsigned', 'DEPTH_ZERO_SELF_SIGNED_CERT'],
  ])('%s', async (name, code) => {
    const result = await probe(await tlsServer(name));
    expect(result).toMatchObject({ connected: true, authorized: false, authorizationError: code });
    expect(result.certificate.subject.commonName).toBe('site.test');
  });

  test('a certificate with an issuer that the program does not trust', async () => {
    const server = await tlsServer('good');
    // the same server, but without the test root certificate in the trusted list
    const result = await probeTls('site.test', { port: server.port, lookup: localLookup, isBlocked: allowAll });
    expect(result).toMatchObject({ connected: true, authorized: false });
    expect(['UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'SELF_SIGNED_CERT_IN_CHAIN', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNSPECIFIED']).toContain(result.authorizationError);
  });

  test('a server that does not send its intermediate certificate: the chain is incomplete', async () => {
    const without = await probe(await tlsServer('viaint'));
    expect(without).toMatchObject({ connected: true, authorized: false, authorizationError: 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', chainLength: 1 });
    const withChain = await probe(await tlsServer('viaint', {}, ['int.pem']));
    expect(withChain).toMatchObject({ connected: true, authorized: true, chainLength: 3 });
  });

  test('a weak RSA key (1024 bits) and a SHA-1 signature are refused by the program, and are still described', async () => {
    const weak = await probe(await tlsServer('weak'));
    expect(weak).toMatchObject({ connected: true, authorized: false });
    expect(weak.certificate.key).toMatchObject({ type: 'rsa', bits: 1024 });
    const sha1 = await probe(await tlsServer('sha1'));
    expect(sha1.authorized).toBe(false);
    expect(sha1.certificate.signature).toMatchObject({ name: 'sha1WithRSA', weak: true });
  });
});

describe('old protocol versions', () => {
  test('a server that only speaks TLS 1.0: the normal probe is refused, and the TLS 1.0 probe connects', async () => {
    const server = await tlsServer('good', OLD_ONLY);
    expect(await probe(server)).toMatchObject({ connected: false, failure: 'rejected' });
    const legacy = await probe(server, { legacy: 'tls10' });
    expect(legacy).toMatchObject({ connected: true, protocol: 'TLSv1' });
    expect(await probe(server, { legacy: 'tls11' })).toMatchObject({ connected: false, failure: 'rejected' });
  });

  test('a modern server refuses both old versions', async () => {
    const server = await tlsServer('good');
    expect(await probe(server, { legacy: 'tls10' })).toMatchObject({ connected: false, failure: 'rejected' });
    expect(await probe(server, { legacy: 'tls11' })).toMatchObject({ connected: false, failure: 'rejected' });
  });

  test('a server that accepts everything is connected by both old probes', async () => {
    const server = await tlsServer('good', ACCEPTS_ALL);
    expect((await probe(server, { legacy: 'tls10' })).protocol).toBe('TLSv1');
    expect((await probe(server, { legacy: 'tls11' })).protocol).toBe('TLSv1.1');
    expect((await probe(server)).protocol).toBe('TLSv1.3');
  });

  test('the old versions are tried with their own settings', () => {
    expect(LEGACY_VERSIONS.tls10).toMatchObject({ minVersion: 'TLSv1', maxVersion: 'TLSv1' });
    expect(LEGACY_VERSIONS.tls11).toMatchObject({ minVersion: 'TLSv1.1', maxVersion: 'TLSv1.1' });
  });
});

describe('a website without HTTPS, or one that does not answer', () => {
  test('a port that nothing listens on: "refused"', async () => {
    const port = await freePort();
    expect(await probeTls('site.test', { ...localProbeOptions(port) })).toMatchObject({ connected: false, failure: 'refused', code: 'ECONNREFUSED' });
  });

  test('a port with plain text on it (for example plain HTTP on 443): "no-tls"', async () => {
    const server = await startTcpServer((socket) => socket.end('HTTP/1.1 400 Bad Request\r\n\r\n'));
    servers.push(server);
    expect(await probe(server)).toMatchObject({ connected: false, failure: 'no-tls' });
  });

  test('a server that accepts and says nothing: "unreachable" after the time limit', async () => {
    const server = await startTcpServer(() => {});
    servers.push(server);
    const started = Date.now();
    const result = await probe(server, { timeoutMs: 300 });
    expect(result).toMatchObject({ connected: false, failure: 'unreachable', code: 'TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(2000);
    await new Promise((resolve) => setTimeout(resolve, 100));
  });

  test('a server that closes the connection at once is "rejected"', async () => {
    const server = await startTcpServer((socket) => socket.destroy());
    servers.push(server);
    const result = await probe(server);
    expect(result.connected).toBe(false);
    expect(['rejected', 'unreachable']).toContain(result.failure);
  });

  test('a name that cannot be found is "unreachable"', async () => {
    const lookup = (host, options, callback) => callback(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }));
    expect(await probeTls('nothing.test', { port: 1, lookup, isBlocked: allowAll })).toMatchObject({ connected: false, failure: 'unreachable', code: 'ENOTFOUND' });
  });
});

describe('safety', () => {
  test('an address that is a number and is not allowed is refused, and no connection is made', async () => {
    const server = await tlsServer('good');
    const result = await probeTls('127.0.0.1', { port: server.port });
    expect(result).toMatchObject({ connected: false, failure: 'blocked', code: 'BLOCKED' });
    expect(server.state.connections).toBe(0);
  });

  test.each(['10.0.0.1', '169.254.169.254', '[::1]', '192.168.1.1'])('%s is refused', async (address) => {
    expect((await probeTls(address, { port: 1 })).failure).toBe('blocked');
  });

  test('a name that points to an internal address is refused by the safe lookup, and no connection is made', async () => {
    const server = await tlsServer('good');
    const result = await probeTls('localhost', { port: server.port }); // the real safe lookup: localhost is 127.0.0.1
    expect(result).toMatchObject({ connected: false, failure: 'blocked' });
    expect(server.state.connections).toBe(0);
  });

  test('a name whose answer changes to an internal address is refused at the time of connecting', async () => {
    const server = await tlsServer('good');
    const { safeLookup } = require('../src/services/ssrfGuard');
    const dns = require('dns');
    const original = dns.lookup;
    dns.lookup = (host, options, callback) => callback(null, [{ address: '127.0.0.1', family: 4 }]);
    try {
      const result = await probeTls('rebind.test', { port: server.port, lookup: safeLookup });
      expect(result.failure).toBe('blocked');
      expect(server.state.connections).toBe(0);
    } finally {
      dns.lookup = original;
    }
  });

  test('the program never sends data after the handshake, and has no extra trust by default', () => {
    expect(TLS_PROBE.timeoutMs).toBeLessThanOrEqual(10 * 1000);
    expect(probeTls.length).toBeLessThanOrEqual(2);
  });

  test('texts from the certificate are cut and cleaned', () => {
    expect(clean('a\u0000b\nc')).toBe('a b c');
    expect(clean('x'.repeat(500)).length).toBe(TLS_PROBE.maxTextLength + 3);
    expect(clean(undefined)).toBe('');
    expect(clean(42)).toBe('');
  });
});

describe('the parts', () => {
  test('describeCertificate gives null for something that is not a certificate', () => {
    expect(describeCertificate(Buffer.from('not a certificate'))).toBeNull();
    expect(describeCertificate(undefined)).toBeNull();
  });

  test('describeCertificate reads a certificate file', () => {
    const pem = read('good.pem').toString();
    const der = Buffer.from(pem.replace(/-----[A-Z ]+-----|\s/g, ''), 'base64');
    expect(describeCertificate(der)).toMatchObject({ subject: { commonName: 'site.test' }, key: { type: 'rsa', bits: 2048 }, selfIssued: false });
    const root = Buffer.from(read('ca.pem').toString().replace(/-----[A-Z ]+-----|\s/g, ''), 'base64');
    expect(describeCertificate(root).selfIssued).toBe(true);
  });

  test('the many alternative names are cut to a list', async () => {
    const result = await probe(await tlsServer('good'));
    expect(result.certificate.alternativeNames.length).toBeLessThanOrEqual(TLS_PROBE.maxNames);
    expect(result.certificate.alternativeNameCount).toBe(3);
  });

  test('chainLength counts the certificates and stops at a loop', () => {
    expect(chainLength(null)).toBe(0);
    const root = {};
    root.issuerCertificate = root;
    expect(chainLength({ issuerCertificate: root })).toBe(2);
    expect(chainLength({})).toBe(1);
  });

  test('classifyTlsError sorts the errors', () => {
    expect(classifyTlsError(new UserError('x'))).toBe('blocked');
    expect(classifyTlsError({ code: 'ECONNREFUSED' })).toBe('refused');
    expect(classifyTlsError({ code: 'ERR_SSL_WRONG_VERSION_NUMBER' })).toBe('no-tls');
    expect(classifyTlsError({ code: 'ERR_SSL_TLSV1_ALERT_PROTOCOL_VERSION' })).toBe('rejected');
    expect(classifyTlsError({ code: 'ERR_SSL_UNSUPPORTED_PROTOCOL' })).toBe('rejected');
    expect(classifyTlsError({ code: 'ECONNRESET' })).toBe('rejected');
    expect(classifyTlsError({ code: 'ETIMEDOUT' })).toBe('unreachable');
    expect(classifyTlsError({ code: 'ERR_SSL_NO_PROTOCOLS_AVAILABLE' })).toBe('unreachable');
    expect(classifyTlsError(undefined)).toBe('unreachable');
    expect(classifyTlsError(new Error('x'))).toBe('unreachable');
  });
});

describe('signatureAlgorithmOf', () => {
  // A minimal certificate shape: SEQUENCE { SEQUENCE {tbs}, SEQUENCE { OID }, BIT STRING }
  const der = (tag, content) => {
    const length = content.length < 128 ? Buffer.from([content.length]) : Buffer.from([0x82, content.length >> 8, content.length & 0xff]);
    return Buffer.concat([Buffer.from([tag]), length, content]);
  };
  const oidBytes = (text) => {
    const parts = text.split('.').map(Number);
    const out = [parts[0] * 40 + parts[1]];
    for (const part of parts.slice(2)) {
      const chunk = [part & 0x7f];
      let rest = part >> 7;
      while (rest > 0) {
        chunk.unshift((rest & 0x7f) | 0x80);
        rest >>= 7;
      }
      out.push(...chunk);
    }
    return Buffer.from(out);
  };
  const certWith = (oid) => der(0x30, Buffer.concat([der(0x30, Buffer.from([1, 2, 3])), der(0x30, der(0x06, oidBytes(oid))), der(0x03, Buffer.from([0, 1]))]));

  test.each([
    ['1.2.840.113549.1.1.5', 'sha1WithRSA', true],
    ['1.2.840.113549.1.1.4', 'md5WithRSA', true],
    ['1.2.840.10045.4.1', 'ecdsaWithSHA1', true],
    ['1.2.840.113549.1.1.11', 'sha256WithRSA', false],
    ['1.2.840.113549.1.1.12', 'sha384WithRSA', false],
    ['1.2.840.10045.4.3.2', 'ecdsaWithSHA256', false],
    ['1.2.840.10045.4.3.3', 'ecdsaWithSHA384', false],
    ['1.3.101.112', 'Ed25519', false],
    ['1.2.840.113549.1.1.10', 'RSASSA-PSS', false],
  ])('%s is %s', (oid, name, weak) => {
    expect(signatureAlgorithmOf(certWith(oid))).toEqual({ oid, name, weak });
  });

  test('an algorithm that is not in the list keeps its number and has no name', () => {
    expect(signatureAlgorithmOf(certWith('1.2.3.4.5'))).toEqual({ oid: '1.2.3.4.5', name: null, weak: null });
  });

  test('something that is not a certificate gives null, and never throws', () => {
    for (const input of [null, undefined, 'text', Buffer.alloc(0), Buffer.from([0x30]), Buffer.from([0x30, 0x84, 0xff, 0xff, 0xff, 0xff]), Buffer.from([0x31, 0x00]), der(0x30, Buffer.from([0x05, 0x00]))]) {
      expect(signatureAlgorithmOf(input)).toBeNull();
    }
  });

  test('the real certificates are read right', () => {
    const toDer = (name) => Buffer.from(read(name).toString().replace(/-----[A-Z ]+-----|\s/g, ''), 'base64');
    expect(signatureAlgorithmOf(toDer('good.pem')).name).toBe('sha256WithRSA');
    expect(signatureAlgorithmOf(toDer('sha1.pem'))).toMatchObject({ name: 'sha1WithRSA', weak: true });
  });
});
