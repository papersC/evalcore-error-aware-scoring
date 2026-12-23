// Small helpers for the pages (EJS). The icons are our own fixed SVG drawings, so they are safe to print without escaping.
const PATHS = {
  'arrow-left': '<path d="m15 18-6-6 6-6" /><path d="M9 12h10" />',
  'arrow-right': '<path d="m9 18 6-6-6-6" /><path d="M5 12h10" />',
  check: '<path d="m5 12 4 4L19 6" />',
  'chevron-down': '<path d="m7 10 5 5 5-5" />',
  clock: '<circle cx="12" cy="12" r="9" /><path d="M12 7v5l3 2" />',
  download: '<path d="M12 3v12" /><path d="m7 10 5 5 5-5" /><path d="M5 20h14" />',
  file: '<path d="M6 3h8l4 4v14H6z" /><path d="M14 3v5h4" /><path d="M9 13h6M9 17h6" />',
  globe: '<circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c3 3.4 3 14.6 0 18M12 3c-3 3.4-3 14.6 0 18" />',
  info: '<circle cx="12" cy="12" r="9" /><path d="M12 11v5M12 8h.01" />',
  lock: '<rect x="5" y="10" width="14" height="11" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" />',
  logout: '<path d="M10 5H5v14h5" /><path d="M13 8l4 4-4 4M17 12H9" />',
  plus: '<path d="M12 5v14M5 12h14" />',
  search: '<circle cx="11" cy="11" r="7" /><path d="m20 20-4-4" />',
  shield: '<path d="M12 3 5 6v5c0 4.5 2.8 8.1 7 10 4.2-1.9 7-5.5 7-10V6z" /><path d="m9 12 2 2 4-4" />',
  trash: '<path d="M4 7h16M9 3h6l1 4H8zM7 7l1 14h8l1-14" /><path d="M10 11v6M14 11v6" />',
  warning: '<path d="M12 3 2.8 20h18.4z" /><path d="M12 9v4M12 16.5h.01" />',
  x: '<path d="m6 6 12 12M18 6 6 18" />',
};

function icon(name, size = 20) {
  const paths = PATHS[name] || '';
  const px = Number(size) || 20;
  return `<svg aria-hidden="true" class="icon" fill="none" height="${px}" viewBox="0 0 24 24" width="${px}">${paths}</svg>`;
}

// The CSS class of a rating text: "Needs Improvement" -> "needs".
function ratingClass(rating) {
  const text = String(rating || '').toLowerCase();
  if (text.startsWith('needs')) return 'needs';
  if (['poor', 'acceptable', 'good', 'excellent'].includes(text)) return text;
  return '';
}

// The class that sets how much of the score ring is filled: a score from 0 to 5 -> "ring-60".
function ringClass(score) {
  const value = Number(score);
  if (!Number.isFinite(value)) return 'ring-0';
  return `ring-${Math.max(0, Math.min(100, Math.round(value * 20)))}`;
}

// A width class for a bar: a score from 0 to 5 -> "pct-60". (A class is used, because the security rules do not allow style attributes.)
function pctClass(score) {
  const value = Number(score);
  if (!Number.isFinite(value)) return 'pct-0';
  return `pct-${Math.max(0, Math.min(100, Math.round(value * 20)))}`;
}

// "https://www.example.com/path" -> "www.example.com"
function siteName(address) {
  try {
    return new URL(address).hostname.replace(/^www\./, '');
  } catch (err) {
    return String(address || '').slice(0, 80);
  }
}

function dateText(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
}

module.exports = { icon, ratingClass, pctClass, ringClass, siteName, dateText };