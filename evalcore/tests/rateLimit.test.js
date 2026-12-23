const { startApp, loggedInClient } = require('./helpers/testApp');
const { DEFAULT_LIMITS } = require('../src/middleware/rateLimit');

// The real web server on a free port, with fake parts and very small limits.
const OWN_ID = '11111111-1111-4111-8111-111111111111';
let app;

async function start(limits) {
  app = await startApp({ limits });
  app.scan.add({ id: OWN_ID, user_id: 1 });
}

afterEach(async () => {
  if (app) await app.close();
  app = null;
});

// A logged-in person who sends addresses with the form token.
async function scanner(email) {
  const client = await loggedInClient(app, email);
  const token = await client.csrfFrom('/');
  return { client, send: (value) => client.post('/scan', { _csrf: token, url: value }) };
}

test('the default limits are the ones we decided', () => {
  expect(DEFAULT_LIMITS.scan).toEqual({ windowMs: 15 * 60 * 1000, limit: 10 });
  expect(DEFAULT_LIMITS.general).toEqual({ windowMs: 15 * 60 * 1000, limit: 600 });
  expect(DEFAULT_LIMITS.login).toEqual({ windowMs: 15 * 60 * 1000, limit: 10 });
  expect(DEFAULT_LIMITS.register).toEqual({ windowMs: 60 * 60 * 1000, limit: 10 });
});

describe('the limit for starting scans', () => {
  test('the requests inside the limit work, the next one is refused with 429', async () => {
    await start({ scan: { limit: 2 } });
    const { send } = await scanner('ali@example.com');

    expect((await send('example.com')).status).toBe(303);
    expect((await send('example.com')).status).toBe(303);

    const refused = await send('my-site.com');
    const html = await refused.text();
    expect(refused.status).toBe(429);
    expect(html).toContain('You have started too many scans.');
    expect(html).toContain('value="my-site.com"'); // The text stays in the box.
    expect(html).toMatch(/name="_csrf" value="[0-9a-f]{64}"/); // The form still works later.
    expect(Number(refused.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(app.scan.calls.startScan).toHaveLength(2); // The refused request did not start a scan.
  });

  test('the count belongs to the person: a second person has their own scans', async () => {
    await start({ scan: { limit: 1 } });
    const ali = await scanner('ali@example.com');
    const bob = await scanner('bob@example.com');

    expect((await ali.send('example.com')).status).toBe(303);
    expect((await ali.send('example.com')).status).toBe(429);
    expect((await bob.send('example.com')).status).toBe(303); // Same address, other person.
  });

  test('a person who is not logged in does not use up the limit of anyone', async () => {
    await start({ scan: { limit: 1 } });
    const ali = await scanner('ali@example.com');
    const anonymous = app.client();
    for (let i = 0; i < 4; i += 1) {
      expect((await anonymous.post('/scan', { url: 'example.com' })).status).toBe(303);
    }
    expect((await ali.send('example.com')).status).toBe(303);
  });

  test('wrong addresses are counted too, so they cannot be used to flood the server', async () => {
    await start({ scan: { limit: 2 } });
    const { send } = await scanner('ali@example.com');

    expect((await send('ftp://example.com')).status).toBe(400);
    expect((await send('ftp://example.com')).status).toBe(400);
    expect((await send('example.com')).status).toBe(429);
  });

  test('the answers tell the client how many requests are left', async () => {
    await start({ scan: { limit: 3 } });
    const { send } = await scanner('ali@example.com');
    const response = await send('example.com');
    expect(response.headers.get('ratelimit')).toContain('remaining=2');
    expect(response.headers.get('x-ratelimit-limit')).toBeNull(); // The old headers are off.
  });

  test('reading a scan page is not counted in the scan limit', async () => {
    await start({ scan: { limit: 1 } });
    const { client, send } = await scanner('ali@example.com');
    for (let i = 0; i < 5; i += 1) {
      expect((await client.get(`/scan/${OWN_ID}`)).status).toBe(200);
      expect((await client.get(`/scan/${OWN_ID}/status`)).status).toBe(200);
    }
    expect((await send('example.com')).status).toBe(303); // The one allowed scan is still free.
  });
});

describe('the general limit', () => {
  test('too many requests of any kind are refused with 429', async () => {
    await start({ general: { limit: 3 } });
    const client = app.client();

    for (let i = 0; i < 3; i += 1) {
      expect((await client.get('/')).status).toBe(200);
    }
    const refused = await client.get('/');
    expect(refused.status).toBe(429);
    expect(await refused.text()).toContain('Too many requests.');
  });

  test('the style sheet and script are not counted', async () => {
    await start({ general: { limit: 2 } });
    const client = app.client();

    for (let i = 0; i < 6; i += 1) {
      expect((await client.get('/style.css')).status).toBe(200);
    }
    expect((await client.get('/')).status).toBe(200);
  });
});
