const MAX_URL_LENGTH = 2048;
const ALLOWED_PROTOCOLS = ['http:', 'https:'];
// An empty port means the default port of the protocol (80 for http, 443 for https).
const ALLOWED_PORTS = ['', '80', '443'];

function fail(error) {
  return { ok: false, error };
}

// Checks the shape of the address. It does not contact the internet.
// Returns { ok: true, url } with a parsed URL object, or { ok: false, error }.
function validateUrlFormat(input) {
  if (typeof input !== 'string') {
    return fail('Please enter a website address.');
  }

  let text = input.trim();

  if (text === '') {
    return fail('Please enter a website address.');
  }
  if (text.length > MAX_URL_LENGTH) {
    return fail('The address is too long.');
  }
  // Spaces and control characters inside the address are not allowed.
  if (/[\s\u0000-\u001F\u007F]/.test(text)) {
    return fail('The address must not contain spaces or hidden characters.');
  }

  // Many people paste "example.com" without https://, so we add it.
  if (!text.includes('://')) {
    text = 'https://' + text;
  }

  let url;
  try {
    url = new URL(text);
  } catch (err) {
    return fail('That is not a valid website address.');
  }

  if (!ALLOWED_PROTOCOLS.includes(url.protocol)) {
    return fail('Only http and https addresses are allowed.');
  }
  if (url.username !== '' || url.password !== '') {
    return fail('Addresses that contain a username or password are not allowed.');
  }
  if (!ALLOWED_PORTS.includes(url.port)) {
    return fail('Only the standard web ports (80 and 443) are allowed.');
  }

  return { ok: true, url };
}

module.exports = { validateUrlFormat, MAX_URL_LENGTH };