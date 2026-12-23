const express = require('express');
const { createRedactor, createSafeLogger } = require('../src/services/redact');
const { createApp } = require('../src/app');
const { createLimiters } = require('../src/middleware/rateLimit');
const { makeSecrets, listSecretValues } = require('../src/secrets');

const SECRET = 'f3a9c2e17b5d4086a1e2c3d4b5a69788';
const OTHER = 'k3y-9f8e7d6c5b4a3921';

describe('createRedactor', () => {
  const redact = createRedactor([SECRET, OTHER]);

  test('replaces every secret value in a text', () => {
    expect(redact(`a ${SECRET} b ${SECRET} c ${OTHER}`)).toBe('a [hidden] b [hidden] c [hidden]');
  });

  test('leaves a text without secrets as it is', () => {
    expect(redact('Scan failed: timeout')).toBe('Scan failed: timeout');
  });

  test('does not remove short values, because they could match normal text', () => {
    expect(createRedactor(['abc', 'short', '1234567'])('abc short 1234567')).toBe('abc short 1234567');
  });

  test('ignores values that are not text, and handles an empty list', () => {
    expect(createRedactor([null, undefined, 42])('hello')).toBe('hello');
    expect(createRedactor()('hello')).toBe('hello');
  });

  test('removes a value that contains another value completely', () => {
    const longer = `${OTHER}-more-text`;
    expect(createRedactor([OTHER, longer])(`x ${longer} y`)).toBe('x [hidden] y');
  });

  test('works with special characters in a secret (no regular expression is used)', () => {
    const odd = 'a.b*c+d?e(f)[g]{h}^$|\\';
    expect(createRedactor([odd])(`value ${odd} end`)).toBe('value [hidden] end');
  });
});

describe('createSafeLogger', () => {
  function setup() {
    const target = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    return { target, logger: createSafeLogger(createRedactor([SECRET]), target) };
  }

  test('cleans texts, errors and objects for every level', () => {
    const { target, logger } = setup();
    logger.log(`text ${SECRET}`);
    logger.info(`text ${SECRET}`);
    logger.warn(`text ${SECRET}`);
    logger.error(new Error(`failed with ${SECRET}`));
    logger.error('with object', { header: SECRET, nested: { deep: SECRET } });
    for (const level of ['log', 'info', 'warn', 'error']) {
      expect(JSON.stringify(target[level].mock.calls)).not.toContain(SECRET);
    }
    expect(target.log).toHaveBeenCalledWith('text [hidden]');
    expect(target.error.mock.calls[0][0]).toContain('failed with [hidden]');
    expect(target.error.mock.calls[0][0]).toContain('Error:'); // the stack is kept
  });

  test('numbers and other simple values pass unchanged', () => {
    const { target, logger } = setup();
    logger.log('count', 5, null, undefined);
    expect(target.log).toHaveBeenCalledWith('count', 5, null, undefined);
  });
});

describe('an unexpected error in the program', () => {
  test('is logged without the secret, and the visitor sees only a short message', async () => {
    const target = { log: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() };
    const secrets = makeSecrets({ sessionSecret: SECRET });
    const logger = createSafeLogger(createRedactor(listSecretValues(secrets)), target);

    const broken = express.Router();
    broken.get('/boom', () => {
      throw new Error(`database said: password ${SECRET} is wrong`);
    });
    const app = createApp({
      config: { production: false, trustProxy: 0, publicHost: null },
      secrets,
      logger,
      authRouter: express.Router(),
      scanRouter: broken,
      limiters: createLimiters(),
    });
    const server = await new Promise((resolve) => {
      const s = app.listen(0, '127.0.0.1', () => resolve(s));
    });
    try {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/boom`);
      const body = await response.text();
      expect(response.status).toBe(500);
      expect(body).toBe('Something went wrong. Please try again.');
      expect(target.error).toHaveBeenCalledTimes(1);
      expect(target.error.mock.calls[0][0]).toContain('[hidden]');
      expect(JSON.stringify(target.error.mock.calls)).not.toContain(SECRET);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});
