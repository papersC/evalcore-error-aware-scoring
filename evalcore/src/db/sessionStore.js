const session = require('express-session');
const connectPgSimple = require('connect-pg-simple');
const { pool: defaultPool } = require('./pool');

// Keeps the sessions in the "session" table of PostgreSQL, so a
// restart of the program does not log everyone out. Expired rows are deleted
// automatically every 15 minutes.
function createSessionStore(pool = defaultPool, options = {}) {
  const PgStore = connectPgSimple(session);
  return new PgStore({ pool, tableName: 'session', ...options });
}

module.exports = { createSessionStore };