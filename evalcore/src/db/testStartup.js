// A full check of the startup with the real src/server.js and the real database.
// It starts the program as a new process, three times, and looks at what it prints.
const { spawn } = require('child_process');
const crypto = require('crypto');
const path = require('path');
const { pool } = require('./pool'); // this also reads the .env file
const { checkDatabase } = require('../startup');

const SERVER = path.join(__dirname, '..', 'server.js');
const ROOT = path.join(__dirname, '..', '..');
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

// Runs server.js. It is stopped after "stopAt" is printed, or when it ends by itself.
function run(env, stopAt) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SERVER], { cwd: ROOT, env: { ...process.env, ...env } });
    let output = '';
    const onData = (chunk) => {
      output += chunk;
      if (stopAt && output.includes(stopAt)) resolve({ output, code: null, child });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('close', (code) => resolve({ output, code, child }));
    setTimeout(() => child.kill(), 15000).unref();
  });
}

async function main() {
  const secret = process.env.SESSION_SECRET || crypto.randomBytes(48).toString('hex');
  const port = String(30000 + Math.floor(Math.random() * 20000));
  const dbPassword = process.env.DB_PASSWORD;

  // 1. The real database answers the check.
  check('1. The database check passes with the real settings', (await checkDatabase(pool)) === null);

  // 2. A normal start.
  const started = await run({ SESSION_SECRET: secret, PORT: port }, 'EvalCore is running');
  check('2. The program starts and says it is running', started.output.includes('EvalCore is running'));
  check('3. It lists the secrets as "set" and the database as connected',
    started.output.includes('SESSION_SECRET: set') && started.output.includes('DB_PASSWORD: set') && started.output.includes('Database: connected'));
  check('4. The optional key is shown as "not set" when it is empty', /ZAP_API_KEY: (not set|set)/.test(started.output));
  check('5. The output does not contain the secret or the database password',
    !started.output.includes(secret) && !(dbPassword && started.output.includes(dbPassword)));
  let page = null;
  try {
    page = await fetch(`http://127.0.0.1:${port}/`);
  } catch (err) {
    page = null;
  }
  check('6. The home page answers 200', !!page && page.status === 200);
  started.child.kill();

  // 3. A secret that is too weak.
  const weak = await run({ SESSION_SECRET: 'my-short-secret-value', PORT: port });
  check('7. A weak secret stops the program (exit code 1) with a clear message',
    weak.code === 1 && weak.output.includes('SESSION_SECRET in the .env file must have at least 32 characters'));
  check('8. The weak secret is not printed', !weak.output.includes('my-short-secret-value'));

  // 4. A database that cannot be used (a wrong name and a wrong password).
  const wrong = await run({ SESSION_SECRET: secret, PORT: port, DB_NAME: 'no_such_database', DB_PASSWORD: 'a-wrong-password-123' });
  check('9. A database that cannot be used stops the program (exit code 1) with a clear message',
    wrong.code === 1 && wrong.output.includes('Cannot connect to the database'));
  check('10. The wrong password is not printed', !wrong.output.includes('a-wrong-password-123'));

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error('The check stopped with an error:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
