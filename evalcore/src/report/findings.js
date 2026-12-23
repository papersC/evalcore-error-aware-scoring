// Turns the measurement of one criterion into a clear sentence for the report (the GAP table, the "Brief Finding" column and the
// "Finding" line of a recommendation). The sentences describe the problem directly: they never show raw values such as "5.1 s."
// or internal labels such as "AI rubric level 3". For the criteria that are judged on a written scale (A6 to A10 and A20), the
// sentence is the description of the level that was reached (from the scoring tables of Appendix A), with the specific reason
// of the assessment added when there is one.
//
// Input: { code, score, value, details, note } of one criterion. Output: a sentence, or '' when nothing useful can be said
// (the caller then uses its own fallback).
const { RUBRIC_TABLES } = require('./rubricTables');

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const isNumber = (value) => typeof value === 'number' && Number.isFinite(value);
const asList = (value) => (Array.isArray(value) ? value : []);

// A number with at most "digits" decimals and no trailing zeros: 5.10 -> "5.1", 0.0432 -> "0.043".
const fmt = (value, digits = 2) => String(Number(value.toFixed(digits)));
const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);

// The description of the level that was reached, from Appendix A.
function meaningOf(code, score) {
  const table = RUBRIC_TABLES.find((item) => item.code === code);
  const row = table && table.rows.find((entry) => entry[0] === score);
  return row ? sentence(row[1]) : '';
}

// The titles of the checks of an object { name: { passed, title } } that did not pass. A check that could not be judged is not blamed.
function failedTitles(checks) {
  return Object.values(isObject(checks) ? checks : {})
    .filter((check) => isObject(check) && check.passed === false && check.inconclusive !== true && typeof check.title === 'string')
    .map((check) => check.title);
}

