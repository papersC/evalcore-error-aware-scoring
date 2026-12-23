const { runStartupChecks, checkDatabase, formatProblems, checkDatabaseSettings, describeError } = require('../src/startup');
const { listSecretValues } = require('../src/secrets');

const SECRET = 'f3a9c2e17b5d4086a1e2c3d4b5a69788';
const goodEnv = {
  NODE_ENV: 'development',
  SESSION_SECRET: SECRET,
  DB_HOST: 'localhost',
  DB_PORT: '5432',
  DB_NAME: 'evalcore',
  DB_USER: 'evalcore_app',
  DB_PASSWORD: 'a-good-database-pass',
};

describe('runStartupChecks', () => {
  test('a complete .env file passes and gives the settings and the secrets', () => {
    const result = runStartupChecks(goodEnv);
    expect(result.ok).toBe(true);
    expect(result.problems).toEqual([]);
    expect(result.config.production).toBe(false);
    expect(result.secrets.sessionSecret).toBe(SECRET);
  });

  test('the report lists every secret by name and state, without values', () => {
    const result = runStartupChecks({ ...goodEnv, ZAP_API_KEY: 'k3y-9f8e7d6c5b4a3921' });
    expect(result.report).toEqual([
      'SESSION_SECRET: set',
      'DB_PASSWORD: set',
      'ZAP_API_KEY: set',
      'CRUX_API_KEY: not set (optional, gives the real visitor data for the INP)',
    ]);
    const text = result.report.join('\n');
    for (const value of listSecretValues(result.secrets)) expect(text).not.toContain(value);
  });

  test('the Google key for the real visitor data is optional and is shown without its value', () => {
    const line = runStartupChecks(goodEnv).report.find((l) => l.startsWith('CRUX_API_KEY'));
    expect(line).toContain('not set');
    expect(line).toContain('optional');
    const withKey = runStartupChecks({ ...goodEnv, CRUX_API_KEY: 'AIzaSyD-test-key-1234567890abcdef' });
    expect(withKey.ok).toBe(true);
    expect(withKey.report).toContain('CRUX_API_KEY: set');
    expect(withKey.report.join('\n')).not.toContain('AIzaSyD');
  });

  test('an optional key that is not set is shown as "not set" with a note', () => {
    const line = runStartupChecks(goodEnv).report.find((l) => l.startsWith('ZAP_API_KEY'));
    expect(line).toContain('not set');
    expect(line).toContain('optional');
  });

  test('an empty .env file gives all the problems at once', () => {
    const result = runStartupChecks({});
    expect(result.ok).toBe(false);
    expect(result.secrets).toBeNull();
    const text = result.problems.join('\n');
    for (const name of ['SESSION_SECRET', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER']) {
      expect(text).toContain(`${name} is missing`);
    }
  });

  test('a wrong setting and a missing secret are reported together', () => {
    const result = runStartupChecks({ ...goodEnv, TRUST_PROXY: 'many', SESSION_SECRET: '' });
    expect(result.ok).toBe(false);
    const text = result.problems.join('\n');
    expect(text).toContain('TRUST_PROXY');
    expect(text).toContain('SESSION_SECRET is missing');
  });

  test('production needs PUBLIC_HOST and a database password of 12 characters', () => {
    const result = runStartupChecks({ ...goodEnv, NODE_ENV: 'production', DB_PASSWORD: 'short1' });
    expect(result.ok).toBe(false);
    const text = result.problems.join('\n');
    expect(text).toContain('PUBLIC_HOST');
    expect(text).toContain('DB_PASSWORD in the .env file must have at least 12');
    expect(runStartupChecks({ ...goodEnv, NODE_ENV: 'production', DB_PASSWORD: 'twelve-chars', PUBLIC_HOST: 'evalcore.example.com' }).ok).toBe(true);
  });

  test('the example password of .env.example is refused', () => {
    const result = runStartupChecks({ ...goodEnv, DB_PASSWORD: 'put-your-database-password-here' });
    expect(result.ok).toBe(false);
    expect(result.problems.join('\n')).toContain('example value');
  });

  test('no problem text contains a secret value', () => {
    const env = { ...goodEnv, SESSION_SECRET: 'my-short-secret-value', ZAP_API_KEY: 'tiny-key' };
    const result = runStartupChecks(env);
    const text = result.problems.join('\n') + result.report.join('\n') + formatProblems(result.problems);
    expect(text).not.toContain('my-short-secret-value');
    expect(text).not.toContain('tiny-key');
  });
});

describe('checkDatabaseSettings', () => {
  test('DB_PORT must be a number from 1 to 65535', () => {
    for (const port of ['abc', '0', '70000', '5432.5', '-1']) {
      expect(checkDatabaseSettings({ ...goodEnv, DB_PORT: port })).toEqual([
        'DB_PORT in the .env file must be a number from 1 to 65535.',
      ]);
    }
    expect(checkDatabaseSettings(goodEnv)).toEqual([]);
  });
});

describe('formatProblems', () => {
  test('writes a title and one line for each problem', () => {
    expect(formatProblems(['A is missing.', 'B is wrong.'])).toBe(
      'EvalCore cannot start. Please fix this in the .env file:\n  - A is missing.\n  - B is wrong.'
    );
  });
});

describe('checkDatabase', () => {
  test('returns null when the database answers', async () => {
    const pool = { query: jest.fn().mockResolvedValue({ rows: [{ '?column?': 1 }] }) };
    expect(await checkDatabase(pool)).toBeNull();
    expect(pool.query).toHaveBeenCalledWith('SELECT 1');
  });

  test('returns a clear message when it does not, using the error text or the code', async () => {
    const wrongPassword = { query: jest.fn().mockRejectedValue(new Error('password authentication failed for user "evalcore_app"')) };
    expect(await checkDatabase(wrongPassword)).toContain('password authentication failed');

    const refused = { query: jest.fn().mockRejectedValue(Object.assign(new Error(''), { code: 'ECONNREFUSED' })) };
    const message = await checkDatabase(refused);
    expect(message).toContain('ECONNREFUSED');
    expect(message).toContain('Check DB_HOST');
    expect(message).toContain('PostgreSQL is running');
  });

  test('describeError handles errors with an empty text', () => {
    expect(describeError(new AggregateError([Object.assign(new Error(''), { code: 'ECONNREFUSED' })], ''))).toBe('ECONNREFUSED');
    expect(describeError(null)).toBe('unknown error');
  });
});
