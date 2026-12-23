// The tests with a real Chrome browser ("npm run test:browser").
// They run one after the other, and each one may take some time.
//
// Puppeteer is an ES module. Jest can load it only on Node.js 24.9 or newer.
const [major, minor] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 9)) {
  throw new Error(`The browser tests need Node.js 24.9 or newer. This computer has ${process.versions.node}.`);
}

module.exports = {
  testMatch: ['**/*.browser.test.js'],
  testTimeout: 120 * 1000,
  maxWorkers: 1,
};
