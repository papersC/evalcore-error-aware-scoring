// Reads the settings of the program from the environment (the .env file).
// It stops at once, with a clear message, if a setting is wrong.

// A host name such as evalcore.example.com or localhost:3000.
// It must not contain http://, a slash, or a space.
const HOST_PATTERN = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)*(:\d{1,5})?$/i;

function loadConfig(env = process.env) {
  const production = env.NODE_ENV === 'production';

  // How many proxies stand in front of the program (0 = none).
  const rawProxy = (env.TRUST_PROXY || '0').trim();
  if (!/^\d{1,2}$/.test(rawProxy) || Number(rawProxy) > 10) {
    throw new Error('TRUST_PROXY in the .env file must be a whole number from 0 to 10.');
  }
  const trustProxy = Number(rawProxy);

  // The public address of the site. It is needed in production.
  const publicHost = (env.PUBLIC_HOST || '').trim() || null;
  if (publicHost !== null && !HOST_PATTERN.test(publicHost)) {
    throw new Error(
      'PUBLIC_HOST in the .env file must be only a host name, for example evalcore.example.com (no http:// and no slash).'
    );
  }
  if (production && publicHost === null) {
    throw new Error('PUBLIC_HOST in the .env file is required when NODE_ENV is production.');
  }

  return { production, trustProxy, publicHost };
}

module.exports = { loadConfig };