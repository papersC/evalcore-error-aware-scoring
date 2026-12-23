const util = require('util');
const {
  loadSecrets,
  checkSecrets,
  makeSecrets,
  listSecretValues,
  SECRET_SPECS,
  MIN_SECRET_LENGTH,
} = require('../src/secrets');

const GOOD_SECRET = 'f3a9c2e17b5d4086a1e2c3d4b5a69788';
const goodEnv = { SESSION_SECRET: GOOD_SECRET, DB_PASSWORD: 'a-good-database-pass' };

describe('checkSecrets', () => {
  test('accepts good values and reports them as "set"', () => {
    const result = checkSecrets(goodEnv);
    expect(result.problems).toEqual([]);
    expect(result.values.sessionSecret).toBe(GOOD_SECRET);
    expect(result.items).toContainEqual({ env: 'SESSION_SECRET', state: 'set' });
    expect(result.items).toContainEqual({ env: 'DB_PASSWORD', state: 'set' });
  });

  test('a missing required secret is a problem, an empty one too', () => {
    for (const env of [{ DB_PASSWORD: 'a-good-database-pass' }, { ...goodEnv, SESSION_SECRET: '   ' }]) {
      const result = checkSecrets(env);
      expect(result.problems.map((p) => p.env)).toEqual(['SESSION_SECRET']);
      expect(result.problems[0].message).toContain('SESSION_SECRET is missing');
      expect(result.problems[0].message).toContain('randomBytes(48)'); // tells how to make one
      expect(result.values.sessionSecret).toBeNull();
    }
  });

  test('all problems are collected, not only the first one', () => {
    const result = checkSecrets({});
    expect(result.problems.map((p) => p.env)).toEqual(['SESSION_SECRET', 'DB_PASSWORD']);
  });

  test('removes spaces around a value', () => {
    expect(checkSecrets({ ...goodEnv, SESSION_SECRET: `  ${GOOD_SECRET}\n` }).values.sessionSecret).toBe(GOOD_SECRET);
  });

  test('refuses a SESSION_SECRET shorter than 32 characters', () => {
    const result = checkSecrets({ ...goodEnv, SESSION_SECRET: 'a1b2c3d4e5f6g7h8i9j0k1l2m3n4o5p' }); // 31
    expect(result.problems[0].message).toContain(`at least ${MIN_SECRET_LENGTH} characters`);
  });

  test('refuses a very simple SESSION_SECRET (few different characters)', () => {
    const result = checkSecrets({ ...goodEnv, SESSION_SECRET: 'ab'.repeat(20) });
    expect(result.problems[0].message).toContain('too simple');
    expect(checkSecrets({ ...goodEnv, SESSION_SECRET: 'a'.repeat(40) }).problems).toHaveLength(1);
  });

  test.each([
    'put-your-database-password-here',
    'your-secret-goes-here-and-is-long-enough',
    'change-me-change-me-change-me-change-me',
    'ChangeMe',
    'replace-this-with-a-real-value-please',
  ])('refuses the example or common value "%s"', (value) => {
    const result = checkSecrets({ ...goodEnv, DB_PASSWORD: value });
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0].env).toBe('DB_PASSWORD');
    expect(result.problems[0].message).toContain('example');
  });

  test('a very common value is refused for the cookie key, and for the database only in production', () => {
    for (const value of ['password', 'postgres', 'admin']) {
      expect(checkSecrets({ ...goodEnv, DB_PASSWORD: value }).problems).toEqual([]); // own computer
      const production = checkSecrets({ ...goodEnv, DB_PASSWORD: value }, { production: true });
      expect(production.problems[0].message).toContain('very common');
    }
    const cookie = checkSecrets({ ...goodEnv, SESSION_SECRET: 'password' });
    expect(cookie.problems[0].message).toContain('very common');
  });

  test('DB_PASSWORD: any length is accepted on a development computer', () => {
    expect(checkSecrets({ ...goodEnv, DB_PASSWORD: 'short1' }).problems).toEqual([]);
  });

  test('DB_PASSWORD: at least 12 characters in production', () => {
    const result = checkSecrets({ ...goodEnv, DB_PASSWORD: 'short1' }, { production: true });
    expect(result.problems[0].message).toContain('at least 12 characters');
    expect(checkSecrets({ ...goodEnv, DB_PASSWORD: 'twelve-chars' }, { production: true }).problems).toEqual([]);
  });

  test('ZAP_API_KEY is optional: not set is fine, a short one is refused, a good one is kept', () => {
    const notSet = checkSecrets(goodEnv);
    expect(notSet.problems).toEqual([]);
    expect(notSet.items.find((i) => i.env === 'ZAP_API_KEY').state).toBe('not set');
    expect(notSet.values.zapApiKey).toBeNull();

    expect(checkSecrets({ ...goodEnv, ZAP_API_KEY: 'short' }).problems[0].message).toContain('ZAP_API_KEY');
    const good = checkSecrets({ ...goodEnv, ZAP_API_KEY: 'k3y-9f8e7d6c5b4a3921' });
    expect(good.problems).toEqual([]);
    expect(good.values.zapApiKey).toBe('k3y-9f8e7d6c5b4a3921');
  });

  test('CRUX_API_KEY (Google, real visitor data) is optional: not set is fine, a short or example one is refused, a good one is kept', () => {
    const notSet = checkSecrets(goodEnv);
    expect(notSet.problems).toEqual([]);
    expect(notSet.items.find((i) => i.env === 'CRUX_API_KEY').state).toBe('not set');
    expect(notSet.values.cruxApiKey).toBeNull();

    expect(checkSecrets({ ...goodEnv, CRUX_API_KEY: 'short' }).problems[0].message).toContain('CRUX_API_KEY');
    expect(checkSecrets({ ...goodEnv, CRUX_API_KEY: 'put-your-google-key-here' }).problems[0].message).toContain('example value');
    const good = checkSecrets({ ...goodEnv, CRUX_API_KEY: 'AIzaSyD-test-key-1234567890abcdef' });
    expect(good.problems).toEqual([]);
    expect(good.values.cruxApiKey).toBe('AIzaSyD-test-key-1234567890abcdef');
  });

  test('no message and no report line contains a secret value', () => {
    const env = { SESSION_SECRET: 'my-short-secret-value', DB_PASSWORD: 'put-your-database-password-here', ZAP_API_KEY: 'tiny' };
    const result = checkSecrets(env);
    const text = JSON.stringify(result.problems) + JSON.stringify(result.items);
    for (const value of Object.values(env)) expect(text).not.toContain(value);
  });

  test('every secret in the list has a name in the .env file and a name in the program', () => {
    for (const spec of SECRET_SPECS) {
      expect(spec.env).toMatch(/^[A-Z][A-Z0-9_]+$/);
      expect(spec.key).toMatch(/^[a-z][A-Za-z0-9]+$/);
    }
  });
});

