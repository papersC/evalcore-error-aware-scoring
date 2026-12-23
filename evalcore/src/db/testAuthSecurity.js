// Attacks against the real program, the real database and the real hashing.
// It sends the kind of text that an attacker types in the forms, and checks that
// nothing bad happens and that the database stays as it was.
const { pool } = require('./pool');
const { createApp } = require('../app');
const { createSessionStore } = require('./sessionStore');
const { createClient } = require('../../tests/helpers/httpClient');

const EMAIL = 'auth-security@example.com';
const PASSWORD = 'blue-river-window-42';
const TRICKY_PASSWORD = `pa'ss"word; DROP TABLE users; -- 123`;
const SECRET = 'a-secret-only-for-this-check-that-is-long-enough-123456';
const config = { production: false, trustProxy: 0, publicHost: null };
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

async function countUsers() {
  return (await pool.query('SELECT count(*)::int AS n FROM users')).rows[0].n;
}

async function main() {
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  const store = createSessionStore(pool, { pruneSessionInterval: false });
  const app = createApp({ config, secrets: { sessionSecret: SECRET }, sessionStore: store });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  const registerWith = async (email, password) => {
    const client = createClient(base);
    const token = await client.csrfFrom('/register');
    return client.post('/register', { _csrf: token, email, password, confirmPassword: password });
  };
  const loginWith = async (client, email, password) => {
    const token = await client.csrfFrom('/login');
    return client.post('/login', { _csrf: token, email, password });
  };
  const loggedIn = async (client) => (await (await client.get('/')).text()).includes('Logged in as');

  try {
    const usersBefore = await countUsers();

    // 1. SQL injection in the registration form.
    const injected = await registerWith("x'; DROP TABLE users; --@example.com", PASSWORD);
    check('1. An email with SQL text is refused at registration (400)', injected.status === 400);
    check('2. The users table still exists and has no new user', (await countUsers()) === usersBefore);

    // 2. A password with quotes and SQL words is only text.
    const tricky = await registerWith(EMAIL, TRICKY_PASSWORD);
    check('3. A password with quotes and SQL words can be used to register', tricky.status === 303);
    const row = (await pool.query('SELECT password_hash FROM users WHERE email = $1', [EMAIL])).rows[0];
    check('4. Only a hash is saved, not the password', !!row && row.password_hash.startsWith('scrypt$') && !row.password_hash.includes('DROP TABLE'));
    const again = createClient(base);
    await loginWith(again, EMAIL, TRICKY_PASSWORD);
    check('5. The same password logs in', await loggedIn(again));

    // 3. SQL injection in the login form.
    for (const attack of ["' OR '1'='1", `${EMAIL}' --`, `${EMAIL}'; DROP TABLE users; --`]) {
      const client = createClient(base);
      const response = await loginWith(client, attack, "' OR '1'='1");
      check(`6. The login with "${attack}" is refused (401) and nobody is logged in`, response.status === 401 && !(await loggedIn(client)));
    }
    const wrongPassword = createClient(base);
    await loginWith(wrongPassword, EMAIL, "' OR '1'='1");
    check('7. A real email with the password "\' OR \'1\'=\'1" is refused', !(await loggedIn(wrongPassword)));
    check('8. After all the attacks, the number of users is still +1 (only the test user)', (await countUsers()) === usersBefore + 1);

    // 4. The login page does not tell who has an account.
    const unknown = createClient(base);
    const unknownAnswer = await loginWith(unknown, 'nobody-here@example.com', PASSWORD);
    const unknownHtml = await unknownAnswer.text();
    const wrong = createClient(base);
    const wrongAnswer = await loginWith(wrong, EMAIL, 'wrong-password-123');
    const wrongHtml = await wrongAnswer.text();
    check('9. An unknown email and a wrong password get the same status and the same message',
      unknownAnswer.status === 401 && wrongAnswer.status === 401 &&
      unknownHtml.includes('Incorrect email or password.') && wrongHtml.includes('Incorrect email or password.'));

    // 5. The session table never holds the password.
    const sessions = (await pool.query('SELECT sess FROM session')).rows.map((r) => JSON.stringify(r.sess)).join('');
    check('10. The session table does not contain the passwords or a hash',
      !sessions.includes(TRICKY_PASSWORD) && !sessions.includes(PASSWORD) && !sessions.includes('scrypt$'));

    // 6. Too many wrong passwords block the login, even for the right password.
    const guesser = createClient(base);
    let blocked = null;
    for (let i = 1; i <= 12 && !blocked; i += 1) {
      const answer = await loginWith(guesser, EMAIL, `wrong-guess-${i}-abcdef`);
      if (answer.status === 429) blocked = i;
    }
    // The wrong passwords of the checks above count too, so the block comes within 11 tries.
    check('11. The login is blocked after at most 10 wrong passwords (429)', blocked !== null && blocked <= 11);
    const afterBlock = await loginWith(guesser, EMAIL, TRICKY_PASSWORD);
    check('12. While blocked, even the right password is refused (429)', afterBlock.status === 429 && !(await loggedIn(guesser)));
  } finally {
    server.close();
    server.closeAllConnections();
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error('The check stopped with an error:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());