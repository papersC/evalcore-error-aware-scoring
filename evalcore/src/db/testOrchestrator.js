const { pool } = require('./pool');
const repo = require('./scanRepository');
const { createOrchestrator } = require('../services/orchestrator');
const { getPlaceholderModules } = require('../modules');
const EMAIL = 'orchestrator-test@example.com';
const quiet = { error: () => {} }; // Hide the expected error messages.

function check(label, condition) {
  console.log(`${condition ? 'OK     ' : 'PROBLEM'} ${label}`);
  if (!condition) process.exitCode = 1;
}

const urls = {
  startUrl: new URL('https://example.com/'),
  finalUrl: new URL('https://www.example.com/'),
};

// A small module made for this test.
const makeModule = (name, dimension, criteria, run) => ({ name, dimension, criteria, run });

async function runWith(userId, modules, options = {}) {
  const orchestrator = createOrchestrator({
    repository: repo,
    getModulesFn: () => modules,
    logger: quiet,
    ...options,
  });
  const scan = await repo.createScan({ userId, url: urls.startUrl.href });
  const outcome = await orchestrator.runScan({ scanId: scan.id, ...urls });
  const saved = await repo.getScanForUser(scan.id, userId);
  const results = await repo.getResults(scan.id);
  return { outcome, saved, results };
}

async function main() {
  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  const userId = (await pool.query(
    'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAIL, 'x'])).rows[0].id;

  // 1. The real placeholder modules.
  {
    const orchestrator = createOrchestrator({ repository: repo, getModulesFn: getPlaceholderModules, logger: quiet });
    const scan = await orchestrator.startScan({ userId, ...urls });
    check('startScan returns the new scan at once, status queued', scan.status === 'queued');
    await new Promise((resolve) => setTimeout(resolve, 500)); // Let the background scan finish.
    const saved = await repo.getScanForUser(scan.id, userId);
    check('the placeholder scan finishes as done', saved.status === 'done');
    check('the final address is saved', saved.final_url === 'https://www.example.com/');
    check('no error message when everything worked', saved.error_message === null);
  }

  // 2. One module works, one fails: the scan is done, with a note.
  {
    const good = makeModule('Accessibility', 'Accessibility', ['A1', 'A2'], async () => [
      { criterionCode: 'A1', measuredValue: 92.5, details: { images: 40, missing: 3 } },
    ]);
    const bad = makeModule('Security', 'Security', ['A16'], async () => { throw new Error('secret internal detail'); });
    const { outcome, saved, results } = await runWith(userId, [good, bad]);
    check('one failed module: scan is done', saved.status === 'done' && outcome.status === 'done');
    check('the result of the good module is saved', results.length === 1 && results[0].code === 'A1');
    check('the note names the failed part', saved.error_message === 'These parts could not be completed: Security.');
    check('the internal detail is NOT stored', !saved.error_message.includes('secret'));
  }

  // 3. A module that returns wrong data is treated as failed, nothing from it is saved.
  {
    const wrong = makeModule('Usability', 'Usability', ['A6'], async () => [{ criterionCode: 'A1' }]);
    const good = makeModule('Performance', 'Performance', ['A11'], async () => [{ criterionCode: 'A11', measuredValue: 2.1 }]);
    const { saved, results } = await runWith(userId, [wrong, good]);
    check('wrong data: scan is done with a note', saved.status === 'done' && saved.error_message.includes('Usability'));
    check('only the correct result is saved', results.length === 1 && results[0].code === 'A11');
  }

  // 4. A module that is too slow.
  {
    const slow = makeModule('Performance', 'Performance', ['A11'], () => new Promise(() => {}));
    const good = makeModule('Accessibility', 'Accessibility', ['A1'], async () => [{ criterionCode: 'A1', measuredValue: 100 }]);
    const { saved } = await runWith(userId, [slow, good], { moduleTimeoutMs: 100 });
    check('a slow module is stopped, the scan is still done', saved.status === 'done' && saved.error_message.includes('Performance'));
  }

  // 5. All modules fail.
  {
    const bad1 = makeModule('Accessibility', 'Accessibility', ['A1'], async () => { throw new Error('x'); });
    const bad2 = makeModule('Security', 'Security', ['A16'], async () => { throw new Error('y'); });
    const { outcome, saved } = await runWith(userId, [bad1, bad2]);
    check('all modules failed: scan is failed', saved.status === 'failed' && outcome.status === 'failed');
    check('a safe message is saved', saved.error_message === 'All parts of the scan failed. Please try again.');
  }

  // 6. A scan cannot be run twice.
  {
    const scan = await repo.createScan({ userId, url: urls.startUrl.href });
    const orchestrator = createOrchestrator({ repository: repo, getModulesFn: () => [], logger: quiet });
    const first = await orchestrator.runScan({ scanId: scan.id, ...urls });
    const second = await orchestrator.runScan({ scanId: scan.id, ...urls });
    check('the first run works, the second is skipped', first.status === 'done' && second.status === 'skipped');
  }

  await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
  console.log('Test data removed.');
}

main()
  .catch((err) => { console.error('Test failed:', err.message); process.exitCode = 1; })
  .finally(() => pool.end());