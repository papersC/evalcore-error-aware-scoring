// Cleans text that comes from other websites.
// The text is never trusted: it is cleaned before it is saved and before it is shown.
// The pages also escape the text (EJS), so this is a second layer.

// Control characters (but not tab or new line), the null character, and the delete character.
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F]/g;
// Characters that change the direction of the text (they can hide the real order of the text).
const DIRECTION = /[\u202A-\u202E\u2066-\u2069\u200E\u200F\u061C]/g;
// Characters that cannot be seen (zero width, byte order mark, line and paragraph separators).
const INVISIBLE = /[\u200B-\u200D\u2060\uFEFF\u2028\u2029]/g;

const DEFAULTS = { maxString: 2000, maxDepth: 6, maxKeys: 200, maxItems: 200 };

// One text: cleaned, spaces made single, and cut to a maximum length (counted in characters, not in code units).
function sanitizeText(value, max = DEFAULTS.maxString) {
  const text = typeof value === 'string' ? value : '';
  const clean = text
    .replace(CONTROL, '')
    .replace(DIRECTION, '')
    .replace(INVISIBLE, '')
    .replace(/\s+/g, ' ')
    .trim();
  const characters = Array.from(clean);
  return characters.length > max ? `${characters.slice(0, max).join('')}...` : clean;
}

// Any value (object, list, text, number): the texts inside are cleaned, the size is limited.
// Only plain data is kept, so the result can always be saved as JSON.
function sanitizeDeep(value, options = {}, depth = 0) {
  const { maxString, maxDepth, maxKeys, maxItems } = { ...DEFAULTS, ...options };
  if (typeof value === 'string') return sanitizeText(value, maxString);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean' || value === null) return value;
  if (depth >= maxDepth) return null;
  if (Array.isArray(value)) {
    return value.slice(0, maxItems).map((entry) => sanitizeDeep(entry, options, depth + 1));
  }
  if (typeof value === 'object') {
    const clean = {};
    for (const key of Object.keys(value).slice(0, maxKeys)) {
      // These names can change how objects work in JavaScript.
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
      clean[sanitizeText(key, 100)] = sanitizeDeep(value[key], options, depth + 1);
    }
    return clean;
  }
  return undefined; // functions, symbols and similar things are dropped
}

module.exports = { sanitizeText, sanitizeDeep };