// Runs all the checks that use the real database, one after the other,
// and prints one line for each. It needs PostgreSQL to run and the .env file to be correct.
// (The tests without a database are run with "npm test".)
const { spawnSync } = require('child_process');
const path = require('path');

const CHECKS = [
  ['testDb.js', 'Database: tables, scans, constraints'],
  ['testUsers.js', 'Users: saving, searching, email rules (1.5.1)'],
  ['testRegistration.js', 'Registration: hashing, duplicates, race (1.5.2)'],
  ['testSessions.js', 'Login, sessions, logout, restart (1.5.3)'],
  ['testScans.js', 'Scans: saving and reading'],
  ['testOrchestrator.js', 'Scan orchestrator with the database'],
  ['testScanAccess.js', 'Scan pages need a login, scans belong to the user (1.5.4)'],
  ['testStartup.js', 'Startup checks of the secrets and settings (1.5.5)'],
  ['testAuthSecurity.js', 'Attacks on the login and registration (1.5.6)'],
  ['testAccessibility.js', 'Accessibility module with real Chrome (2.1.4 to 2.2.7)'],
  ['testPerformance.js', 'Performance module with real Chrome and Lighthouse (3.1.8)', 720000],
  ['testSecurity.js', 'Security module: HTTPS and certificate with local servers (3.2)'],
  ['testUsability.js', 'Usability module: AI scoring with a fake AI (4.2)'],
];

let failed = 0;
for (const [file, description, timeoutMs] of CHECKS) {
  const result = spawnSync(process.execPath, [path.join(__dirname, file)], { encoding: 'utf8', timeout: timeoutMs || 240000 });
  const passed = result.status === 0;
  if (!passed) failed += 1;
  console.log(`${passed ? 'PASS' : 'FAIL'}  ${file.padEnd(22)} ${description}`);
  if (!passed) {
    // Show only the lines that explain the problem.
    const lines = (result.stdout + result.stderr).split(/\r?\n/).filter((l) => /FAIL|PROBLEM|failed|error/i.test(l));
    lines.slice(0, 8).forEach((line) => console.log(`        ${line}`));
  }
}

console.log(failed === 0 ? `\nAll ${CHECKS.length} database checks passed.` : `\n${failed} of ${CHECKS.length} database checks failed.`);
process.exitCode = failed === 0 ? 0 : 1;
