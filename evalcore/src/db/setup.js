const fs = require('fs');
const path = require('path');
const { pool } = require('./pool');

async function main() {
  // Read schema.sql and run it. It can be run again without harm.
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await pool.query(sql);

  const result = await pool.query('SELECT COUNT(*)::int AS total FROM criteria');
  console.log(`Database is ready. Criteria in the table: ${result.rows[0].total}`);
}

main()
  .catch((err) => {
    console.error('Database setup failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());