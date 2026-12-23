const { pool } = require('./pool');
const { createUser, findByEmail } = require('./userRepository');

const EMAIL = 'users-test@example.com';
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

async function main() {
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);

  // 1. A new user is saved.
  const created = await createUser({ email: EMAIL, passwordHash: 'not-a-real-hash' });
  check('1. A new user is saved and gets an id', created !== null && Number.isInteger(created.id));

  // 2. The same email again is refused, and no error is thrown.
  const again = await createUser({ email: EMAIL, passwordHash: 'another-hash' });
  check('2. The same email a second time returns null', again === null);

  // 3. The user can be found, and the first hash was kept.
  const found = await findByEmail(EMAIL);
  check('3. The user is found by email', found !== null && found.id === created.id);
  check('4. The first password hash was kept', found.password_hash === 'not-a-real-hash');

  // 4. An email that does not exist.
  check('5. An unknown email returns null', (await findByEmail('nobody@example.com')) === null);

  // 5. The database refuses an email with capital letters, even if the program forgot to clean it.
  let refused = false;
  try {
    await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [
      'Capital@Example.com',
      'x',
    ]);
    await pool.query('DELETE FROM users WHERE email = $1', ['Capital@Example.com']);
  } catch (err) {
    refused = err.code === '23514'; // check_violation
  }
  check('6. The database refuses an email with capital letters', refused);

  // 6. The database refuses an email with a space, and one that is too long.
  let spaceRefused = false;
  try {
    await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', ['a b@example.com', 'x']);
  } catch (err) {
    spaceRefused = err.code === '23514';
  }
  check('7. The database refuses an email with a space', spaceRefused);

  let longRefused = false;
  try {
    await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2)', [
      `${'a'.repeat(250)}@example.com`,
      'x',
    ]);
  } catch (err) {
    longRefused = err.code === '23514';
  }
  check('8. The database refuses an email longer than 254 characters', longRefused);

  // 7. A search with SQL text is just text.
  check(
    "9. An email like \"' OR '1'='1\" finds nothing",
    (await findByEmail("' OR '1'='1")) === null
  );

  // Clean up.
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  console.log(failures === 0 ? 'All user checks passed.' : `${failures} check(s) failed.`);
  if (failures > 0) process.exitCode = 1;
}

main()
  .catch((err) => {
    console.error('User test failed:', err.message);
    process.exitCode = 1;
  })
  .finally(() => pool.end());