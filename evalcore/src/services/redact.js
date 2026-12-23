const util = require('util');

// Removes secret values from text before it is written to a log.
// A value shorter than 8 characters is not removed, because it could match normal text.
const MIN_REDACT_LENGTH = 8;
const HIDDEN = '[hidden]';

function createRedactor(values = []) {
  // The longest values first, so a value that contains another one is removed completely.
  const list = [...new Set(values.filter((v) => typeof v === 'string' && v.length >= MIN_REDACT_LENGTH))].sort(
    (a, b) => b.length - a.length
  );
  return function redact(text) {
    let result = String(text);
    for (const value of list) result = result.split(value).join(HIDDEN);
    return result;
  };
}

// A logger with the same functions as console (log, info, warn, error), but every
// message is cleaned first. An error is written with its stack, as console does.
function createSafeLogger(redact, target = console) {
  function clean(arg) {
    if (arg instanceof Error) return redact(arg.stack || arg.message);
    if (typeof arg === 'string') return redact(arg);
    if (arg !== null && typeof arg === 'object') return redact(util.inspect(arg, { depth: 4 }));
    return arg;
  }
  const wrap = (name) => (...args) => target[name](...args.map(clean));
  return { log: wrap('log'), info: wrap('info'), warn: wrap('warn'), error: wrap('error') };
}

module.exports = { createRedactor, createSafeLogger, MIN_REDACT_LENGTH, HIDDEN };
