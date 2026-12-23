// A full check that only logged-in people can use the scan pages, and that a
// person can only see their own scans. It uses the real web server, the real login, the
// real session store and the real database. Only the internet check of the address and the
// measuring modules are replaced, so no network and no browser are needed.
const { pool } = require('./pool');
const { createApp } = require('../app');
const { createSessionStore } = require('./sessionStore');
const { createScanRouter } = require('../routes/scan');
const { createOrchestrator } = require('../services/orchestrator');
const { getPlaceholderModules } = require('../modules');
const { createClient } = require('../../tests/helpers/httpClient');

const PASSWORD = 'blue-river-window-42';
const EMAIL_A = 'scan-access-a@example.com';
const EMAIL_B = 'scan-access-b@example.com';
const SECRET = 'a-secret-only-for-this-check-that-is-long-enough-123456';
const config = { production: false, trustProxy: 0, publicHost: null };
const UUID = /^\/scan\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK  ' : 'FAIL'} ${label}`);
  if (!condition) failures += 1;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function register(base, email) {
  const client = createClient(base);
  let token = await client.csrfFrom('/register');
  await client.post('/register', { _csrf: token, email, password: PASSWORD, confirmPassword: PASSWORD });
  token = await client.csrfFrom('/login');
  const login = await client.post('/login', { _csrf: token, email, password: PASSWORD });
  if (login.status !== 303) throw new Error(`Login failed for ${email}`);
  return client;
}

async function main() {
  await pool.query('DELETE FROM users WHERE email = ANY($1)', [[EMAIL_A, EMAIL_B]]);

  const store = createSessionStore(pool, { pruneSessionInterval: false });
  // The internet check is replaced, and the scan uses the placeholder modules: this check is about who may see
  // a scan, not about measuring, and the real modules would open a browser and need much longer than the wait below.
  const orchestrator = createOrchestrator({ getModulesFn: getPlaceholderModules, logger: { error: () => {} } });
  const scanRouter = createScanRouter({ orchestrator, followRedirectsFn: async (url) => url });
  const app = createApp({ config, secrets: { sessionSecret: SECRET }, sessionStore: store, scanRouter });
  const server = await new Promise((resolve) => {
    const s = app.listen(0, '127.0.0.1', () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  let scanId = null;

  try {
    // 1. A visitor without a login.
    const visitor = createClient(base);
    const home = await (await visitor.get('/')).text();
    check('1. The home page of a visitor has no scan form', !home.includes('name="url"') && home.includes('href="/login"'));
    const sent = await visitor.post('/scan', { url: 'https://example.com' });
    check('2. A visitor who sends the scan form is sent to the login page (303)', sent.status === 303 && sent.headers.get('location') === '/login');
    const page = await visitor.get('/scan/11111111-1111-4111-8111-111111111111');
    check('3. A visitor who opens a scan page is sent to the login page (303)', page.status === 303 && page.headers.get('location') === '/login');
    const statusAnon = await visitor.get('/scan/11111111-1111-4111-8111-111111111111/status');
    check('4. A visitor who asks for the scan status gets 401', statusAnon.status === 401 && (await statusAnon.json()).error === 'login_required');
    const noScans = (await pool.query('SELECT count(*)::int AS n FROM scans s JOIN users u ON u.id = s.user_id WHERE u.email = ANY($1)', [[EMAIL_A, EMAIL_B]])).rows[0].n;
    check('5. No scan was saved for a visitor', noScans === 0);

    // 2. Person A starts a scan.
    const a = await register(base, EMAIL_A);
    const homeA = await (await a.get('/')).text();
    check('6. A logged-in person sees the scan form', homeA.includes('name="url"'));
    const noToken = await a.post('/scan', { url: 'https://example.com' });
    check('7. The scan form without the token is refused (403)', noToken.status === 403);
    const token = await a.csrfFrom('/');
    const started = await a.post('/scan', { _csrf: token, url: 'https://example.com' });
    const location = started.headers.get('location') || '';
    check('8. A scan with the token is accepted (303 to /scan/<id>)', started.status === 303 && UUID.test(location));
    scanId = location.split('/').pop();

    const userA = (await pool.query('SELECT id FROM users WHERE email = $1', [EMAIL_A])).rows[0].id;
    const row = (await pool.query('SELECT user_id FROM scans WHERE id = $1', [scanId])).rows[0];
    check('9. The scan in the database belongs to person A', !!row && row.user_id === userA);

    // The scan runs in the background. Wait until it ends.
    let status = '';
    for (let i = 0; i < 50 && status !== 'done' && status !== 'failed'; i += 1) {
      status = (await (await a.get(`${location}/status`)).json()).status;
      if (status !== 'done' && status !== 'failed') await sleep(100);
    }
    check('10. Person A can read the status of their scan', status === 'done' || status === 'failed');
    const pageA = await a.get(location);
    check('11. Person A can open their scan page', pageA.status === 200);

    // 3. Person B.
    const b = await register(base, EMAIL_B);
    const pageB = await b.get(location);
    check('12. Person B cannot open the scan page of A (404)', pageB.status === 404);
    const statusB = await b.get(`${location}/status`);
    check('13. Person B cannot read the status of the scan of A (404)', statusB.status === 404);
    const tokenB = await b.csrfFrom('/');
    const forged = await b.post('/scan', { _csrf: tokenB, url: 'https://example.org', userId: String(userA) });
    const forgedId = (forged.headers.get('location') || '').split('/').pop();
    const forgedRow = (await pool.query('SELECT user_id FROM scans WHERE id = $1', [forgedId])).rows[0];
    const userB = (await pool.query('SELECT id FROM users WHERE email = $1', [EMAIL_B])).rows[0].id;
    check('14. A "userId" sent in the form is ignored (the scan belongs to B)', !!forgedRow && forgedRow.user_id === userB);

    // 4. After logout, A cannot use the page any more.
    const out = await a.post('/logout', { _csrf: await a.csrfFrom('/') });
    const after = await a.get(location);
    check('15. After logout, person A is sent to the login page (303)', out.status === 303 && after.status === 303 && after.headers.get('location') === '/login');

    // 5. The old demo user is gone.
    const demo = (await pool.query("SELECT count(*)::int AS n FROM users WHERE email = 'demo@evalcore.local'")).rows[0].n;
    check('16. The old demo user does not exist', demo === 0);
  } finally {
    await sleep(300); // let a running scan finish before the data is removed
    server.close();
    server.closeAllConnections();
    await pool.query('DELETE FROM users WHERE email = ANY($1)', [[EMAIL_A, EMAIL_B]]);
  }

  console.log(failures === 0 ? '\nAll checks passed.' : `\n${failures} check(s) failed.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main()
  .catch((err) => {
    console.error('The check stopped with an error:', err);
    process.exitCode = 1;
  })
  .finally(() => pool.end());