// Checks what a person typed into the registration form.
// This file only checks. It does not use the database and it does not send anything.

const MAX_EMAIL_LENGTH = 254; // the limit in the email standard
const MAX_LOCAL_LENGTH = 64; // the part before the @
const MIN_PASSWORD_LENGTH = 12;
// A maximum stops someone from sending a huge "password" to make the server work hard.
const MAX_PASSWORD_LENGTH = 128;

// Passwords that are long enough but are among the first ones an attacker tries.
const COMMON_PASSWORDS = new Set([
  'password1234',
  'passwordpassword',
  'password12345',
  'password123456',
  '123456789012',
  '1234567890123',
  '12345678901234',
  'qwertyuiopas',
  'qwertyuiop123',
  'qwerty123456',
  'iloveyou1234',
  'administrator',
  'letmein123456',
  'welcome12345',
  'abcdefghijkl',
]);

// Trims the spaces around the email and makes it lower case.
function normalizeEmail(value) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

// A practical check of the shape "name@domain.tld". The only real proof that an
// email is valid is to send a message to it, which is outside the scope of this project.
function isValidEmail(email) {
  if (email.length === 0 || email.length > MAX_EMAIL_LENGTH) return false;
  if (/[\s\u0000-\u001f\u007f]/.test(email)) return false; // no spaces or control characters

  const parts = email.split('@');
  if (parts.length !== 2) return false; // exactly one @

  const [local, domain] = parts;
  if (local.length === 0 || local.length > MAX_LOCAL_LENGTH) return false;
  if (!domain.includes('.')) return false;
  if (domain.startsWith('.') || domain.endsWith('.') || domain.includes('..')) return false;
  if (domain.startsWith('-') || domain.endsWith('-')) return false;
  // Letters, digits, dots and hyphens only. (Names in other alphabets use the
  // "xn--" form, which also fits this rule.)
  if (!/^[a-z0-9.-]+$/.test(domain)) return false;
  // The last part (for example "com") must be at least 2 characters.
  if (domain.split('.').pop().length < 2) return false;
  return true;
}

// Returns the first problem with the password, or null if it is acceptable.
// The rules follow NIST SP 800-63B: a good minimum length, a maximum, and no
// forced mix of symbols. Length protects better than "must contain a symbol".
function passwordProblem(password, email) {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `The password must have at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (password.length > MAX_PASSWORD_LENGTH) {
    return `The password must have at most ${MAX_PASSWORD_LENGTH} characters.`;
  }
  if (new Set(password).size === 1) {
    return 'The password cannot be one character repeated.';
  }
  if (COMMON_PASSWORDS.has(password.toLowerCase())) {
    return 'This password is too common. Please choose a different one.';
  }
  if (email && password.toLowerCase() === email) {
    return 'The password cannot be the same as the email.';
  }
  return null;
}

// Input: the fields from the form (any type, because the user controls them).
// Output: { ok, email, errors } where errors has one message per field with a problem.
// The password is never returned, so it cannot be shown on the page again by mistake.
function validateRegistration(input = {}) {
  const email = normalizeEmail(input.email);
  const password = typeof input.password === 'string' ? input.password : '';
  const confirmPassword = typeof input.confirmPassword === 'string' ? input.confirmPassword : '';
  const errors = {};

  if (!isValidEmail(email)) {
    errors.email = 'Enter a valid email address, for example name@example.com.';
  }

  const problem = passwordProblem(password, email);
  if (problem) {
    errors.password = problem;
  } else if (password !== confirmPassword) {
    errors.confirmPassword = 'The two passwords do not match.';
  }

  return { ok: Object.keys(errors).length === 0, email, errors };
}

module.exports = {
  validateRegistration,
  normalizeEmail,
  isValidEmail,
  passwordProblem,
  MIN_PASSWORD_LENGTH,
  MAX_PASSWORD_LENGTH,
  MAX_EMAIL_LENGTH,
};