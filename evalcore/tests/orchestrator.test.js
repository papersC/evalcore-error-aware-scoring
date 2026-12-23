const { createOrchestrator } = require('../src/services/orchestrator');
const { getPlaceholderModules: getModules } = require('../src/modules');

// A fake repository that keeps everything in memory and remembers what was called.
// It does not need the database, so these tests run on any computer.
function fakeRepository({ canStart = true, saveError = null } = {}) {
  const repo = {
    calls: [],
    created: null,
    saved: null,
    done: null,
    failedMessage: null,
    async createScan(data) {
      repo.calls.push('createScan');
      repo.created = data;
      return { id: 'scan-1', status: 'queued' };
    },
    async markRunning() {
      repo.calls.push('markRunning');
      return canStart;
    },
    async saveResults(scanId, results) {
      repo.calls.push('saveResults');
      if (saveError) throw saveError;
      repo.saved = results;
    },
    async markDone(scanId, data) {
      repo.calls.push('markDone');
      repo.done = data;
      return true;
    },
    async markFailed(scanId, message) {
      repo.calls.push('markFailed');
      repo.failedMessage = message;
      return true;
    },
  };
  return repo;
}

const logger = { error: jest.fn() };
beforeEach(() => logger.error.mockClear());

const urls = {
  startUrl: new URL('https://example.com/'),
  finalUrl: new URL('https://www.example.com/'),
};

const makeModule = (name, dimension, criteria, run) => ({ name, dimension, criteria, run });

const accessibility = (run) => makeModule('Accessibility', 'Accessibility', ['A1', 'A2'], run);
const usability = (run) => makeModule('Usability', 'Usability', ['A6'], run);
const security = (run) => makeModule('Security', 'Security', ['A16'], run);

function orchestratorWith(repository, modules, options = {}) {
  return createOrchestrator({ repository, getModulesFn: () => modules, logger, ...options });
}

describe('runScan: a normal scan', () => {
  test('the four placeholder modules finish the scan as done, with nothing to save', async () => {
    const repo = fakeRepository();
    const orchestrator = createOrchestrator({ repository: repo, getModulesFn: getModules, logger });
    const outcome = await orchestrator.runScan({ scanId: 'scan-1', ...urls });

    expect(outcome.status).toBe('done');
    expect(repo.calls).toEqual(['markRunning', 'markDone']);
    expect(repo.done).toEqual({ finalUrl: 'https://www.example.com/', overallScore: null, errorMessage: null, pages: null });
  });

  test('results of all modules are saved together, in the order of the modules', async () => {
    const repo = fakeRepository();
    const modules = [
      accessibility(async () => [{ criterionCode: 'A1', measuredValue: 90 }]),
      usability(async () => [{ criterionCode: 'A6', measuredValue: 70 }]),
    ];
    const outcome = await orchestratorWith(repo, modules).runScan({ scanId: 'scan-1', ...urls });

    expect(outcome).toMatchObject({ status: 'done', resultCount: 2 });
    expect(repo.saved.map((r) => r.criterionCode)).toEqual(['A1', 'A6']);
    expect(repo.calls).toEqual(['markRunning', 'saveResults', 'markDone']);
  });

  test('the Scoring Engine gives each result its score, and the overall score is saved with the scan', async () => {
    const repo = fakeRepository();
    const modules = [
      accessibility(async () => [
        { criterionCode: 'A1', measuredValue: 95 }, // 90 to under 100 percent: 4
        { criterionCode: 'A2', measuredValue: 100 }, // 5
      ]),
    ];
    await orchestratorWith(repo, modules).runScan({ scanId: 'scan-1', ...urls });

    expect(repo.saved.map((r) => r.score)).toEqual([4, 5]);
    expect(repo.done.overallScore).toBe(4.5); // the Accessibility area is 4.5, the other areas have nothing scored
  });

  test('modules run one after the other, not at the same time', async () => {
    const repo = fakeRepository();
    const events = [];
    const slow = (name, dimension, criteria) =>
      makeModule(name, dimension, criteria, async () => {
        events.push(`${name} start`);
        await new Promise((resolve) => setTimeout(resolve, 20));
        events.push(`${name} end`);
        return [];
      });
    await orchestratorWith(repo, [
      slow('Accessibility', 'Accessibility', ['A1']),
      slow('Usability', 'Usability', ['A6']),
    ]).runScan({ scanId: 'scan-1', ...urls });

    expect(events).toEqual(['Accessibility start', 'Accessibility end', 'Usability start', 'Usability end']);
  });

  test('every module receives the scan id and both addresses, and cannot change them', async () => {
    const repo = fakeRepository();
    let received;
    const mod = accessibility(async (context) => {
      received = context;
      return [];
    });
    await orchestratorWith(repo, [mod]).runScan({ scanId: 'scan-1', ...urls });

    expect(received.scanId).toBe('scan-1');
    expect(received.startUrl.href).toBe('https://example.com/');
    expect(received.finalUrl.href).toBe('https://www.example.com/');
    expect(Object.isFrozen(received)).toBe(true);
  });
});

