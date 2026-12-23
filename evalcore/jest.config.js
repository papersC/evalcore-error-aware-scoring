// The normal tests ("npm test") never start Chrome, so they are fast and run on any computer.
// The tests with a real browser end in ".browser.test.js" and run with "npm run test:browser".
module.exports = {
  testPathIgnorePatterns: ['/node_modules/', '\\.browser\\.test\\.js$'],
};