describe('loadSecrets', () => {
  test('returns the secrets by name', () => {
    const secrets = loadSecrets(goodEnv);
    expect(secrets.sessionSecret).toBe(GOOD_SECRET);
    expect(secrets.dbPassword).toBe('a-good-database-pass');
    expect(secrets.zapApiKey).toBeNull();
    expect(secrets.cruxApiKey).toBeNull();
  });

  test('throws one message with all the problems, and the message has no secret value', () => {
    expect(() => loadSecrets({})).toThrow(/SESSION_SECRET is missing.*DB_PASSWORD is missing/);
    try {
      loadSecrets({ SESSION_SECRET: 'my-short-secret-value', DB_PASSWORD: 'x'.repeat(14) });
      throw new Error('should have thrown');
    } catch (err) {
      expect(err.message).not.toContain('my-short-secret-value');
    }
  });

  test('uses the production rules when NODE_ENV is production', () => {
    expect(() => loadSecrets({ ...goodEnv, DB_PASSWORD: 'short1', NODE_ENV: 'production' })).toThrow('12 characters');
    expect(() => loadSecrets({ ...goodEnv, DB_PASSWORD: 'short1' })).not.toThrow();
  });
});

describe('the secrets object hides its values', () => {
  const secrets = makeSecrets({ sessionSecret: GOOD_SECRET, zapApiKey: null });

  test('the values can be read by name', () => {
    expect(secrets.sessionSecret).toBe(GOOD_SECRET);
  });

  test('JSON, printing, template text and the spread operator do not show them', () => {
    expect(JSON.stringify(secrets)).not.toContain(GOOD_SECRET);
    expect(JSON.stringify(secrets)).toBe('{"sessionSecret":"[hidden]","zapApiKey":null}');
    expect(util.inspect(secrets)).not.toContain(GOOD_SECRET);
    expect(util.format('%o %j', secrets, secrets)).not.toContain(GOOD_SECRET);
    expect(`${secrets}`).not.toContain(GOOD_SECRET);
    expect(JSON.stringify({ ...secrets })).toBe('{}');
    expect(Object.keys(secrets)).toEqual([]);
  });

  test('the object cannot be changed', () => {
    expect(() => {
      'use strict';
      secrets.sessionSecret = 'other';
    }).toThrow();
    expect(secrets.sessionSecret).toBe(GOOD_SECRET);
  });

  test('listSecretValues gives the real values, without the empty ones', () => {
    expect(listSecretValues(secrets)).toEqual([GOOD_SECRET]);
  });
});
