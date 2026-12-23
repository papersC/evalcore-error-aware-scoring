// Deleting a scan by hand, the date of the automatic deletion on the status page, and the cleanup of old scans.
const { startApp, loggedInClient } = require('./helpers/testApp');
const { deletionDate, deletionText, startCleanup, RETENTION_DAYS } = require('../src/services/retention');
const { createScanRepository } = require('../src/db/scanRepository');

const OWN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

describe('the delete button and the route', () => {
  let app;
  let ali;
  let token;
  beforeEach(async () => {
    app = await startApp();
    ali = await loggedInClient(app, 'ali@example.com');
    token = await ali.csrfFrom('/');
    app.scan.add({ id: OWN_ID, user_id: 1, finished_at: new Date('2026-11-01T10:00:00Z'), created_at: new Date('2026-11-01T09:00:00Z') });
    app.scan.add({ id: OTHER_ID, user_id: 2 });
  });
  afterEach(async () => { await app.close(); });

  test('the status page of a finished scan has the button with its token and says when the scan is deleted', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('Delete this scan');
    expect(html).toContain(`action="/scan/${OWN_ID}/delete"`);
    expect(html).toMatch(/name="_csrf" value="[0-9a-f]{64}"/);
    expect(html).toContain('will be deleted automatically on <strong>1 December 2026</strong>');
  });

  test('a failed scan can be deleted too; a running scan shows no button', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'failed' });
    expect(await (await ali.get(`/scan/${OWN_ID}`)).text()).toContain('Delete this scan');
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    expect(await (await ali.get(`/scan/${OWN_ID}`)).text()).not.toContain('Delete this scan');
  });

  test('the owner deletes the scan, is sent to the home page, and sees a message', async () => {
    const response = await ali.post(`/scan/${OWN_ID}/delete`, { _csrf: token });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/?deleted=1');
    expect(app.scan.scans.has(OWN_ID)).toBe(false);
    expect((await ali.get(`/scan/${OWN_ID}`)).status).toBe(404);
    expect(await (await ali.get('/?deleted=1')).text()).toContain('The scan was deleted.');
    expect(await (await ali.get('/')).text()).not.toContain('The scan was deleted.');
  });

  test('without the token nothing is deleted', async () => {
    const response = await ali.post(`/scan/${OWN_ID}/delete`, {});
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(app.scan.scans.has(OWN_ID)).toBe(true);
  });

  test('another person\'s scan cannot be deleted: it looks like it does not exist', async () => {
    const response = await ali.post(`/scan/${OTHER_ID}/delete`, { _csrf: token });
    expect(response.status).toBe(404);
    expect(app.scan.scans.has(OTHER_ID)).toBe(true);
  });

  test('a person who is not logged in cannot delete', async () => {
    const anonymous = await loggedInClient(app, 'bob@example.com');
    await anonymous.post('/logout', { _csrf: await anonymous.csrfFrom('/') });
    const response = await anonymous.post(`/scan/${OWN_ID}/delete`, {});
    expect(response.status).not.toBe(200);
    expect(app.scan.scans.has(OWN_ID)).toBe(true);
  });

  test('a scan that is still running is not deleted', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    const response = await ali.post(`/scan/${OWN_ID}/delete`, { _csrf: token });
    expect(response.status).toBe(409);
    expect(app.scan.scans.has(OWN_ID)).toBe(true);
  });
});

describe('the date of the automatic deletion', () => {
  test('is 30 days after the scan finished (or was made, when it never finished)', () => {
    expect(RETENTION_DAYS).toBe(30);
    expect(deletionDate({ finished_at: '2026-11-01T10:00:00Z', created_at: '2026-10-01T00:00:00Z' }).toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(deletionDate({ created_at: '2026-11-01T10:00:00Z' }).toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect(deletionText({ finished_at: '2026-11-01T10:00:00Z' })).toBe('1 December 2026');
  });
  test('is empty when there is no date', () => {
    expect(deletionDate({})).toBeNull();
    expect(deletionText(null)).toBe('');
    expect(deletionText({ created_at: 'not a date' })).toBe('');
  });
});

describe('the cleanup of old scans', () => {
  test('deletes at once and then every interval, logs the count, and can be stopped', async () => {
    const repository = { deleteExpired: jest.fn(async () => 3) };
    const logger = { log: jest.fn(), error: jest.fn() };
    let tick;
    const timer = { unref: jest.fn() };
    const clearIntervalFn = jest.fn();
    const stop = startCleanup({ repository, logger, setIntervalFn: (fn) => { tick = fn; return timer; }, clearIntervalFn });
    await Promise.resolve();
    expect(repository.deleteExpired).toHaveBeenCalledWith(30);
    expect(logger.log).toHaveBeenCalledWith('Deleted 3 scans older than 30 days.');
    expect(timer.unref).toHaveBeenCalled();
    await tick();
    expect(repository.deleteExpired).toHaveBeenCalledTimes(2);
    stop();
    expect(clearIntervalFn).toHaveBeenCalledWith(timer);
  });

  test('a database problem is logged and does not stop anything', async () => {
    const repository = { deleteExpired: async () => { throw new Error('db down'); } };
    const logger = { log: jest.fn(), error: jest.fn() };
    startCleanup({ repository, logger, setIntervalFn: () => null });
    await new Promise((resolve) => setImmediate(resolve));
    expect(logger.error).toHaveBeenCalledWith('Deleting old scans failed:', 'db down');
  });
});

describe('the database queries', () => {
  const fakePool = (rowCount) => ({ calls: [], async query(sql, params) { this.calls.push({ sql, params }); return { rowCount }; } });

  test('deleteScanForUser deletes only the own scan of a finished or failed scan, with placeholders', async () => {
    const pool = fakePool(1);
    const repo = createScanRepository(pool);
    expect(await repo.deleteScanForUser(OWN_ID, 7)).toBe(true);
    expect(pool.calls[0].sql).toMatch(/DELETE FROM scans/);
    expect(pool.calls[0].sql).toMatch(/user_id = \$2/);
    expect(pool.calls[0].sql).toMatch(/status IN \('done', 'failed'\)/);
    expect(pool.calls[0].params).toEqual([OWN_ID, 7]);
    expect(await createScanRepository(fakePool(0)).deleteScanForUser(OWN_ID, 7)).toBe(false);
    const never = fakePool(1);
    expect(await createScanRepository(never).deleteScanForUser('not-a-uuid', 7)).toBe(false);
    expect(never.calls).toHaveLength(0);
  });

  test('deleteExpired deletes the scans older than the given days, and returns the count', async () => {
    const pool = fakePool(4);
    expect(await createScanRepository(pool).deleteExpired(30)).toBe(4);
    expect(pool.calls[0].sql).toMatch(/COALESCE\(finished_at, created_at\) < now\(\) - make_interval\(days => \$1::int\)/);
    expect(pool.calls[0].params).toEqual([30]);
  });
});
