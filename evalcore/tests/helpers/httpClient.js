// A small web client for the tests. Like a browser, it keeps the cookies and
// sends them back. It never follows redirects, so the tests can read them.

function createClient(base, defaultHeaders = {}) {
  let cookies = {};

  function cookieHeader() {
    return Object.entries(cookies)
      .map(([name, value]) => `${name}=${value}`)
      .join('; ');
  }

  // Remembers the cookies the server sets, and forgets those it removes.
  function store(response) {
    for (const line of response.headers.getSetCookie()) {
      const [pair, ...attributes] = line.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((a) => /^\s*(max-age=0|expires=thu, 01 jan 1970)/i.test(a));
      if (expired || value === '') delete cookies[name];
      else cookies[name] = value;
    }
  }

  async function request(path, options = {}) {
    const headers = { ...defaultHeaders, ...(options.headers || {}) };
    const cookie = cookieHeader();
    if (cookie) headers.Cookie = cookie;
    const response = await fetch(`${base}${path}`, { redirect: 'manual', ...options, headers });
    store(response);
    return response;
  }

  async function get(path, headers) {
    return request(path, { headers });
  }

  // Sends a form like a browser does.
  async function post(path, fields, headers) {
    return request(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(headers || {}) },
      body: new URLSearchParams(fields).toString(),
    });
  }

  // Reads the hidden form token from a page, as the browser would send it back.
  async function csrfFrom(path) {
    const html = await (await get(path)).text();
    const match = html.match(/name="_csrf" value="([0-9a-f]{64})"/);
    return match ? match[1] : null;
  }

  return {
    get,
    post,
    request,
    csrfFrom,
    cookies: () => ({ ...cookies }),
    setCookie: (name, value) => {
      cookies[name] = value;
    },
    clear: () => {
      cookies = {};
    },
  };
}

module.exports = { createClient };