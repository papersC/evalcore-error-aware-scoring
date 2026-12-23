const {
  validateRegistration,
  normalizeEmail,
  isValidEmail,
  passwordProblem,
} = require('../src/services/registrationValidator');

const GOOD_PASSWORD = 'blue-river-window-42';

function check(overrides = {}) {
  return validateRegistration({
    email: 'ali@example.com',
    password: GOOD_PASSWORD,
    confirmPassword: GOOD_PASSWORD,
    ...overrides,
  });
}

describe('normalizeEmail', () => {
  test('removes spaces around the email and makes it lower case', () => {
    expect(normalizeEmail('  Ali.Ahmed@Example.COM ')).toBe('ali.ahmed@example.com');
  });
  test('anything that is not text becomes an empty string', () => {
    expect(normalizeEmail(undefined)).toBe('');
    expect(normalizeEmail(null)).toBe('');
    expect(normalizeEmail(['a@b.com'])).toBe('');
    expect(normalizeEmail({ x: 1 })).toBe('');
    expect(normalizeEmail(42)).toBe('');
  });
});

describe('isValidEmail', () => {
  test.each([
    'ali@example.com',
    'ali.ahmed+scan@example.co.ae',
    'a@b.cd',
    'first_last@sub.domain.example.org',
    'user@xn--bcher-kva.example',
  ])('accepts %s', (email) => {
    expect(isValidEmail(email)).toBe(true);
  });

  test.each([
    ['empty', ''],
    ['no @', 'ali.example.com'],
    ['two @', 'a@b@example.com'],
    ['nothing before @', '@example.com'],
    ['nothing after @', 'ali@'],
    ['no dot in the domain', 'ali@localhost'],
    ['domain starts with a dot', 'ali@.example.com'],
    ['domain ends with a dot', 'ali@example.com.'],
    ['two dots in a row', 'ali@example..com'],
    ['domain starts with a hyphen', 'ali@-example.com'],
    ['one-letter ending', 'ali@example.c'],
    ['a space inside', 'a li@example.com'],
    ['a line break inside', 'ali@example.com\nbcc:x@y.com'],
    ['a tab inside', 'ali@exa\tmple.com'],
    ['a null character', 'ali@example.com\u0000'],
    ['a symbol in the domain', 'ali@exa_mple.com'],
    ['a comma', 'ali@example.com,bob@example.com'],
  ])('refuses: %s', (label, email) => {
    expect(isValidEmail(email)).toBe(false);
  });

  test('refuses an email longer than 254 characters', () => {
    const long = `${'a'.repeat(60)}@${'b'.repeat(60)}.${'c'.repeat(60)}.${'d'.repeat(60)}.${'e'.repeat(60)}.com`;
    expect(long.length).toBeGreaterThan(254);
    expect(isValidEmail(long)).toBe(false);
  });
  test('refuses a part before the @ longer than 64 characters', () => {
    expect(isValidEmail(`${'a'.repeat(65)}@example.com`)).toBe(false);
    expect(isValidEmail(`${'a'.repeat(64)}@example.com`)).toBe(true);
  });
});

describe('passwordProblem', () => {
  test('accepts a long password without symbols or capitals', () => {
    expect(passwordProblem('correct horse battery', 'a@b.com')).toBeNull();
  });
  test('refuses 11 characters and accepts 12', () => {
    expect(passwordProblem('a1b2c3d4e5f', 'a@b.com')).toMatch(/at least 12/);
    expect(passwordProblem('a1b2c3d4e5f6', 'a@b.com')).toBeNull();
  });
  test('refuses more than 128 characters and accepts exactly 128', () => {
    expect(passwordProblem('ab'.repeat(64) + 'c', 'a@b.com')).toMatch(/at most 128/);
    expect(passwordProblem('ab'.repeat(64), 'a@b.com')).toBeNull();
  });
  test('refuses one character repeated', () => {
    expect(passwordProblem('a'.repeat(20), 'a@b.com')).toMatch(/repeated/);
  });
  test('refuses common passwords, in any letter case', () => {
    expect(passwordProblem('Password1234', 'a@b.com')).toMatch(/too common/);
    expect(passwordProblem('QWERTYUIOPAS', 'a@b.com')).toMatch(/too common/);
  });
  test('refuses a password that is the email', () => {
    expect(passwordProblem('ali@example.com', 'ali@example.com')).toMatch(/same as the email/);
  });
  test('spaces count as characters and are kept', () => {
    expect(passwordProblem('            x', 'a@b.com')).toBeNull();
  });
});

describe('validateRegistration', () => {
  test('a correct form passes and returns the cleaned email', () => {
    const result = check({ email: '  Ali@Example.com ' });
    expect(result.ok).toBe(true);
    expect(result.email).toBe('ali@example.com');
    expect(result.errors).toEqual({});
  });

  test('a bad email gives an email error only', () => {
    const result = check({ email: 'not-an-email' });
    expect(result.ok).toBe(false);
    expect(Object.keys(result.errors)).toEqual(['email']);
  });

  test('a short password gives a password error', () => {
    const result = check({ password: 'short', confirmPassword: 'short' });
    expect(result.ok).toBe(false);
    expect(result.errors.password).toMatch(/at least 12/);
  });

  test('passwords that do not match give a confirm error', () => {
    const result = check({ confirmPassword: `${GOOD_PASSWORD}x` });
    expect(result.ok).toBe(false);
    expect(result.errors).toEqual({ confirmPassword: 'The two passwords do not match.' });
  });

  test('a bad password does not also complain about the confirm box', () => {
    const result = check({ password: 'short', confirmPassword: 'other' });
    expect(Object.keys(result.errors)).toEqual(['password']);
  });

  test('every problem is reported together', () => {
    const result = check({ email: 'x', password: 'short', confirmPassword: 'short' });
    expect(Object.keys(result.errors).sort()).toEqual(['email', 'password']);
  });

  test('missing fields are refused and do not crash', () => {
    expect(validateRegistration().ok).toBe(false);
    expect(validateRegistration({}).ok).toBe(false);
    expect(validateRegistration({ email: null, password: null, confirmPassword: null }).ok).toBe(false);
  });

  test('fields sent as lists or objects are refused', () => {
    expect(check({ password: [GOOD_PASSWORD], confirmPassword: [GOOD_PASSWORD] }).ok).toBe(false);
    expect(check({ email: ['ali@example.com'] }).ok).toBe(false);
    expect(check({ password: { a: 1 }, confirmPassword: { a: 1 } }).ok).toBe(false);
  });

  test('the result never contains the password', () => {
    const result = check();
    expect(JSON.stringify(result)).not.toContain(GOOD_PASSWORD);
  });

  test('the password is not changed or trimmed', () => {
    const spaced = '  two spaces both sides  ';
    expect(check({ password: spaced, confirmPassword: spaced }).ok).toBe(true);
    expect(check({ password: spaced, confirmPassword: spaced.trim() }).ok).toBe(false);
  });
});