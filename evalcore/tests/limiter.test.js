// Tests for the limiter that keeps the number of browsers low.
const { createLimiter, BUSY_MESSAGE } = require('../src/browser/limiter');
const { UserError } = require('../src/services/errors');

// A task that finishes when the test says so.
function controlled() {
  let finish;
  let fail;
  const started = { value: false };
  const task = () => {
    started.value = true;
    return new Promise((resolve, reject) => {
      finish = resolve;
      fail = reject;
    });
  };
  return { task, started, finish: (value) => finish(value), fail: (err) => fail(err) };
}
const tick = () => new Promise((resolve) => setImmediate(resolve));

describe('createLimiter', () => {
  test('returns the value of the task', async () => {
    await expect(createLimiter().run(async () => 42)).resolves.toBe(42);
  });

  test('runs only maxConcurrent tasks at the same time, the others wait', async () => {
    const limiter = createLimiter({ maxConcurrent: 2 });
    const jobs = [controlled(), controlled(), controlled(), controlled()];
    const results = jobs.map((job) => limiter.run(job.task));
    await tick();

    expect(jobs.map((job) => job.started.value)).toEqual([true, true, false, false]);
    expect(limiter.stats()).toEqual({ active: 2, waiting: 2 });

    jobs[0].finish('a');
    await tick();
    expect(jobs.map((job) => job.started.value)).toEqual([true, true, true, false]);

    jobs[1].finish('b');
    jobs[2].finish('c');
    await tick();
    jobs[3].finish('d');
    await expect(Promise.all(results)).resolves.toEqual(['a', 'b', 'c', 'd']);
    expect(limiter.stats()).toEqual({ active: 0, waiting: 0 });
  });

  test('the scans that wait start in the order they came', async () => {
    const limiter = createLimiter({ maxConcurrent: 1 });
    const order = [];
    const first = controlled();
    const runs = [limiter.run(first.task)];
    for (const name of ['b', 'c', 'd']) runs.push(limiter.run(async () => order.push(name)));
    await tick();
    first.finish();
    await Promise.all(runs);
    expect(order).toEqual(['b', 'c', 'd']);
  });

  test('gives the place back when a task fails', async () => {
    const limiter = createLimiter({ maxConcurrent: 1 });
    await expect(limiter.run(async () => { throw new Error('broken'); })).rejects.toThrow('broken');
    expect(limiter.stats().active).toBe(0);
    await expect(limiter.run(async () => 'next')).resolves.toBe('next');
  });

  test('a waiting scan starts after another scan failed', async () => {
    const limiter = createLimiter({ maxConcurrent: 1 });
    const first = controlled();
    const failing = limiter.run(first.task);
    const waiting = limiter.run(async () => 'second');
    await tick();
    first.fail(new Error('boom'));
    await expect(failing).rejects.toThrow('boom');
    await expect(waiting).resolves.toBe('second');
  });

  test('refuses a new scan with a clear message when the line is full', async () => {
    const limiter = createLimiter({ maxConcurrent: 1, maxWaiting: 2 });
    const first = controlled();
    const runs = [limiter.run(first.task), limiter.run(async () => 1), limiter.run(async () => 2)];
    const error = await limiter.run(async () => 3).catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe(BUSY_MESSAGE);
    expect(limiter.stats()).toEqual({ active: 1, waiting: 2 });
    first.finish();
    await Promise.all(runs);
  });

  test('a scan that waits too long gets the same message and leaves the line', async () => {
    const limiter = createLimiter({ maxConcurrent: 1, maxWaitMs: 20 });
    const first = controlled();
    const running = limiter.run(first.task);
    const error = await limiter.run(async () => 'never').catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe(BUSY_MESSAGE);
    expect(limiter.stats()).toEqual({ active: 1, waiting: 0 });
    first.finish();
    await running;
  });

  test('a scan that gets its place in time does not time out later', async () => {
    const limiter = createLimiter({ maxConcurrent: 1, maxWaitMs: 50 });
    const first = controlled();
    const running = limiter.run(first.task);
    const second = limiter.run(async () => 'ok');
    await tick();
    first.finish();
    await running;
    await expect(second).resolves.toBe('ok');
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(limiter.stats()).toEqual({ active: 0, waiting: 0 });
  });

  test.each([
    ['maxConcurrent', 0],
    ['maxConcurrent', 1.5],
    ['maxWaiting', -1],
    ['maxWaitMs', 'soon'],
  ])('refuses a wrong setting: %s = %p', (name, value) => {
    expect(() => createLimiter({ [name]: value })).toThrow(/whole number/);
  });
});