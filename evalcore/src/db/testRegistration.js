// A full check with the real web server, the real hashing and the real database.
// (Every form needs its token, so the check
// now loads the form first, like a browser does.)
const { pool } = require('./pool');
const { createApp } = require('../app');
const { createClient } = require('../../tests/helpers/httpClient');
const { verifyPassword } = require('../services/passwordHasher');

const EMAIL = 'registration-test@example.com';
const PASSWORD = 'blue-river-window-42';
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

async function main() {
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);

  const app = createApp();
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Every call is a new visitor: it opens the form, takes the token, and sends the form.
  const send = async (fields) => {
    const client = createClient(base);
    const token = await client.csrfFrom('/register');
    return client.post('/register', { _csrf: token, ...fields });
  };

  try {
    // 1. Register.
    const first = await send({ email: ` ${EMAIL.toUpperCase()} `, password: PASSWORD, confirmPassword: PASSWORD });
    check('1. Registration answers 303 (redirect)', first.status === 303);

    // 2. What is in the database?
    const row = (await pool.query('SELECT * FROM users WHERE email = $1', [EMAIL])).rows[0];
    check('2. The user is saved with a clean lower-case email', Boolean(row));
    check('3. The saved password is a hash, not the password', row.password_hash.startsWith('scrypt$32768$8$3$') && !row.password_hash.includes(PASSWORD));
    check('4. The hash accepts the right password', await verifyPassword(PASSWORD, row.password_hash));
    check('5. The hash refuses a wrong password', !(await verifyPassword('wrong-password-123', row.password_hash)));

    // 3. The same email again, in capital letters.
    const second = await send({ email: EMAIL.toUpperCase(), password: PASSWORD, confirmPassword: PASSWORD });
    const count = (await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE email = $1', [EMAIL])).rows[0].n;
    check('6. The same email again is refused (400) and no second user is saved', second.status === 400 && count === 1);

    // 4. Two people register the same new email at the same moment.
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    const both = await Promise.all([
      send({ email: EMAIL, password: PASSWORD, confirmPassword: PASSWORD }),
      send({ email: EMAIL, password: PASSWORD, confirmPassword: PASSWORD }),
    ]);
    const statuses = both.map((r) => r.status).sort();
    const total = (await pool.query('SELECT COUNT(*)::int AS n FROM users WHERE email = $1', [EMAIL])).rows[0].n;
    check('7. Two registrations at the same moment: one succeeds, one is refused', statuses.join() === '303,400' && total === 1);

    // 5. The page never contains the password.
    const bad = await send({ email: EMAIL, password: PASSWORD, confirmPassword: 'different-password-1' });
    const html = await bad.text();
    check('8. An error page does not contain the password', bad.status === 400 && !html.includes(PASSWORD));

    // 6. The old demo user cannot be logged into with any password.
    const demo = (await pool.query("SELECT password_hash FROM users WHERE email = 'demo@evalcore.local'")).rows[0];
    check(
      '9. The demo user (if it exists) cannot be logged into',
      !demo || !(await verifyPassword('login-disabled', demo.password_hash))
    );
  } finally {
    server.close();
    server.closeAllConnections();
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  }

  console.log(failures === 0 ? 'All registration checks passed.' : `${failures} check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('Registration test failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());