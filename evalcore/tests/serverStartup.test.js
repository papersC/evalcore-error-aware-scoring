const { spawnSync } = require('child_process');
const os = require('os');
const path = require('path');

// Starts the real src/server.js as a new program, with its own settings. The folder is a
// temporary one, so the real .env file of the project is not read.
const SERVER = path.join(__dirname, '..', 'src', 'server.js');

function startServer(env) {
  return spawnSync(process.execPath, [SERVER], {
    cwd: os.tmpdir(),
    env: { PATH: process.env.PATH, ...env },
    encoding: 'utf8',
    timeout: 20000,
  });
}

const SECRET = 'f3a9c2e17b5d4086a1e2c3d4b5a69788';

describe('server.js without the needed settings', () => {
  test('stops with exit code 1 and lists all problems, without an error trace', () => {
    const result = startServer({});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('EvalCore cannot start. Please fix this in the .env file:');
    for (const name of ['SESSION_SECRET', 'DB_PASSWORD', 'DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER']) {
      expect(result.stderr).toContain(`${name} is missing`);
    }
    expect(result.stderr).not.toMatch(/\n\s+at /); // no stack trace
    expect(result.stdout).not.toContain('EvalCore is running');
  });

  test('a weak secret stops the program, and the secret is not printed', () => {
    const result = startServer({
      SESSION_SECRET: 'my-short-secret-value',
      DB_HOST: 'localhost', DB_PORT: '5432', DB_NAME: 'x', DB_USER: 'x', DB_PASSWORD: 'a-good-database-pass',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('SESSION_SECRET in the .env file must have at least 32 characters');
    expect(result.stderr + result.stdout).not.toContain('my-short-secret-value');
  });
});

describe('server.js when the database cannot be reached', () => {
  test('stops with exit code 1 and a clear message, and prints no secret', () => {
    const result = startServer({
      SESSION_SECRET: SECRET,
      DB_HOST: '127.0.0.1', DB_PORT: '1', DB_NAME: 'evalcore', DB_USER: 'evalcore_app', DB_PASSWORD: 'a-good-database-pass',
    });
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Cannot connect to the database');
    expect(result.stderr).toContain('Check DB_HOST');
    expect(result.stderr + result.stdout).not.toContain(SECRET);
    expect(result.stderr + result.stdout).not.toContain('a-good-database-pass');
    expect(result.stdout).not.toContain('EvalCore is running');
  });
});
