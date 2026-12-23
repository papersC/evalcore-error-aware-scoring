// The checks before the program starts. Every problem is collected, so the
// person sees all of them at once, in plain words, and never sees a secret value.
const { loadConfig } = require('./config');
const { checkSecrets, loadSecrets } = require('./secrets');

// The database settings (DB_PASSWORD is checked together with the other secrets).
const DB_SETTINGS = ['DB_HOST', 'DB_PORT', 'DB_NAME', 'DB_USER'];

function checkDatabaseSettings(env) {
  const problems = [];
  for (const name of DB_SETTINGS) {
    if (!(env[name] || '').trim()) problems.push(`${name} is missing in the .env file.`);
  }
  const port = (env.DB_PORT || '').trim();
  if (port && (!/^\d{1,5}$/.test(port) || Number(port) < 1 || Number(port) > 65535)) {
    problems.push('DB_PORT in the .env file must be a number from 1 to 65535.');
  }
  return problems;
}

// Checks the settings and the secrets. It does not connect to anything.
function runStartupChecks(env = process.env) {
  const problems = [];
  const production = env.NODE_ENV === 'production';

  let config = null;
  try {
    config = loadConfig(env);
  } catch (err) {
    problems.push(err.message);
  }

  const checked = checkSecrets(env, { production });
  problems.push(...checked.problems.map((problem) => problem.message));
  problems.push(...checkDatabaseSettings(env));

  const report = checked.items.map(
    (item) => `${item.env}: ${item.state}${item.note ? ` (${item.note})` : ''}`
  );

  if (problems.length > 0) return { ok: false, problems, report, config: null, secrets: null };
  return { ok: true, problems, report, config, secrets: loadSecrets(env, { production }) };
}

// The text of a connection error. It can be empty (for example "connection refused"),
// so the error code is used then. A password is never part of it.
function describeError(err) {
  const first = err && err.errors && err.errors[0];
  return (err && (err.message || err.code)) || (first && (first.message || first.code)) || 'unknown error';
}

// Tries one simple query. Returns null if the database answers, or a message if it does not.
async function checkDatabase(pool) {
  try {
    await pool.query('SELECT 1');
    return null;
  } catch (err) {
    return (
      `Cannot connect to the database (${describeError(err)}). Check DB_HOST, DB_PORT, DB_NAME, ` +
      'DB_USER and DB_PASSWORD in the .env file, and check that PostgreSQL is running.'
    );
  }
}

// The text that is shown when the program cannot start.
function formatProblems(problems) {
  return ['EvalCore cannot start. Please fix this in the .env file:', ...problems.map((p) => `  - ${p}`)].join('\n');
}

// "node src/startup.js" checks the .env file and prints the result, without starting the site.
if (require.main === module) {
  require('dotenv').config({ quiet: true });
  const result = runStartupChecks();
  console.log('Secrets and settings:');
  result.report.forEach((line) => console.log(`  ${line}`));
  if (result.ok) {
    console.log('All checks passed.');
  } else {
    console.log(formatProblems(result.problems));
    process.exitCode = 1;
  }
}

module.exports = { runStartupChecks, checkDatabase, formatProblems, checkDatabaseSettings, describeError };
