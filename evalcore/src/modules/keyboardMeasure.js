// Turns the raw result of the keyboard test (src/browser/keyboardTest.js)
// into the measured value, the note and the evidence of criterion A3.
//
// This file has no browser code, so it can be tested without Chrome.
//
// A3 = "Keyboard navigation and focus visibility". For every interactive element of the page:
//   1. can a person reach it with the Tab key?          (reachable)
//   2. does a visible focus indicator appear on it?       (focus visible)
// The measured value is: reachable share x focus-visible share, as a percentage.
// Example: 9 of 10 elements reachable (90%) and 8 of 9 reached elements show focus (88.88%)
// gives 80.
const EVIDENCE_LIMIT = 10;

// Removes control characters and cuts a text to a maximum length.
function cut(value, max) {
  const text = typeof value === 'string' ? value : '';
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

// A safe, short description of an element, as it comes from the page.
function cleanLabel(label) {
  const source = label && typeof label === 'object' ? label : {};
  return {
    tag: cut(source.tag, 30).toLowerCase(),
    text: cut(source.text, 80),
    selector: cut(source.selector, 300),
    html: cut(source.html, 200),
  };
}

// The candidates that count for the measurement. If the test stopped early (too many
// elements, or no time left), only the part of the page that was reached is measured,
// so elements further down are not counted as "not reachable" by mistake.
//
// Normally the Tab key goes through the page from the top, so "the part that was reached" is
// the start of the page, up to the last element that was reached. But some pages move the focus
// somewhere else first (for example a cookie notice or a dialog at the end of the page). Then
// the reached elements are far apart, and the start of the page up to the last one would
// contain many elements that were never given a chance. If less than half of the elements in
// that part were reached, only the reached elements are measured.
function selectCandidates(raw) {
  const candidates = Array.isArray(raw.candidates) ? raw.candidates : [];
  if (!raw.truncated) return { list: candidates, scattered: false };
  const reachedSet = new Set(raw.reached);
  const reachedPositions = candidates.filter((c) => c.docIndex !== null && reachedSet.has(c.id)).map((c) => c.docIndex);
  if (reachedPositions.length === 0) return { list: candidates.filter((c) => c.docIndex === null), scattered: false };
  const last = Math.max(...reachedPositions);
  const upToLast = candidates.filter((c) => c.docIndex === null || c.docIndex <= last);
  const reachedInPart = upToLast.filter((c) => reachedSet.has(c.id)).length;
  if (reachedInPart * 2 < upToLast.length) return { list: candidates.filter((c) => reachedSet.has(c.id)), scattered: true };
  return { list: upToLast, scattered: false };
}

function consideredCandidates(raw) {
  return selectCandidates(raw).list;
}

// The ids of the elements that need a description in the evidence.
function pickEvidenceIds(raw, limit = EVIDENCE_LIMIT) {
  const considered = consideredCandidates(raw);
  const reachedSet = new Set(raw.reached);
  const unreachable = considered.filter((c) => !reachedSet.has(c.id)).slice(0, limit).map((c) => c.id);
  const missing = raw.reached.filter((id) => raw.focus[id] === 'missing').slice(0, limit);
  const ids = [...unreachable, ...missing];
  if (raw.trap) ids.push(raw.trap.id);
  return ids;
}

const plural = (count, one, many) => (count === 1 ? one : many);

function shortName(label) {
  if (!label) return 'an element';
  const clean = cleanLabel(label);
  return `<${clean.tag || 'element'}>${clean.text ? ` "${clean.text}"` : ''}`;
}

// raw      the result of runKeyboardTest()
// labels   { [id]: description } for the ids from pickEvidenceIds()
function summarizeKeyboard(raw, labels = {}) {
  const { list: considered, scattered } = selectCandidates(raw);
  const totalCandidates = Array.isArray(raw.candidates) ? raw.candidates.length : considered.length;
  const reachedSet = new Set(raw.reached);
  const reached = considered.filter((c) => reachedSet.has(c.id));
  const state = (id) => raw.focus[id] || 'untested';

  const interactive = considered.length;
  const reachable = reached.length;
  const tested = reached.filter((c) => state(c.id) !== 'untested');
  const visible = tested.filter((c) => state(c.id) === 'visible' || state(c.id) === 'inconclusive').length;
  const inconclusive = tested.filter((c) => state(c.id) === 'inconclusive').length;
  const missing = tested.filter((c) => state(c.id) === 'missing');

  const measurement = {
    unit: 'percent',
    applicable: interactive > 0,
    interactive,
    reachable,
    tested: tested.length,
    focusVisible: visible,
    missingIndicator: tested.length - visible,
    inconclusive,
    truncated: Boolean(raw.truncated),
    scattered,
    totalInteractive: totalCandidates,
    presses: raw.presses || 0,
    setupMs: raw.setupMs || 0,
    elapsedMs: raw.elapsedMs || 0,
    trap: Boolean(raw.trap),
    loop: Boolean(raw.loop),
    frames: raw.frames || 0,
  };

  const unreachableList = considered.filter((c) => !reachedSet.has(c.id));
  const evidence = {
    unreachable: unreachableList.slice(0, EVIDENCE_LIMIT).map((c) => ({ kind: c.kind, ...cleanLabel(labels[c.id]) })),
    noFocusIndicator: missing.slice(0, EVIDENCE_LIMIT).map((c) => cleanLabel(labels[c.id])),
    trap: raw.trap ? cleanLabel(labels[raw.trap.id]) : null,
  };

  // The sentences of the note, the most important first.
  const sentences = [];
  if (raw.trap) {
    sentences.push(`Keyboard trap: the Tab key cannot move the focus away from ${shortName(labels[raw.trap.id])}.`);
  } else if (raw.loop && unreachableList.length > 0) {
    sentences.push('The keyboard focus moves around a small group of elements and never leaves it (for example a dialog that cannot be closed).');
  }
  if (unreachableList.length > 0) {
    sentences.push(
      `${unreachableList.length} of ${interactive} interactive ${plural(interactive, 'element', 'elements')} cannot be reached with the Tab key.`
    );
  }
  if (tested.length > 0 && tested.length - visible > 0) {
    const count = tested.length - visible;
    sentences.push(
      `${count} of ${tested.length} reached ${plural(tested.length, 'element', 'elements')} ${plural(count, 'shows', 'show')} no visible focus indicator.`
    );
  }
  if (reachable > tested.length) {
    sentences.push(`The focus indicator was checked for ${tested.length} of ${reachable} reached elements.`);
  }
  if (scattered) {
    sentences.push(
      `Only ${reachable} of ${totalCandidates} interactive elements were tested, because the keyboard focus did not follow the page from the top (for example a cookie notice or a dialog took it) or the time ran out. Whether the other elements can be reached was not judged.`
    );
  } else if (raw.truncated) {
    sentences.push('The test stopped early, so only the first part of the page was tested.');
  }
  if (raw.frames > 0) sentences.push('Content inside frames was not tested.');

  if (interactive === 0) {
    return { measurement, evidence, note: ['The page has no interactive elements to test with the keyboard.', ...sentences].join(' ') };
  }

  // The measured value. Whole numbers are used for the calculation, and the result is
  // cut (not rounded up) to two decimals, like the other criteria.
  let value;
  if (reachable === 0) value = 0;
  else if (tested.length === 0) value = Math.floor((reachable * 10000) / interactive) / 100;
  else value = Math.floor((reachable * visible * 10000) / (interactive * tested.length)) / 100;

  const result = { measuredValue: value, measurement, evidence };
  if (sentences.length > 0) result.note = sentences.join(' ');
  return result;
}

module.exports = { summarizeKeyboard, pickEvidenceIds, consideredCandidates, cleanLabel, EVIDENCE_LIMIT };