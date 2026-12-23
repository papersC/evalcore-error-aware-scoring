const { pool } = require('./pool');
const repo = require('./scanRepository');

const EMAILS = ['scan-test-1@example.com', 'scan-test-2@example.com'];

function check(label, condition) {
  console.log(`${condition ? 'OK     ' : 'PROBLEM'} ${label}`);
  if (!condition) process.exitCode = 1;
}

async function main() {
  await pool.query('DELETE FROM users WHERE email = ANY($1)', [EMAILS]);
  const a = (await pool.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAILS[0], 'x'])).rows[0].id;
  const b = (await pool.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAILS[1], 'x'])).rows[0].id;

  // Create and read.
  const scan = await repo.createScan({ userId: a, url: 'https://example.com/' });
  check('a new scan is queued', scan.status === 'queued');
  check('the owner can read the scan', (await repo.getScanForUser(scan.id, a)).url === 'https://example.com/');
  check('another user cannot read the scan', (await repo.getScanForUser(scan.id, b)) === null);
  check('a bad id gives null, not an error', (await repo.getScanForUser('not-a-uuid', a)) === null);

  // Status changes in the right order only.
  check('queued -> running works', (await repo.markRunning(scan.id)) === true);
  check('running twice is refused', (await repo.markRunning(scan.id)) === false);

  // Results: all or none.
  await repo.saveResults(scan.id, [
    { criterionCode: 'A1', measuredValue: 92.5, score: 4, details: { images: 40, missing: 3 }, note: 'test' },
    { criterionCode: 'A2', measuredValue: 80, score: 3 },
  ]);
  let rows = await repo.getResults(scan.id);
  check('two results saved and read back in order', rows.length === 2 && rows[0].code === 'A1' && rows[1].code === 'A2');
  check('details (JSON) read back', rows[0].details.missing === 3);

  await repo.saveResults(scan.id, [{ criterionCode: 'A1', measuredValue: 50, score: 2 }]);
  rows = await repo.getResults(scan.id);
  check('saving A1 again updates it, no duplicate', rows.length === 2 && rows[0].score === 2);

  let failed = false;
  try {
    await repo.saveResults(scan.id, [
      { criterionCode: 'A3', score: 5 },
      { criterionCode: 'A99', score: 5 },
    ]);
  } catch (err) { failed = true; }
  rows = await repo.getResults(scan.id);
  check('an unknown criterion fails and nothing from that batch is saved', failed && rows.length === 2);

  failed = false;
  try { await repo.saveResults(scan.id, [{ criterionCode: 'A4', score: 9 }]); } catch (err) { failed = true; }
  check('the database refuses a score of 9', failed);

  // Finish.
  check('running -> done works', (await repo.markDone(scan.id, { finalUrl: 'https://example.com/' })) === true);
  check('done cannot be marked failed', (await repo.markFailed(scan.id, 'late error')) === false);
  const done = await repo.getScanForUser(scan.id, a);
  check('status is done and times are set', done.status === 'done' && done.started_at && done.finished_at);

  const scan2 = await repo.createScan({ userId: a, url: 'https://example.org/' });
  check('queued -> failed works', (await repo.markFailed(scan2.id, 'We could not reach this website.')) === true);
  check('the failure message is saved', (await repo.getScanForUser(scan2.id, a)).error_message === 'We could not reach this website.');

  await pool.query('DELETE FROM users WHERE email = ANY($1)', [EMAILS]);
  console.log('Test data removed.');
}

main()
  .catch((err) => { console.error('Test failed:', err.message); process.exitCode = 1; })
  .finally(() => pool.end());