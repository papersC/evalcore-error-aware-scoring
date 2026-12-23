const { pool: defaultPool } = require('./pool');

// All database work for users is in this file. Every query uses placeholders
// ($1, $2 ...), so user text is never joined into the SQL.
// Emails are always saved and searched in lower case (see normalizeEmail).
function createUserRepository(pool = defaultPool) {
  // Saves a new user. If the email is already used, nothing is saved and the
  // result is null. The database decides this, so two people who register with
  // the same email at the same moment cannot both succeed.
  async function createUser({ email, passwordHash }) {
    const result = await pool.query(
      `INSERT INTO users (email, password_hash)
       VALUES ($1, $2)
       ON CONFLICT (email) DO NOTHING
       RETURNING id, email, created_at`,
      [email, passwordHash]
    );
    return result.rows[0] || null;
  }

  // Returns the user with this email, or null.
  async function findByEmail(email) {
    const result = await pool.query(
      `SELECT id, email, password_hash, created_at FROM users WHERE email = $1`,
      [email]
    );
    return result.rows[0] || null;
  }

  // Saves a new password hash for a user (used when the hash settings are upgraded).
  async function updatePasswordHash(userId, passwordHash) {
    const result = await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [
      userId,
      passwordHash,
    ]);
    return result.rowCount === 1;
  }

  return { createUser, findByEmail, updatePasswordHash };
}

module.exports = { createUserRepository, ...createUserRepository() };