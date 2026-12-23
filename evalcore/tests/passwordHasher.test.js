const {
  createPasswordHasher,
  hashPassword,
  verifyPassword,
  needsRehash,
  DEFAULT_PARAMS,
} = require('../src/services/passwordHasher');

// The real settings are slow on purpose, so allow time on a slow computer.
jest.setTimeout(30000);

// Most tests use weak settings, so they run fast. The tests of the real settings
// are marked "real settings". A weak hasher is only for tests.
const weak = createPasswordHasher({ N: 1024, r: 8, p: 1 });
const PASSWORD = 'blue-river-window-42';

describe('saved text', () => {
  test('has 6 parts and the settings are written in it', async () => {
    const stored = await weak.hashPassword(PASSWORD);
    const parts = stored.split('$');
    expect(parts).toHaveLength(6);
    expect(parts.slice(0, 4)).toEqual(['scrypt', '1024', '8', '1']);
  });

  test('does not contain the password', async () => {
    const stored = await weak.hashPassword(PASSWORD);
    expect(stored).not.toContain(PASSWORD);
    expect(stored).not.toContain(Buffer.from(PASSWORD).toString('base64'));
  });

  test('two hashes of the same password are different (a new random salt each time)', async () => {
    const a = await weak.hashPassword(PASSWORD);
    const b = await weak.hashPassword(PASSWORD);
    expect(a).not.toBe(b);
    expect(await weak.verifyPassword(PASSWORD, a)).toBe(true);
    expect(await weak.verifyPassword(PASSWORD, b)).toBe(true);
  });

  test('the salt is 16 bytes and the hash is 64 bytes', async () => {
    const [, , , , salt, hash] = (await weak.hashPassword(PASSWORD)).split('$');
    expect(Buffer.from(salt, 'base64')).toHaveLength(16);
    expect(Buffer.from(hash, 'base64')).toHaveLength(64);
  });
});

describe('verifyPassword', () => {
  test('accepts the right password', async () => {
    const stored = await weak.hashPassword(PASSWORD);
    expect(await weak.verifyPassword(PASSWORD, stored)).toBe(true);
  });

  test.each([
    ['a different password', 'blue-river-window-43'],
    ['capital letters changed', 'Blue-River-Window-42'],
    ['one letter missing', 'blue-river-window-4'],
    ['a space added at the end', 'blue-river-window-42 '],
    ['empty text', ''],
  ])('refuses %s', async (label, attempt) => {
    const stored = await weak.hashPassword(PASSWORD);
    expect(await weak.verifyPassword(attempt, stored)).toBe(false);
  });

  test('refuses a password that is not text, without an error', async () => {
    const stored = await weak.hashPassword(PASSWORD);
    expect(await weak.verifyPassword(undefined, stored)).toBe(false);
    expect(await weak.verifyPassword(null, stored)).toBe(false);
    expect(await weak.verifyPassword(['x'], stored)).toBe(false);
    expect(await weak.verifyPassword(12345, stored)).toBe(false);
  });

  test('a bad saved text gives false, never an error', async () => {
    for (const bad of [undefined, null, '', 'login-disabled', 'scrypt$1$2', 12, {}, 'a$b$c$d$e$f']) {
      expect(await weak.verifyPassword(PASSWORD, bad)).toBe(false);
    }
  });

  test('a saved text with a changed hash gives false', async () => {
    const parts = (await weak.hashPassword(PASSWORD)).split('$');
    parts[5] = Buffer.alloc(64, 1).toString('base64');
    expect(await weak.verifyPassword(PASSWORD, parts.join('$'))).toBe(false);
  });

  test('a saved text with a short salt or hash gives false', async () => {
    const parts = (await weak.hashPassword(PASSWORD)).split('$');
    expect(await weak.verifyPassword(PASSWORD, [...parts.slice(0, 4), 'AAAA', parts[5]].join('$'))).toBe(false);
    expect(await weak.verifyPassword(PASSWORD, [...parts.slice(0, 5), 'AAAA'].join('$'))).toBe(false);
  });

  test('settings that would use too much memory are refused before any work is done', async () => {
    const parts = (await weak.hashPassword(PASSWORD)).split('$');
    const huge = ['scrypt', String(2 ** 30), '8', '1', parts[4], parts[5]].join('$');
    const started = Date.now();
    expect(await weak.verifyPassword(PASSWORD, huge)).toBe(false);
    expect(Date.now() - started).toBeLessThan(200);
    for (const [n, r, p] of [
      ['1000', '8', '1'], // not a power of 2
      ['1024', '9', '1'], // r too big
      ['1024', '8', '17'], // p too big
      ['1024', '0', '1'], // r zero
      ['512', '8', '1'], // N too small
      ['1024', '8', 'x'], // not a number
    ]) {
      const text = ['scrypt', n, r, p, parts[4], parts[5]].join('$');
      expect(await weak.verifyPassword(PASSWORD, text)).toBe(false);
    }
  });

  test('a long password works', async () => {
    const long = 'ab'.repeat(64);
    const stored = await weak.hashPassword(long);
    expect(await weak.verifyPassword(long, stored)).toBe(true);
    expect(await weak.verifyPassword(`${long}x`, stored)).toBe(false);
  });

  test('letters that can be written in two ways give the same result', async () => {
    const composed = 'caf\u00e9 au lait 2024'; // é as one character
    const decomposed = 'cafe\u0301 au lait 2024'; // e plus an accent
    expect(composed).not.toBe(decomposed);
    const stored = await weak.hashPassword(composed);
    expect(await weak.verifyPassword(decomposed, stored)).toBe(true);
  });

  test('passwords with emoji and Arabic letters work', async () => {
    const password = 'كلمة السر 🔐 قوية جدا';
    const stored = await weak.hashPassword(password);
    expect(await weak.verifyPassword(password, stored)).toBe(true);
    expect(await weak.verifyPassword('كلمة السر 🔐 قوية جدا!', stored)).toBe(false);
  });
});