const joinList = (items) => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items[items.length - 1]}`);

// What the report says when the criterion is fully met (a score of 5).
const FULLY_MET = {
  A1: () => 'Every image has a valid text alternative.',
  A2: () => 'Every text element meets the minimum contrast ratio of 4.5:1.',
  A3: () => 'Every interactive element can be reached with the keyboard and shows a visible focus indicator.',
  A4: () => 'The page declares its language and text direction correctly.',
  A5: () => 'Every interactive element has a clear label.',
  A11: ({ value }) => `The main content appeared after ${fmt(value)} seconds, which is within the good range of 2.5 seconds.`,
  A12: ({ value }) => `The layout stayed stable while the page loaded (layout shift score ${fmt(value, 3)}).`,
  A13: ({ value }) => `The page reacted to visitor actions within ${fmt(value, 0)} ms, which is within the good range of 200 ms.`,
  A14: () => 'All five mobile checks were passed.',
  A15: ({ value }) => `The page weighs ${fmt(value)} MB, which is light enough to load quickly.`,
  A16: () => 'The website uses a valid HTTPS connection with a trusted certificate, redirects plain HTTP to HTTPS, and uses strong encryption.',
  A17: () => 'All six recommended security headers are present.',
  A18: () => 'No cross-site scripting or SQL injection problem was found.',
  A19: () => 'Every cookie carries the Secure, HttpOnly and SameSite protections.',
};

const SECTION_LABELS = {
  collection: 'the data that is collected',
  use: 'how the data is used',
  sharing: 'who the data is shared with',
  rights: 'the right to delete data',
  contact: 'a contact for privacy questions',
  retention: 'how long the data is kept',
  security: 'how the data is protected',
  cookies: 'the use of cookies',
  changes: 'how changes to the policy are announced',
};
const LANGUAGE_NAMES = { en: 'English', ar: 'Arabic' };

// The reason of the assessment (A6 to A10): one sentence from the AI, already cleaned and shortened by the module.
function reasonOf(details) {
  const reason = typeof details.reason === 'string' ? details.reason.trim() : '';
  return reason ? ` In detail: ${sentence(reason)}` : '';
}

// A20: the level description, then what is missing in each language.
function privacyFinding(code, score, details) {
  const parts = [meaningOf(code, score)];
  const languages = isObject(details.measurement) && isObject(details.measurement.languages) ? details.measurement.languages : {};
  const found = Object.keys(languages).filter((language) => isObject(languages[language]));
  if (found.length === 1 && score < 5) parts.push(`A privacy policy was found only in ${LANGUAGE_NAMES[found[0]] || found[0]}.`);
  for (const language of found) {
    const entry = languages[language];
    const missing = [...asList(entry.keyMissing), ...asList(entry.minorMissing)].map((name) => SECTION_LABELS[name]).filter(Boolean);
    if (missing.length > 0 && score < 5) parts.push(`The ${LANGUAGE_NAMES[language] || language} policy does not cover ${joinList(missing)}.`);
  }
  return parts.filter(Boolean).join(' ');
}

// What the report says when the criterion is not fully met.
const PROBLEM = {
  A1: ({ value }) => `Only ${fmt(value, 1)}% of the images have a valid text alternative, so visitors who use a screen reader receive no description of the other ${fmt(100 - value, 1)}%.`,
  A2: ({ value }) => `Only ${fmt(value, 1)}% of the text elements meet the minimum contrast ratio of 4.5:1, so the remaining ${fmt(100 - value, 1)}% is hard to read, particularly for people with low vision.`,
  A3: ({ value }) => `The keyboard score is ${fmt(value, 1)}%: some interactive elements cannot be reached with the Tab key or do not show a visible focus indicator, which excludes visitors who cannot use a mouse.`,
  A4: ({ value }) => `Only ${fmt(value, 1)}% of the language checks passed, so assistive technology may read the content in the wrong language or direction.`,
  A5: ({ value }) => `Only ${fmt(value, 1)}% of the interactive elements have a clear label, so screen readers cannot tell visitors what the remaining elements do.`,
  A11: ({ value }) => `The main content took ${fmt(value)} seconds to appear. A good result is 2.5 seconds or less; with a longer wait, many visitors leave before the page is ready.`,
  A12: ({ value }) => `The layout shifted while the page was loading (layout shift score ${fmt(value, 3)}, where 0.1 or less is good), which can make visitors click the wrong element.`,
  A13: ({ value, measurement }) => {
    const more = measurement.lowerBound === true ? ' or more' : '';
    const who = measurement.source === 'field' ? ', as experienced by real visitors,' : '';
    return `The page took ${fmt(value, 0)} ms${more}${who} to react to a tap or a click. A good result is 200 ms or less; a slower reaction makes the page feel unresponsive.`;
  },
  A14: ({ value, note }) => {
    const names = /^Not passed: (.+?)\.?$/.exec(note || '');
    return `Only ${fmt(value, 0)} of the 5 mobile checks passed${names ? ` (not passed: ${names[1]})` : ''}, so the page is harder to use on a phone.`;
  },
  A15: ({ value }) => `The page weighs ${fmt(value)} MB. Heavy pages load slowly, particularly on mobile connections; a light page weighs less than 0.5 MB.`,
  A16: ({ score, details }) => {
    if (score === 0) return 'The website does not offer a secure HTTPS connection, so the data that visitors send travels unprotected.';
    if (score === 1) return 'The HTTPS connection works, but its certificate is not valid, so browsers warn visitors and the connection cannot be trusted.';
    const measurement = isObject(details.measurement) ? details.measurement : {};
    const failed = [...failedTitles(measurement.checks), ...failedTitles(measurement.extras)];
    return failed.length > 0
      ? `The HTTPS connection is valid, but the following checks failed: ${joinList(failed)}.`
      : 'The HTTPS connection is valid, but it shows weaknesses that should be corrected.';
  },
  A17: ({ details }) => {
    const measurement = isObject(details.measurement) ? details.measurement : {};
    const missing = [...failedTitles(measurement.checks), ...failedTitles(measurement.extras)];
    const total = 6;
    const present = total - missing.length;
    return missing.length > 0
      ? `Only ${present} of the ${total} recommended security headers are present or correctly configured. The following are missing or incorrect: ${joinList(missing)}.`
      : `Not all of the ${total} recommended security headers are present.`;
  },
  A18: ({ value }) => `${fmt(value, 0)} cross-site scripting or SQL injection problem${value === 1 ? ' was' : 's were'} found, which could allow an attacker to steal visitor data or take control of the website.`,
  A19: ({ value, measurement }) => {
    const total = isNumber(measurement.total) ? measurement.total : null;
    return total
      ? `Only ${fmt(value, 0)} of ${total} cookies carry all three protections (Secure, HttpOnly and SameSite), so the others can be intercepted or misused.`
      : 'Some cookies lack the Secure, HttpOnly or SameSite protections, so they can be intercepted or misused.';
  },
};

const SCALE_CRITERIA = ['A6', 'A7', 'A8', 'A9', 'A10'];

function findingFor({ code, score, value, details, note }) {
  if (!Number.isInteger(score) || score < 0 || score > 5) return '';
  const info = isObject(details) ? details : {};
  const measurement = isObject(info.measurement) ? info.measurement : {};
  const number = isNumber(value) ? value : null;
  try {
    if (SCALE_CRITERIA.includes(code)) return `${meaningOf(code, score)}${score < 5 ? reasonOf(info) : ''}`.trim();
    if (code === 'A20') return privacyFinding(code, score, info);
    if (score === 5 && FULLY_MET[code]) return FULLY_MET[code]({ value: number, details: info, measurement });
    const make = PROBLEM[code];
    if (!make) return '';
    // The sentences that show a measured number need that number.
    if (['A1', 'A2', 'A3', 'A4', 'A5', 'A11', 'A12', 'A13', 'A14', 'A15', 'A18', 'A19'].includes(code) && number === null) return '';
    return make({ score, value: number, details: info, measurement, note });
  } catch (error) {
    return '';
  }
}

module.exports = { findingFor, meaningOf, SECTION_LABELS };
