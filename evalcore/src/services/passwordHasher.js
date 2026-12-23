const crypto = require('crypto');
const { promisify } = require('util');

const scrypt = promisify(crypto.scrypt);

// Safe storage of passwords.
//
// A password is never saved. Only a "hash" is saved: the result of a slow
// one-way calculation (scrypt). Nobody can turn a hash back into the password,
// and an attacker who steals the database must guess passwords one by one,
// and every guess is slow and needs a lot of memory.
//
// These settings are one of the combinations in the OWASP Password Storage
// Cheat Sheet: N = 2^15 (32 MB of memory), r = 8, p = 3.
const DEFAULT_PARAMS = { N: 2 ** 15, r: 8, p: 3 };

const SALT_BYTES = 16; // a random value, different for every user
const KEY_BYTES = 64; // the length of the hash

// The saved text has 6 parts, so the settings travel with the hash.
// This lets us make the settings stronger later without breaking old passwords:
//   scrypt$N$r$p$salt$hash
const PREFIX = 'scrypt';

// Limits for settings read from the database. A damaged or changed row must not
// be able to make the server use huge amounts of memory.
const LIMITS = { minN: 2 ** 10, maxN: 2 ** 17, maxR: 8, maxP: 16 };

function isPowerOfTwo(n) {
  return Number.isInteger(n) && n > 0 && (n & (n - 1)) === 0;
}

function paramsAreSafe({ N, r, p }) {
  return (
    isPowerOfTwo(N) &&
    N >= LIMITS.minN &&
    N <= LIMITS.maxN &&
    Number.isInteger(r) &&
    r >= 1 &&
    r <= LIMITS.maxR &&
    Number.isInteger(p) &&
    p >= 1 &&
    p <= LIMITS.maxP
  );
}

// Node stops scrypt if it needs more memory than "maxmem". scrypt needs about
// 128 * N * r bytes, so this allows twice that.
function maxMemory({ N, r }) {
  return 256 * N * r;
}

// The same password can be typed in more than one way in Unicode (for example
// "é" as one character or as "e" plus an accent). Normalizing makes both ways
// give the same hash, as NIST SP 800-63B recommends.
function prepare(password) {
  return Buffer.from(password.normalize('NFKC'), 'utf8');
}

// Reads the saved text. Returns null if it does not have the expected shape.
function parse(stored) {
  if (typeof stored !== 'string') return null;
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== PREFIX) return null;

  const [, n, r, p, salt, hash] = parts;
  if (!/^\d{1,10}$/.test(n) || !/^\d{1,3}$/.test(r) || !/^\d{1,3}$/.test(p)) return null;
  const params = { N: Number(n), r: Number(r), p: Number(p) };
  if (!paramsAreSafe(params)) return null;

  const saltBuffer = Buffer.from(salt, 'base64');
  const hashBuffer = Buffer.from(hash, 'base64');
  if (saltBuffer.length !== SALT_BYTES || hashBuffer.length !== KEY_BYTES) return null;
  return { params, salt: saltBuffer, hash: hashBuffer };
}

// The parameters can be changed, so the tests can use weak and fast settings.
function createPasswordHasher(params = DEFAULT_PARAMS) {
  if (!paramsAreSafe(params)) throw new Error('Unsafe password hashing settings.');

  // Returns the text to save in the database.
  async function hashPassword(password) {
    if (typeof password !== 'string' || password.length === 0) {
      throw new TypeError('The password must be a non-empty string.');
    }
    const salt = crypto.randomBytes(SALT_BYTES);
    const hash = await scrypt(prepare(password), salt, KEY_BYTES, {
      ...params,
      maxmem: maxMemory(params),
    });
    return [PREFIX, params.N, params.r, params.p, salt.toString('base64'), hash.toString('base64')].join('$');
  }

  // Returns true or false. It never throws for a wrong password or a bad saved text.
  async function verifyPassword(password, stored) {
    if (typeof password !== 'string') return false;
    const parsed = parse(stored);
    if (!parsed) return false;

    const hash = await scrypt(prepare(password), parsed.salt, KEY_BYTES, {
      ...parsed.params,
      maxmem: maxMemory(parsed.params),
    });
    // timingSafeEqual takes the same time whatever the difference is, so the
    // time cannot be used to guess the hash.
    return crypto.timingSafeEqual(hash, parsed.hash);
  }

  // True if the saved hash was made with weaker settings than the current ones.
  // After a correct login, the program can then save a new hash.
  function needsRehash(stored) {
    const parsed = parse(stored);
    if (!parsed) return true;
    const { N, r, p } = parsed.params;
    return N !== params.N || r !== params.r || p !== params.p;
  }

  return { hashPassword, verifyPassword, needsRehash };
}

module.exports = { createPasswordHasher, DEFAULT_PARAMS, ...createPasswordHasher() };