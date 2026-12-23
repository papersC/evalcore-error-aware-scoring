// asks the running ZAP for its version and for the calls that the next steps want to use.
// Start ZAP first, then:
//
//   npm run check:zap
require('dotenv').config({ quiet: true }); // ZAP_API_KEY and ZAP_URL are read from the .env file
const { checkCapabilities, settingsFrom } = require('../services/zapClient');

const START_HELP = [
  'Start ZAP in a second PowerShell window, with the same key as ZAP_API_KEY in the .env file:',
  '  & "C:\\Program Files\\ZAP\\Zed Attack Proxy\\zap.bat" -daemon -port 8090 -config api.key=YOUR_KEY',
  'Wait until ZAP says it is ready (about 30 seconds), then run this check again.',
].join('\n');

// The answer of checkCapabilities as text.
function formatCapabilities(result) {
  if (!result.available) return `ZAP is not available: ${result.message}`;
  const lines = [`ZAP answers. Version: ${result.version}`, ''];
  for (const call of result.calls) lines.push(`  ${call.present ? 'present' : 'MISSING'}  ${call.path}  (${call.use})`);
  const missing = result.calls.filter((call) => !call.present);
  lines.push('');
  lines.push(missing.length === 0 ? 'All the calls that we want are present.' : `${missing.length} call(s) are missing. Some of them are the older or newer name of another call, so this is not always a problem.`);
  return lines.join('\n');
}

async function main() {
  const settings = settingsFrom();
  if (settings.error === 'no-key') {
    console.log('No ZAP key is set. Add a line ZAP_API_KEY=... to the .env file (at least 16 characters).');
    console.log('You can make one with:  [guid]::NewGuid().ToString("N")');
    process.exitCode = 1;
    return;
  }
  const result = await checkCapabilities();
  console.log(formatCapabilities(result));
  if (!result.available) {
    if (result.reason === 'not-running') console.log(`\n${START_HELP}`);
    process.exitCode = 1;
  }
}

if (require.main === module) main();

module.exports = { formatCapabilities, START_HELP };