describe('hashPassword', () => {
  test('refuses an empty password or one that is not text', async () => {
    await expect(weak.hashPassword('')).rejects.toThrow(TypeError);
    await expect(weak.hashPassword(undefined)).rejects.toThrow(TypeError);
    await expect(weak.hashPassword(['x'])).rejects.toThrow(TypeError);
  });

  test('refuses unsafe settings when the hasher is created', () => {
    expect(() => createPasswordHasher({ N: 1000, r: 8, p: 1 })).toThrow();
    expect(() => createPasswordHasher({ N: 2 ** 30, r: 8, p: 1 })).toThrow();
    expect(() => createPasswordHasher({ N: 1024, r: 8, p: 0 })).toThrow();
  });
});

describe('needsRehash', () => {
  test('is false for a hash made with the current settings', async () => {
    expect(weak.needsRehash(await weak.hashPassword(PASSWORD))).toBe(false);
  });

  test('is true for a hash made with weaker settings', async () => {
    const old = await weak.hashPassword(PASSWORD);
    const stronger = createPasswordHasher({ N: 2048, r: 8, p: 1 });
    expect(stronger.needsRehash(old)).toBe(true);
    // The old hash still works with the stronger hasher.
    expect(await stronger.verifyPassword(PASSWORD, old)).toBe(true);
  });

  test('is true for a text that is not a hash', () => {
    expect(weak.needsRehash('login-disabled')).toBe(true);
    expect(weak.needsRehash(null)).toBe(true);
  });
});

describe('real settings', () => {
  test('are the OWASP combination 2^15, 8, 3', () => {
    expect(DEFAULT_PARAMS).toEqual({ N: 32768, r: 8, p: 3 });
  });

  test('hash and verify work, and a wrong password is refused', async () => {
    const stored = await hashPassword(PASSWORD);
    expect(stored.startsWith('scrypt$32768$8$3$')).toBe(true);
    expect(needsRehash(stored)).toBe(false);
    expect(await verifyPassword(PASSWORD, stored)).toBe(true);
    expect(await verifyPassword('wrong-password-123', stored)).toBe(false);
  });

  test('a hash made with weak settings is flagged for an upgrade', async () => {
    expect(needsRehash(await weak.hashPassword(PASSWORD))).toBe(true);
  });
});