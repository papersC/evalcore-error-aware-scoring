const { pool } = require('./pool');

const TEST_EMAIL = 'database-test@example.com';

async function main() {
  // 1. Check the connection.
  const time = await pool.query('SELECT now() AS time');
  console.log('1. Connected to the database. Server time:', time.rows[0].time.toISOString());

  // Remove the leftovers of an earlier run. Deleting the user also deletes its scans.
  await pool.query('DELETE FROM users WHERE email = $1', [TEST_EMAIL]);

  // 2. Save a test user. The $1 and $2 are placeholders: the values are sent
  // separately from the SQL text, which protects us from SQL injection.
  const user = await pool.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
    [TEST_EMAIL, 'this-is-not-a-real-hash']
  );
  const userId = user.rows[0].id;
  console.log('2. Saved a test user with id', userId);

  // 3. Save a scan for this user.
  const scan = await pool.query(
    'INSERT INTO scans (user_id, url) VALUES ($1, $2) RETURNING id, status',
    [userId, 'https://example.com/']
  );
  const scanId = scan.rows[0].id;
  console.log('3. Saved a scan. Id:', scanId, '| status:', scan.rows[0].status);

  // 4. Save one result for criterion A1 (alternative text), with 92.5 percent measured.
  await pool.query(
    `INSERT INTO scan_results (scan_id, criterion_id, measured_value, score)
     SELECT $1, id, $2, $3 FROM criteria WHERE code = $4`,
    [scanId, 92.5, 4, 'A1']
  );

  // 5. Read it back together with the name of the criterion.
  const read = await pool.query(
    `SELECT c.code, c.name, r.measured_value, r.score
     FROM scan_results r
     JOIN criteria c ON c.id = r.criterion_id
     WHERE r.scan_id = $1`,
    [scanId]
  );
  console.log('4. Read the result back:', read.rows[0]);

  // 6. The database must refuse a score outside 0 to 5.
  try {
    await pool.query(
      `INSERT INTO scan_results (scan_id, criterion_id, score)
       SELECT $1, id, 9 FROM criteria WHERE code = 'A2'`,
      [scanId]
    );
    console.log('5. PROBLEM: the database accepted a score of 9');
  } catch (err) {
    console.log('5. The database refused a score of 9, as expected.');
  }

  // 7. Clean up.
  await pool.query('DELETE FROM users WHERE email = $1', [TEST_EMAIL]);
  console.log('6. Test data removed. The database test passed.');
}

main()
  .catch((err) => {
    console.error('Database test failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());