// Turns the Set-Cookie headers of the page (see headerProbe.js) into the result of criterion A19,
// "Cookie security attributes" (OWASP A02). No network code: it only judges facts. A module only MEASURES.
//
// Every cookie that the page sets is looked at for three protections:
//   secure     the Secure attribute (the cookie is never sent over plain HTTP)
//   httpOnly   the HttpOnly attribute (scripts cannot read the cookie)
//   sameSite   SameSite=Strict or SameSite=Lax (the cookie is not sent with requests that come from other websites).
//              A missing SameSite does not count (browsers then use Lax, but the website did not say so), and neither does None.
// The measured value is the number of cookies that have all three. The value of a cookie is never read or saved: only its name
// (cut) and its attributes. A page that sets no cookie has nothing to check: that is "not applicable", not a perfect score.
// Limit: only the cookies in the headers of the page itself are seen. Cookies set by scripts or by other requests are not.

const MAX_NAME_LENGTH = 80;
const PROTECTIONS = ['secure', 'httpOnly', 'sameSite'];
const PROTECTION_WORDS = { secure: 'Secure', httpOnly: 'HttpOnly', sameSite: 'SameSite (Strict or Lax)' };

// One raw Set-Cookie text -> { name, secure, httpOnly, sameSite } or null when it is not a cookie.
function parseSetCookie(raw) {
  const parts = String(raw).split(';');
  const pair = parts[0];
  const at = pair.indexOf('=');
  if (at <= 0) return null;
  const name = pair.slice(0, at).trim();
  if (!name) return null;
  let secure = false;
  let httpOnly = false;
  let sameSite = null;
  for (const part of parts.slice(1)) {
    const text = part.trim();
    const eq = text.indexOf('=');
    const key = (eq === -1 ? text : text.slice(0, eq)).trim().toLowerCase();
    const value = eq === -1 ? '' : text.slice(eq + 1).trim().replace(/^"|"$/g, '');
    if (key === 'secure') secure = true;
    else if (key === 'httponly') httpOnly = true;
    else if (key === 'samesite' && sameSite === null) sameSite = value.toLowerCase();
  }
  return { name: name.length > MAX_NAME_LENGTH ? `${name.slice(0, MAX_NAME_LENGTH)}...` : name, secure, httpOnly, sameSite };
}

function judge(cookie) {
  const sameSiteOk = cookie.sameSite === 'strict' || cookie.sameSite === 'lax';
  const problems = [];
  if (!cookie.secure) problems.push('secure');
  if (!cookie.httpOnly) problems.push('httpOnly');
  if (!sameSiteOk) problems.push('sameSite');
  return {
    name: cookie.name,
    secure: cookie.secure,
    httpOnly: cookie.httpOnly,
    sameSite: cookie.sameSite === 'strict' ? 'Strict' : cookie.sameSite === 'lax' ? 'Lax' : cookie.sameSite === 'none' ? 'None' : cookie.sameSite === null ? null : 'invalid',
    protected: problems.length === 0,
    problems,
  };
}

// Input: { finalUrl, probe (kind "ok") }. Output: { measuredValue?, measurement } (no value when the page sets no cookie).
function analyzeCookies({ finalUrl, probe }) {
  const parsed = (probe.cookies || []).map(parseSetCookie);
  const cookies = parsed.filter(Boolean).map(judge);
  const skipped = parsed.length - cookies.length;
  const base = { unit: 'cookies', metric: 'cookie-attributes', httpsPage: finalUrl.protocol === 'https:' };
  if (cookies.length === 0) {
    return { measuredValue: null, measurement: { ...base, applicable: false, passed: 0, total: 0, skipped, cookies: [] } };
  }
  const attributes = Object.fromEntries(PROTECTIONS.map((name) => [name, { passed: cookies.filter((cookie) => !cookie.problems.includes(name)).length, total: cookies.length }]));
  const passed = cookies.filter((cookie) => cookie.protected).length;
  return { measuredValue: passed, measurement: { ...base, applicable: true, passed, total: cookies.length, skipped, attributes, cookies } };
}

module.exports = { analyzeCookies, parseSetCookie, judge, PROTECTIONS, PROTECTION_WORDS };
