// The secret values of the program (the key of the login cookie,
// the database password, API keys). They are kept apart from the normal settings
// (config.js), checked in one place, and hidden when an object is printed.
const util = require('util');

const MIN_SECRET_LENGTH = 32;
const MIN_API_KEY_LENGTH = 16;
const MIN_DISTINCT_CHARACTERS = 8;
const MIN_DB_PASSWORD_LENGTH_PRODUCTION = 12;

// The list of all secrets. To add a new API key later, add one line here.
//   env:      the name in the .env file
//   key:      the name inside the program (secrets.sessionSecret)
//   required: the program does not start without it
//   minLength / minDistinct: a short or very simple value is refused
//   minLengthInProduction: a stricter length rule, only on the real server
const SECRET_SPECS = [
  {
    env: 'SESSION_SECRET',
    key: 'sessionSecret',
    required: true,
    minLength: MIN_SECRET_LENGTH,
    minDistinct: MIN_DISTINCT_CHARACTERS,
    alwaysRejectCommon: true,
    hint: 'Make one with: node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"',
  },
  {
    env: 'DB_PASSWORD',
    key: 'dbPassword',
    required: true,
    minLengthInProduction: MIN_DB_PASSWORD_LENGTH_PRODUCTION,
  },
  {
    // The key of the ZAP security scanner. It is not used yet, so it is optional now.
    // If it is given, it must be a real key.
    env: 'ZAP_API_KEY',
    key: 'zapApiKey',
    required: false,
    minLength: MIN_API_KEY_LENGTH,
    note: 'optional for now, needed when the security scan is added',
  },
  {
    // The key of the Chrome UX Report API of Google (free). It gives the INP of real visitors (criterion A13).
    // Without it the program uses only its own lab test for A13.
    env: 'CRUX_API_KEY',
    key: 'cruxApiKey',
    required: false,
    minLength: MIN_API_KEY_LENGTH,
    note: 'optional, gives the real visitor data for the INP',
  },
];

// Values that come from the example file or from a template. They are not real secrets.
const PLACEHOLDER = /^(put[-_ ]|your[-_ ]|replace|change[-_ ]?me|example|todo|xxx|<)/i;
const COMMON_VALUES = new Set(['password', 'secret', 'admin', '12345678', 'qwertyuiop', 'postgres']);

// An example value is always refused. A very common value (such as "postgres") is refused for
// the cookie key always, and for the other secrets only on the real server, because a simple
// database password on your own computer is normal.
function isPlaceholder(value) {
  return PLACEHOLDER.test(value);
}
function isCommon(value) {
  return COMMON_VALUES.has(value.toLowerCase());
}

// Looks at all secrets and collects every problem, so the person can fix them in one go.
// The messages contain the names of the settings, never the values.
function checkSecrets(env = process.env, { production = false } = {}) {
  const problems = [];
  const items = [];
  const values = {};

  for (const spec of SECRET_SPECS) {
    const value = (env[spec.env] || '').trim();
    values[spec.key] = null;

    if (value === '') {
      if (spec.required) {
        const hint = spec.hint ? ` ${spec.hint}` : '';
        problems.push({ env: spec.env, message: `${spec.env} is missing in the .env file.${hint}` });
        items.push({ env: spec.env, state: 'missing' });
      } else {
        items.push({ env: spec.env, state: 'not set', note: spec.note });
      }
      continue;
    }

    const minLength = Math.max(spec.minLength || 0, production ? spec.minLengthInProduction || 0 : 0);
    let problem = null;
    if (isPlaceholder(value)) {
      problem = `${spec.env} still has an example value. Replace it with your own secret value.`;
    } else if (isCommon(value) && (production || spec.alwaysRejectCommon)) {
      problem = `${spec.env} is a very common value. Use your own secret value.`;
    } else if (value.length < minLength) {
      problem = `${spec.env} in the .env file must have at least ${minLength} characters.`;
    } else if (spec.minDistinct && new Set(value).size < spec.minDistinct) {
      problem = `${spec.env} is too simple. Use a long random value.`;
    }

    if (problem) {
      problems.push({ env: spec.env, message: problem });
      items.push({ env: spec.env, state: 'not valid' });
    } else {
      values[spec.key] = value;
      items.push({ env: spec.env, state: 'set' });
    }
  }

  return { problems, items, values };
}

// Builds the object that holds the secrets. The values can be read by name
// (secrets.sessionSecret), but they do not show up when the object is printed,
// turned into JSON, logged or copied with the spread operator.
function makeSecrets(values) {
  const hidden = Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value === null ? null : '[hidden]'])
  );
  const secrets = {};
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(secrets, key, { value, enumerable: false });
  }
  Object.defineProperty(secrets, 'toJSON', { value: () => hidden, enumerable: false });
  Object.defineProperty(secrets, util.inspect.custom, { value: () => hidden, enumerable: false });
  return Object.freeze(secrets);
}

// Reads and checks the secrets. It stops with a clear message (names only) if one is wrong.
function loadSecrets(env = process.env, { production = env.NODE_ENV === 'production' } = {}) {
  const { problems, values } = checkSecrets(env, { production });
  if (problems.length > 0) {
    throw new Error(problems.map((problem) => problem.message).join(' '));
  }
  return makeSecrets(values);
}

// All secret values as a list. It is used to remove them from log messages (redact.js).
function listSecretValues(secrets) {
  return Object.getOwnPropertyNames(secrets)
    .map((name) => secrets[name])
    .filter((value) => typeof value === 'string' && value !== '[hidden]');
}

module.exports = {
  loadSecrets,
  checkSecrets,
  makeSecrets,
  listSecretValues,
  SECRET_SPECS,
  MIN_SECRET_LENGTH,
  MIN_API_KEY_LENGTH,
  MIN_DISTINCT_CHARACTERS,
  MIN_DB_PASSWORD_LENGTH_PRODUCTION,
};
