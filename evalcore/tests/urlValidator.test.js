const { validateUrlFormat, MAX_URL_LENGTH } = require('../src/services/urlValidator');

describe('validateUrlFormat: addresses that are accepted', () => {
  test.each([
    ['https://example.com', 'https://example.com/'],
    ['http://example.com/page?x=1', 'http://example.com/page?x=1'],
    ['example.com', 'https://example.com/'],
    ['  www.example.com  ', 'https://www.example.com/'],
    ['https://example.com:443/path', 'https://example.com/path'],
    ['http://example.com:80', 'http://example.com/'],
  ])('accepts %s', (input, expected) => {
    const result = validateUrlFormat(input);
    expect(result.ok).toBe(true);
    expect(result.url.href).toBe(expected);
  });
});

describe('validateUrlFormat: addresses that are refused', () => {
  test.each([
    ['an empty text', ''],
    ['only spaces', '   '],
    ['a number', 12345],
    ['nothing', undefined],
    ['an ftp address', 'ftp://example.com'],
    ['a file address', 'file:///etc/passwd'],
    ['a javascript address', 'javascript:alert(1)'],
    ['a data address', 'data:text/html,<script>alert(1)</script>'],
    ['a username and password', 'http://user:pass@example.com'],
    ['only a username', 'http://user@example.com'],
    ['port 22', 'http://example.com:22'],
    ['port 8080', 'https://example.com:8080'],
    ['a space inside', 'http://exa mple.com'],
    ['a line break inside', 'http://exa\nmple.com'],
    ['a broken address', 'http://'],
  ])('refuses %s', (label, input) => {
    const result = validateUrlFormat(input);
    expect(result.ok).toBe(false);
    expect(typeof result.error).toBe('string');
  });

  test('refuses an address that is too long', () => {
    const longUrl = 'https://example.com/' + 'a'.repeat(MAX_URL_LENGTH);
    expect(validateUrlFormat(longUrl).ok).toBe(false);
  });
});