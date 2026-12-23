const net = require('net');
const { isBlockedIp, assertPublicHost } = require('../src/services/ssrfGuard');
const { validateUrlFormat } = require('../src/services/urlValidator');

// A fake lookup, so these tests do not need the internet.
function fakeLookup(map) {
  return async (host) => {
    if (net.isIP(host)) {
      return [{ address: host, family: net.isIPv6(host) ? 6 : 4 }];
    }
    if (map[host]) {
      return map[host].map((address) => ({ address, family: net.isIPv6(address) ? 6 : 4 }));
    }
    throw new Error('ENOTFOUND');
  };
}

describe('isBlockedIp', () => {
  test.each([
    '127.0.0.1',
    '127.255.255.254',
    '0.0.0.0',
    '10.0.0.1',
    '10.255.255.255',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.0.1',
    '192.168.1.254',
    '169.254.169.254',
    '100.64.0.1',
    '224.0.0.1',
    '255.255.255.255',
    '::1',
    '::',
    'fe80::1',
    'fc00::1',
    'fd12:3456:789a::1',
    'ff02::1',
    '::ffff:127.0.0.1',
    '::ffff:10.0.0.1',
    '::ffff:169.254.169.254',
  ])('blocks %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(true);
  });

  test.each([
    '8.8.8.8',
    '1.1.1.1',
    '93.184.216.34',
    '172.15.255.255',
    '172.32.0.1',
    '11.0.0.1',
    '192.169.0.1',
    '2606:4700:4700::1111',
    '2001:4860:4860::8888',
  ])('allows %s', (ip) => {
    expect(isBlockedIp(ip)).toBe(false);
  });

  test('blocks text that is not an IP address', () => {
    expect(isBlockedIp('not-an-ip')).toBe(true);
    expect(isBlockedIp('')).toBe(true);
  });
});

describe('assertPublicHost', () => {
  test('accepts a website that points to a public address', async () => {
    const lookup = fakeLookup({ 'example.com': ['93.184.216.34'] });
    await expect(assertPublicHost('example.com', lookup)).resolves.toBeUndefined();
  });

  test('refuses a website that points to a private address', async () => {
    const lookup = fakeLookup({ 'internal.test': ['10.0.0.5'] });
    await expect(assertPublicHost('internal.test', lookup)).rejects.toThrow(
      'This address is not allowed.'
    );
  });

  test('refuses a website when only ONE of its addresses is private', async () => {
    const lookup = fakeLookup({ 'mixed.test': ['93.184.216.34', '192.168.1.10'] });
    await expect(assertPublicHost('mixed.test', lookup)).rejects.toThrow(
      'This address is not allowed.'
    );
  });

  test('refuses a website that cannot be found', async () => {
    const lookup = fakeLookup({});
    await expect(assertPublicHost('missing.test', lookup)).rejects.toThrow(
      'We could not find this website address.'
    );
  });

  test('refuses an IPv6 address written with brackets', async () => {
    await expect(assertPublicHost('[::1]', fakeLookup({}))).rejects.toThrow(
      'This address is not allowed.'
    );
  });
});

// These use the real lookup of this computer. They need no internet,
// because the addresses are numbers or the name "localhost".
describe('tricks that point to our own computer', () => {
  test.each([
    ['localhost', 'http://localhost/'],
    ['localhost with a port', 'http://localhost:80/'],
    ['the number 127.0.0.1', 'http://127.0.0.1/'],
    ['a single decimal number', 'http://2130706433/'],
    ['a hexadecimal number', 'http://0x7f.0.0.1/'],
    ['a short form', 'http://127.1/'],
    ['IPv6 localhost', 'http://[::1]/'],
    ['IPv4 inside IPv6', 'http://[::ffff:127.0.0.1]/'],
    ['the cloud metadata address', 'http://169.254.169.254/latest/meta-data/'],
    ['a private address', 'http://192.168.0.1/'],
  ])('refuses %s', async (label, input) => {
    const format = validateUrlFormat(input);
    expect(format.ok).toBe(true); // The shape is fine, the address is the problem.
    await expect(assertPublicHost(format.url.hostname)).rejects.toThrow(
      'This address is not allowed.'
    );
  });
});