// A full check of registration, login and logout with the real web
// server, the real hashing, the real session store and the real database.
const { pool } = require('./pool');
const { createApp } = require('../app');
const { createSessionStore } = require('./sessionStore');
const { createClient } = require('../../tests/helpers/httpClient');

const EMAIL = 'sessions-test@example.com';
const PASSWORD = 'blue-river-window-42';
const SECRET = 'a-secret-only-for-this-check-that-is-long-enough-123456';
const config = { production: false, trustProxy: 0, publicHost: null };
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

// Starts the program, as server.js does, with its own session store.
async function start(secret = SECRET) {
  const store = createSessionStore(pool, { pruneSessionInterval: false });
  const app = createApp({ config, secrets: { sessionSecret: secret }, sessionStore: store });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  return {
    base,
    client: () => createClient(base),
    stop: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  };
}

// The sessions of the test user that are still valid (rows past their end time do not count).
const sessionRows = async () =>
  (
    await pool.query(
      "SELECT sid, sess, expire FROM session WHERE expire > now() AND sess::text LIKE '%' || $1 || '%'",
      [EMAIL]
    )
  ).rows;

async function main() {
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  let program = await start();

  try {
    // 1. Register and log in.
    const client = program.client();
    let token = await client.csrfFrom('/register');
    const registered = await client.post('/register', {
      _csrf: token, email: EMAIL, password: PASSWORD, confirmPassword: PASSWORD,
    });
    check('1. Registration answers 303 to the login page', registered.status === 303 && registered.headers.get('location') === '/login?registered=1');

    token = await client.csrfFrom('/login');
    const wrong = await client.post('/login', { _csrf: token, email: EMAIL, password: 'wrong-password-123' });
    check('2. A wrong password is refused (401)', wrong.status === 401);

    token = await client.csrfFrom('/login');
    const login = await client.post('/login', { _csrf: token, email: EMAIL, password: PASSWORD });
    check('3. The right password logs in (303 to the home page)', login.status === 303 && login.headers.get('location') === '/');
    const cookieHeader = login.headers.getSetCookie()[0];
    check('4. The cookie is HttpOnly and SameSite=Lax', /HttpOnly/.test(cookieHeader) && /SameSite=Lax/.test(cookieHeader));

    // 2. What is in the database?
    const rows = await sessionRows();
    check('5. The session is saved in the database table "session"', rows.length === 1);
    check('6. The session holds the user but not the password or the hash',
      rows.length === 1 && rows[0].sess.email === EMAIL && !JSON.stringify(rows[0].sess).includes(PASSWORD) && !JSON.stringify(rows[0].sess).includes('scrypt$'));
    const minutes = rows.length ? (new Date(rows[0].expire) - Date.now()) / 60000 : 0;
    check('7. The session expires in about 60 minutes', minutes > 58 && minutes <= 61);
    check('8. The home page shows who is logged in', (await (await client.get('/')).text()).includes(`Logged in as <strong>${EMAIL}</strong>`));

    // 3. The program restarts. The login must survive.
    await program.stop();
    program = await start();
    const afterRestart = program.client();
    afterRestart.setCookie('evalcore.sid', client.cookies()['evalcore.sid']);
    check('9. After a restart of the program, the person is still logged in', (await (await afterRestart.get('/')).text()).includes('Logged in as'));

    // 4. Another secret (someone who does not know the real one) cannot use the cookie.
    await program.stop();
    program = await start('another-secret-another-secret-another-secret-12345');
    const otherSecret = program.client();
    otherSecret.setCookie('evalcore.sid', client.cookies()['evalcore.sid']);
    check('10. With a different secret, the same cookie is not accepted', !(await (await otherSecret.get('/')).text()).includes('Logged in as'));
    await program.stop();
    program = await start();

    // 5. A session that is past its end time in the database is not accepted.
    const again = program.client();
    again.setCookie('evalcore.sid', client.cookies()['evalcore.sid']);
    await pool.query("UPDATE session SET expire = now() - interval '1 minute' WHERE sess::text LIKE '%' || $1 || '%'", [EMAIL]);
    check('11. A session past its end time in the database is refused', !(await (await again.get('/')).text()).includes('Logged in as'));

    // 6. Log in again, then log out.
    const second = program.client();
    token = await second.csrfFrom('/login');
    await second.post('/login', { _csrf: token, email: EMAIL, password: PASSWORD });
    const copied = second.cookies()['evalcore.sid'];
    token = await second.csrfFrom('/');
    const out = await second.post('/logout', { _csrf: token });
    check('12. Logout answers 303 to the login page', out.status === 303 && out.headers.get('location') === '/login?loggedout=1');
    const left = (await sessionRows()).filter((r) => r.sess.userId !== undefined);
    check('13. After logout, the session is deleted from the database', left.length === 0);
    const replay = program.client();
    replay.setCookie('evalcore.sid', copied);
    check('14. A copied cookie does not work after logout', !(await (await replay.get('/')).text()).includes('Logged in as'));
  } finally {
    await program.stop();
    await pool.query("DELETE FROM session WHERE sess::text LIKE '%' || $1 || '%'", [EMAIL]);
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  }

  console.log(failures === 0 ? 'All session checks passed.' : `${failures} check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('Session test failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());