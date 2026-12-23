// Lighthouse can raise an error from an event handler that nobody waits for
// (for example "Protocol error (Network.enable): Session with given id not found" or "PROTOCOL_TIMEOUT" when a frame
// or an advertisement on the page closes or does not answer while Lighthouse attaches to it).
// Node ends the whole program on such an error.
// The tests run a small program in a separate process, because a crash cannot be tested inside Jest.
// No Chrome and no real Lighthouse are needed.
const path = require('path');
const { spawnSync } = require('child_process');
const { isIgnorableRejection } = require('../src/browser/lighthouseRunner');

const RUNNER = path.join(__dirname, '..', 'src', 'browser', 'lighthouseRunner.js');

// Runs "body" (the code of a fake Lighthouse) in a new Node process and returns what happened.
function runChild(body, afterRun = '') {
  const script = `
    const { runLighthouse } = require(${JSON.stringify(RUNNER)});
    const fake = async () => { ${body} };
    runLighthouse({}, 'https://example.com/', { lighthouse: fake, audits: [] })
      .then((summary) => { console.log('RESULT ok ' + summary.source); ${afterRun} })
      .catch((err) => { console.log('RESULT error ' + err.message); });
  `;
  const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000 });
  return { code: out.status, stdout: out.stdout, stderr: out.stderr };
}

const LHR = "return { lhr: { audits: {}, lighthouseVersion: '13.5.0' } };";
const LOST = "Promise.reject(new Error('Protocol error (Network.enable): Protocol error (Network.enable): Session with given id not found.'));";

describe('isIgnorableRejection', () => {
  test('recognises the protocol error of a session that is already closed', () => {
    expect(isIgnorableRejection(new Error('Protocol error (Network.enable): Session with given id not found.'))).toBe(true);
  });

  test('does not hide any other error', () => {
    expect(isIgnorableRejection(new Error('Session with given id not found'))).toBe(false);
    expect(isIgnorableRejection(new Error('Protocol error (Network.enable): something else'))).toBe(false);
    expect(isIgnorableRejection(new Error('Protocol error (Page.navigate): Session closed. Most likely the page has been closed.'))).toBe(false);
    expect(isIgnorableRejection(new Error('PROTOCOL_TIMEOUT'))).toBe(false);
    expect(isIgnorableRejection(new TypeError('x is not a function'))).toBe(false);
    expect(isIgnorableRejection(null)).toBe(false);
    expect(isIgnorableRejection('Session with given id not found')).toBe(false);
  });
});

// The error that was seen on aljazeera.net the second time: the stack names the code that attaches to extra frames.
const attachError = () => {
  const err = new Error('PROTOCOL_TIMEOUT');
  err.code = 'PROTOCOL_TIMEOUT';
  err.stack = 'LighthouseError: PROTOCOL_TIMEOUT\n    at file:///x/node_modules/lighthouse/core/gather/session.js:121:47\n    at TargetManager._onSessionAttached (file:///x/node_modules/lighthouse/core/gather/driver/target-manager.js:162:24)';
  return err;
};

describe('errors from the attaching to extra frames', () => {
  test('are ignored when the stack shows that they come from _onSessionAttached', () => {
    expect(isIgnorableRejection(attachError())).toBe(true);
  });

  test('the same message from another place is not ignored', () => {
    const err = new Error('PROTOCOL_TIMEOUT');
    err.stack = 'LighthouseError: PROTOCOL_TIMEOUT\n    at ProtocolSession.sendCommand (file:///x/session.js:118:28)';
    expect(isIgnorableRejection(err)).toBe(false);
  });

  test('a program with such an error keeps running and the test still gives its result', () => {
    const out = runChild(`const e = new Error('PROTOCOL_TIMEOUT'); e.stack = ${JSON.stringify(attachError().stack)}; Promise.reject(e); await new Promise((resolve) => setTimeout(resolve, 50)); ${LHR}`);
    expect(out.stdout).toContain('RESULT ok lighthouse');
    expect(out.code).toBe(0);
  });
});

describe('an error from a closed frame during the Lighthouse test', () => {
  test('without the guard such an error ends the program (this is why the guard exists)', () => {
    const script = `${LOST} setTimeout(() => console.log('still running'), 100);`;
    const out = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 20000 });
    expect(out.status).not.toBe(0);
    expect(out.stdout).not.toContain('still running');
  });

  test('with the guard the program keeps running and the test still gives its result', () => {
    const out = runChild(`${LOST} await new Promise((resolve) => setTimeout(resolve, 50)); ${LHR}`);
    expect(out.stdout).toContain('RESULT ok lighthouse');
    expect(out.code).toBe(0);
  });

  test('the error that comes after the test has finished is also ignored', () => {
    const out = runChild(LHR, "setTimeout(() => { Promise.reject(new Error('Protocol error (Network.enable): Session with given id not found.')); }, 200); setTimeout(() => console.log('STILL RUNNING'), 600);");
    expect(out.stdout).toContain('STILL RUNNING');
    expect(out.code).toBe(0);
  });

  test('any other error that nobody handles still ends the program, so real mistakes are not hidden', () => {
    const out = runChild(`Promise.reject(new Error('a real mistake')); await new Promise((resolve) => setTimeout(resolve, 100)); ${LHR}`);
    expect(out.code).not.toBe(0);
    expect(out.stderr).toContain('a real mistake');
  });
});