// limits how many browsers run at the same time.
//
// Every scan starts its own Chrome, and one Chrome uses a lot of memory. If ten people
// scan at once, ten Chromes would start and the computer could run out of memory.
// The limiter lets only a few run at the same time. The others wait in a line.
// If the line is full, or a scan waits too long, it gets a clear message instead.
const { UserError } = require('../services/errors');

const BUSY_MESSAGE = 'The server is busy with other scans right now. Please try again in a few minutes.';

const DEFAULT_LIMITS = {
  maxConcurrent: 2, // browsers that may run at the same time
  maxWaiting: 10, // scans that may wait in the line
  maxWaitMs: 120 * 1000, // the longest time a scan may wait in the line
};

function assertPositiveInteger(name, value) {
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`The limiter setting "${name}" must be a whole number of 1 or more.`);
  }
}

function createLimiter(options = {}) {
  const { maxConcurrent, maxWaiting, maxWaitMs } = { ...DEFAULT_LIMITS, ...options };
  assertPositiveInteger('maxConcurrent', maxConcurrent);
  assertPositiveInteger('maxWaiting', maxWaiting);
  assertPositiveInteger('maxWaitMs', maxWaitMs);

  let active = 0;
  const line = []; // the scans that wait, the first one in front

  // Gives free places to the scans that wait.
  function startWaiting() {
    while (active < maxConcurrent && line.length > 0) {
      const waiter = line.shift();
      clearTimeout(waiter.timer);
      active += 1;
      waiter.start();
    }
  }

  function acquire() {
    if (active < maxConcurrent && line.length === 0) {
      active += 1;
      return Promise.resolve();
    }
    if (line.length >= maxWaiting) return Promise.reject(new UserError(BUSY_MESSAGE));
    return new Promise((resolve, reject) => {
      const waiter = { start: resolve, timer: null };
      waiter.timer = setTimeout(() => {
        line.splice(line.indexOf(waiter), 1);
        reject(new UserError(BUSY_MESSAGE));
      }, maxWaitMs);
      line.push(waiter);
    });
  }

  // Runs the task when a place is free. The place is always given back, also after an error.
  async function run(task) {
    await acquire();
    try {
      return await task();
    } finally {
      active -= 1;
      startWaiting();
    }
  }

  return { run, stats: () => ({ active, waiting: line.length }) };
}

module.exports = { createLimiter, BUSY_MESSAGE, DEFAULT_LIMITS };