describe('runScan: when a module has a problem', () => {
  test('a module that throws does not stop the others; the scan is done with a note', async () => {
    const repo = fakeRepository();
    const modules = [
      accessibility(async () => [{ criterionCode: 'A1', measuredValue: 90 }]),
      security(async () => {
        throw new Error('secret internal detail');
      }),
    ];
    const outcome = await orchestratorWith(repo, modules).runScan({ scanId: 'scan-1', ...urls });

    expect(outcome).toMatchObject({ status: 'done', failedModules: ['Security'] });
    expect(repo.saved).toHaveLength(1);
    expect(repo.done.errorMessage).toBe('These parts could not be completed: Security.');
  });

  test('the internal error goes to the log and never to the saved message', async () => {
    const repo = fakeRepository();
    const modules = [
      accessibility(async () => []),
      security(async () => {
        throw new Error('secret internal detail');
      }),
    ];
    await orchestratorWith(repo, modules).runScan({ scanId: 'scan-1', ...urls });

    expect(repo.done.errorMessage).not.toContain('secret');
    expect(logger.error).toHaveBeenCalledWith('Module "Security" failed:', 'secret internal detail');
  });

  test('a module that fails before it returns anything (not async) is also caught', async () => {
    const repo = fakeRepository();
    const broken = security(() => {
      throw new Error('broken at once');
    });
    const outcome = await orchestratorWith(repo, [accessibility(async () => []), broken]).runScan({
      scanId: 'scan-1',
      ...urls,
    });
    expect(outcome.failedModules).toEqual(['Security']);
  });

  test('a module that returns wrong data is treated as failed, and nothing from it is saved', async () => {
    const repo = fakeRepository();
    const modules = [
      usability(async () => [{ criterionCode: 'A1' }]), // A1 is not a criterion of this module
      accessibility(async () => [{ criterionCode: 'A1', measuredValue: 90 }]),
    ];
    const outcome = await orchestratorWith(repo, modules).runScan({ scanId: 'scan-1', ...urls });

    expect(outcome.failedModules).toEqual(['Usability']);
    expect(repo.saved).toHaveLength(1);
    expect(repo.saved[0]).toMatchObject({ criterionCode: 'A1', measuredValue: 90, score: 4 });
  });

  test('a module that is too slow is stopped', async () => {
    const repo = fakeRepository();
    const modules = [
      accessibility(() => new Promise(() => {})), // never finishes
      usability(async () => [{ criterionCode: 'A6', measuredValue: 70 }]),
    ];
    const outcome = await orchestratorWith(repo, modules, { moduleTimeoutMs: 50 }).runScan({
      scanId: 'scan-1',
      ...urls,
    });

    expect(outcome).toMatchObject({ status: 'done', failedModules: ['Accessibility'] });
    expect(repo.saved).toHaveLength(1);
  });

  test('if every module fails, the scan is failed with a safe message', async () => {
    const repo = fakeRepository();
    const fail = async () => {
      throw new Error('x');
    };
    const outcome = await orchestratorWith(repo, [accessibility(fail), security(fail)]).runScan({
      scanId: 'scan-1',
      ...urls,
    });

    expect(outcome.status).toBe('failed');
    expect(repo.calls).toEqual(['markRunning', 'markFailed']);
    expect(repo.failedMessage).toBe('All parts of the scan failed. Please try again.');
  });
});

describe('runScan: other problems', () => {
  test('a scan that cannot start (already running or finished) is skipped, and no module runs', async () => {
    const repo = fakeRepository({ canStart: false });
    const run = jest.fn(async () => []);
    const outcome = await orchestratorWith(repo, [accessibility(run)]).runScan({ scanId: 'scan-1', ...urls });

    expect(outcome.status).toBe('skipped');
    expect(run).not.toHaveBeenCalled();
    expect(repo.calls).toEqual(['markRunning']);
  });

  test('if saving the results fails, the scan is failed and the error is not shown', async () => {
    const repo = fakeRepository({ saveError: new Error('database password is wrong') });
    const modules = [accessibility(async () => [{ criterionCode: 'A1', measuredValue: 90 }])];
    const outcome = await orchestratorWith(repo, modules).runScan({ scanId: 'scan-1', ...urls });

    expect(outcome.status).toBe('failed');
    expect(repo.failedMessage).toBe('Something went wrong while scanning. Please try again.');
    expect(repo.failedMessage).not.toContain('password');
    expect(logger.error).toHaveBeenCalledWith('Scan failed:', 'database password is wrong');
  });

  test('a module list that breaks the rules fails the scan', async () => {
    const repo = fakeRepository();
    const outcome = await orchestratorWith(repo, [{ name: 'Broken' }]).runScan({ scanId: 'scan-1', ...urls });

    expect(outcome.status).toBe('failed');
    expect(repo.calls).toEqual(['markRunning', 'markFailed']);
  });
});

describe('startScan', () => {
  test('saves the scan, returns it at once, and runs it in the background', async () => {
    const repo = fakeRepository();
    const finished = new Promise((resolve) => {
      const original = repo.markDone;
      repo.markDone = async (...args) => {
        const result = await original(...args);
        resolve();
        return result;
      };
    });
    const orchestrator = createOrchestrator({ repository: repo, getModulesFn: getModules, logger });

    const scan = await orchestrator.startScan({ userId: 7, ...urls });

    expect(scan).toEqual({ id: 'scan-1', status: 'queued' });
    expect(repo.created).toEqual({ userId: 7, url: 'https://example.com/' });

    await finished; // The background scan ends by itself.
    expect(repo.calls).toEqual(['createScan', 'markRunning', 'markDone']);
  });
});