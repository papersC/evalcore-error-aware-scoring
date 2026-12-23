require('dotenv').config({ quiet: true });
const { runStartupChecks, checkDatabase, formatProblems } = require('./startup');
const { listSecretValues } = require('./secrets');
const { createRedactor, createSafeLogger } = require('./services/redact');

async function main() {
  // Check the settings and the secrets first. Nothing else is loaded before
  // this, so a missing value gives a short message and not a long error.
  const startup = runStartupChecks();
  if (!startup.ok) {
    console.error(formatProblems(startup.problems));
    process.exitCode = 1;
    return;
  }
  const { config, secrets } = startup;

  // A logger that removes the secret values from every message.
  const logger = createSafeLogger(createRedactor(listSecretValues(secrets)));

  // The rest of the program is loaded now, because it needs the settings that were just checked.
  const { pool } = require('./db/pool');
  const problem = await checkDatabase(pool);
  if (problem) {
    console.error(`EvalCore cannot start. ${problem}`);
    await pool.end();
    process.exitCode = 1;
    return;
  }

  const { createApp } = require('./app');
  const { createAuthRouter } = require('./routes/auth');
  const { createScanRouter } = require('./routes/scan');
  const { createOrchestrator } = require('./services/orchestrator');
  const { createSessionStore } = require('./db/sessionStore');

  const app = createApp({
    config,
    secrets,
    logger,
    authRouter: createAuthRouter({ config, logger }),
    scanRouter: createScanRouter({ orchestrator: createOrchestrator({ logger, discoverPagesFn: require('./services/pageDiscovery').discoverPages }), logger }),
    sessionStore: createSessionStore(pool),
  });
  // Scans are deleted 30 days after they finished (see services/retention.js).
  require('./services/retention').startCleanup({ repository: require('./db/scanRepository'), logger });
  const PORT = process.env.PORT || 3000;

  app.listen(PORT, () => {
    console.log('Secrets and settings:');
    startup.report.forEach((line) => console.log(`  ${line}`));
    console.log('  Database: connected');
    console.log(`EvalCore is running at http://localhost:${PORT}`);
    if (config.production) {
      console.log(`Production mode: http requests are sent to https://${config.publicHost}`);
    }
  });
}

main().catch((err) => {
  console.error('EvalCore cannot start:', err.message);
  process.exitCode = 1;
});
