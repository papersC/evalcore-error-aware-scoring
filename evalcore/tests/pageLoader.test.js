// Tests for the page loader that need no Chrome.
// The tests with a real browser are in tests/browser.
const fs = require('fs');
const os = require('os');
const { withSafePage, failedHost, certificateMessage, DEFAULTS, CHROME_ARGS } = require('../src/browser/pageLoader');
const { DEFAULT_LIMITS } = require('../src/browser/limiter');
const { DEFAULT_MODULE_TIMEOUT_MS } = require('../src/services/orchestrator');
const { UserError } = require('../src/services/errors');

const chromeFolders = () => fs.readdirSync(os.tmpdir()).filter((name) => name.startsWith('evalcore-chrome-'));

describe('failedHost', () => {
  test.each([
    ['net::ERR_TUNNEL_CONNECTION_FAILED at https://127.0.0.1/', '127.0.0.1'],
    ['net::ERR_ABORTED at http://localhost:8080/page?x=1', 'localhost'],
    ['net::ERR_FAILED at https://www.example.com/', 'www.example.com'],
  ])('reads the address from %s', (message, host) => {
    expect(failedHost(new Error(message))).toBe(host);
  });

  test.each([
    ['a message without an address', new Error('Navigation timeout of 30000 ms exceeded')],
    ['an address that is not valid', new Error('failed at ///')],
    ['nothing', undefined],
    ['an error without a message', {}],
  ])('gives null for %s', (label, err) => {
    expect(failedHost(err)).toBeNull();
  });
});

describe('certificateMessage', () => {
  test.each(['net::ERR_CERT_DATE_INVALID at https://a.test/', 'net::ERR_CERT_AUTHORITY_INVALID at https://a.test/', 'net::ERR_CERT_COMMON_NAME_INVALID at https://a.test/', 'net::ERR_SSL_PROTOCOL_ERROR at https://a.test/'])('explains %s', (message) => {
    expect(certificateMessage(new Error(message))).toContain('The certificate of this website is not valid');
  });

  test.each([['another Chrome error', new Error('net::ERR_CONNECTION_REFUSED at https://a.test/')], ['a timeout', new Error('Navigation timeout of 30000 ms exceeded')], ['nothing', undefined], ['no message', {}]])('gives null for %s', (label, err) => {
    expect(certificateMessage(err)).toBeNull();
  });
});

describe('the safety settings of Chrome', () => {
  test.each([
    ['sends even local addresses through the proxy', '--proxy-bypass-list=<-loopback>'],
    ['makes a name lookup without the proxy fail', '--host-resolver-rules=MAP * ~NOTFOUND , EXCLUDE 127.0.0.1'],
    ['switches off QUIC, which would go around the proxy', '--disable-quic'],
    ['stops WebRTC from using direct connections', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'],
    ['switches off extensions', '--disable-extensions'],
    ['switches off background connections', '--disable-background-networking'],
  ])('%s', (label, setting) => {
    expect(CHROME_ARGS).toContain(setting);
  });

  test('never sets the proxy itself (the loader adds it, so it cannot be left out)', () => {
    expect(CHROME_ARGS.some((arg) => arg.startsWith('--proxy-server'))).toBe(false);
  });
});

describe('the time limits', () => {
  test('are in a sensible order', () => {
    expect(DEFAULTS.navigationTimeoutMs).toBeLessThan(DEFAULTS.totalTimeoutMs);
    expect(DEFAULTS.closeTimeoutMs).toBeLessThan(DEFAULTS.totalTimeoutMs);
  });

  test('waiting in the line and then scanning always fits in the time of the orchestrator', () => {
    expect(DEFAULT_LIMITS.maxWaitMs + DEFAULTS.totalTimeoutMs).toBeLessThan(DEFAULT_MODULE_TIMEOUT_MS);
  });
});

describe('withSafePage', () => {
  test('runs inside the limiter and returns what the limiter returns', async () => {
    const limiter = { run: jest.fn(async () => 'result') };
    await expect(withSafePage('https://example.com/', async () => {}, { limiter })).resolves.toBe('result');
    expect(limiter.run).toHaveBeenCalledTimes(1);
  });

  test('passes on the busy message of the limiter', async () => {
    const limiter = { run: async () => { throw new UserError('busy'); } };
    await expect(withSafePage('https://example.com/', async () => {}, { limiter })).rejects.toThrow('busy');
  });

  test('stops at once with a wrong address, and creates no folder', async () => {
    const before = chromeFolders().length;
    const limiter = { run: (task) => task() };
    await expect(withSafePage('this is not an address', async () => {}, { limiter })).rejects.toThrow();
    expect(chromeFolders().length).toBe(before);
  });
});
