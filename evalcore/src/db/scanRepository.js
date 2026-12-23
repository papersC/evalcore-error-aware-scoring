const { pool: defaultPool } = require('./pool');
const { sanitizeDeep, sanitizeText } = require('../services/sanitize');

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// All database work for scans is in this file. Every query uses placeholders
// ($1, $2 ...), so user text is never joined into the SQL.
function createScanRepository(pool = defaultPool) {
  // Saves a new scan with the status "queued".
  async function createScan({ userId, url }) {
    const result = await pool.query(
      `INSERT INTO scans (user_id, url)
       VALUES ($1, $2)
       RETURNING id, user_id, url, status, created_at`,
      [userId, url]
    );
    return result.rows[0];
  }

  // Returns the scan only if it belongs to this user. Otherwise returns null,
  // so one user can never open the scan of another user.
  async function getScanForUser(scanId, userId) {
    if (!UUID_PATTERN.test(scanId)) return null;
    const result = await pool.query(
      `SELECT id, user_id, url, final_url, status, error_message, overall_score,
              created_at, started_at, finished_at, pages
       FROM scans
       WHERE id = $1 AND user_id = $2`,
      [scanId, userId]
    );
    return result.rows[0] || null;
  }

  // The scans of one user, newest first (for the pages "My scans" and "Recent scans").
  async function listScansForUser(userId, limit = 100) {
    const result = await pool.query(
      `SELECT id, url, final_url, status, overall_score, created_at, finished_at
       FROM scans
       WHERE user_id = $1
       ORDER BY created_at DESC
       LIMIT $2`,
      [userId, Math.max(1, Math.min(200, Number(limit) || 100))]
    );
    return result.rows;
  }

  // queued -> running. It only works on a scan that is still queued.
  async function markRunning(scanId) {
    const result = await pool.query(
      `UPDATE scans SET status = 'running', started_at = now()
       WHERE id = $1 AND status = 'queued'`,
      [scanId]
    );
    return result.rowCount === 1;
  }

  // running -> done. The optional errorMessage says which parts could not be completed.
   async function markDone(scanId, { finalUrl = null, overallScore = null, errorMessage = null, pages = null } = {}) {
    const result = await pool.query(
      `UPDATE scans
       SET status = 'done', finished_at = now(), final_url = $2, overall_score = $3,
           error_message = $4, pages = $5
       WHERE id = $1 AND status = 'running'`,
      [scanId, finalUrl, overallScore, errorMessage, pages === null ? null : JSON.stringify(sanitizeDeep(pages))]
    );
    return result.rowCount === 1;
  }

  // queued or running -> failed. Only a short, safe message is stored.
  async function markFailed(scanId, message) {
    const result = await pool.query(
      `UPDATE scans
       SET status = 'failed', finished_at = now(), error_message = $2
       WHERE id = $1 AND status IN ('queued', 'running')`,
      [scanId, String(message).slice(0, 500)]
    );
    return result.rowCount === 1;
  }

  // Saves the results of one scan. All results are saved together, or none.
  // Each result: { criterionCode, measuredValue, score, details, note }.
  async function saveResults(scanId, results) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      for (const item of results) {
        const result = await client.query(
          `INSERT INTO scan_results (scan_id, criterion_id, measured_value, score, details, note)
           SELECT $1, id, $3, $4, $5, $6 FROM criteria WHERE code = $2
           ON CONFLICT (scan_id, criterion_id) DO UPDATE
           SET measured_value = EXCLUDED.measured_value,
               score = EXCLUDED.score,
               details = EXCLUDED.details,
               note = EXCLUDED.note`,
                    [
            scanId,
            item.criterionCode,
            item.measuredValue ?? null,
            item.score ?? null,
            item.details === undefined ? null : JSON.stringify(sanitizeDeep(item.details)),
            item.note == null ? null : sanitizeText(item.note, 2000),
          ]
        );
        if (result.rowCount !== 1) {
          throw new Error(`Unknown criterion code: ${item.criterionCode}`);
        }
      }
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  // Returns the saved results of a scan, in the order A1 to A20.
  async function getResults(scanId) {
    const result = await pool.query(
      `SELECT c.code, c.dimension, c.name, r.measured_value, r.score, r.details, r.note
       FROM scan_results r
       JOIN criteria c ON c.id = r.criterion_id
       WHERE r.scan_id = $1
       ORDER BY c.id`,
      [scanId]
    );
    return result.rows;
  }

  // Deletes a scan (its results, issues and page list go with it). Only the owner can do it, and only when the scan is not running:
  // a scan that is still running would try to save its results into a scan that is gone. Returns true when a scan was deleted.
  async function deleteScanForUser(scanId, userId) {
    if (!UUID_PATTERN.test(scanId)) return false;
    const result = await pool.query(
      `DELETE FROM scans
       WHERE id = $1 AND user_id = $2 AND status IN ('done', 'failed')`,
      [scanId, userId]
    );
    return result.rowCount === 1;
  }

  // Deletes the scans that finished more than "days" days ago (and old scans that never finished). Returns how many were deleted.
  async function deleteExpired(days) {
    const result = await pool.query(
      `DELETE FROM scans
       WHERE COALESCE(finished_at, created_at) < now() - make_interval(days => $1::int)`,
      [days]
    );
    return result.rowCount;
  }

  return { createScan, deleteScanForUser, deleteExpired, getScanForUser, listScansForUser, markRunning, markDone, markFailed, saveResults, getResults };
}

module.exports = { createScanRepository, ...createScanRepository() };