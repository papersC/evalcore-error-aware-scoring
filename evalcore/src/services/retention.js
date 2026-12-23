// How long a scan is kept. A scan (its results and its page list) is deleted 30 days after it finished, if the user has not
// deleted it before. The downloadable reports (HTML and PDF) are made when they are asked for and are not stored, so only the
// saved scan needs deleting.
const RETENTION_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const CLEANUP_INTERVAL_MS = 6 * 60 * 60 * 1000; // looked at every 6 hours

// The day the scan is deleted: 30 days after it finished (or after it was made, when it never finished).
function deletionDate(scan, days = RETENTION_DAYS) {
  const base = scan && (scan.finished_at || scan.created_at);
  const date = base ? new Date(base) : null;
  if (!date || Number.isNaN(date.getTime())) return null;
  return new Date(date.getTime() + days * DAY_MS);
}

function deletionText(scan, days = RETENTION_DAYS) {
  const date = deletionDate(scan, days);
  if (!date) return '';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'Asia/Dubai' }).format(date);
}

// Deletes the old scans now and then. Starts at once, then every few hours. The timer does not keep the program alive, and a
// problem is only logged: it never stops the program. Returns a function that stops the cleanup (for the tests).
function startCleanup({ repository, logger = console, days = RETENTION_DAYS, intervalMs = CLEANUP_INTERVAL_MS, setIntervalFn = setInterval, clearIntervalFn = clearInterval } = {}) {
  const run = async () => {
    try {
      const count = await repository.deleteExpired(days);
      if (count > 0) logger.log(`Deleted ${count} scan${count === 1 ? '' : 's'} older than ${days} days.`);
    } catch (err) {
      logger.error('Deleting old scans failed:', err.message);
    }
  };
  run();
  const timer = setIntervalFn(run, intervalMs);
  if (timer && typeof timer.unref === 'function') timer.unref();
  return () => clearIntervalFn(timer);
}

module.exports = { RETENTION_DAYS, deletionDate, deletionText, startCleanup, CLEANUP_INTERVAL_MS };
