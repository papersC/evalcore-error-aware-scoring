require('dotenv').config({ quiet: true });
const { Pool } = require('pg');

// Stop early with a clear message if a setting is missing from the .env file.
const required = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
const missing = required.filter((name) => !process.env[name]);
if (missing.length > 0) {
  throw new Error(`Missing settings in the .env file: ${missing.join(', ')}`);
}

// A pool keeps a few database connections open and reuses them.
const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});

pool.on('error', (err) => {
  console.error('Unexpected database error:', err.message);
});

module.exports = { pool };
