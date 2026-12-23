const { startApp, loggedInClient } = require('./helpers/testApp');
const { UserError } = require('../src/services/errors');

// The real web server on a free port. The scan parts and the database are fake, so
// these tests need no internet and no PostgreSQL. The login is real: a person
// registers and logs in through the forms, as in a browser.
const OWN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

let app;
let ali; // the first user (id 1), logged in
let aliToken;

beforeEach(async () => {
  app = await startApp();
  ali = await loggedInClient(app, 'ali@example.com');
  aliToken = await ali.csrfFrom('/');
  app.scan.add({ id: OWN_ID, user_id: 1 });
  app.scan.add({ id: OTHER_ID, user_id: 2 });
});

afterEach(async () => {
  await app.close();
});

const postUrl = (value, client = ali, token = aliToken, headers) =>
  client.post('/scan', { _csrf: token, url: value }, headers);

describe('the home page', () => {
  test('a logged-in person sees the form with its token, and the site does not reveal Express', async () => {
    const response = await ali.get('/');
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('<form method="POST" action="/scan">');
    expect(html).toMatch(/name="_csrf" value="[0-9a-f]{64}"/);
    expect(response.headers.get('x-powered-by')).toBeNull();
  });

  test('a person who is not logged in sees no form, only the links', async () => {
    const response = await app.client().get('/');
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).not.toContain('action="/scan"');
    expect(html).toContain('href="/login"');
    expect(html).toContain('href="/register"');
  });
});

describe('a person who is not logged in', () => {
  test('cannot start a scan: sent to the login page, and nothing runs', async () => {
    const anonymous = app.client();
    const response = await anonymous.post('/scan', { url: 'example.com' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login');
    expect(app.scan.calls.followRedirects).toEqual([]);
    expect(app.scan.calls.startScan).toEqual([]);
  });

  test('cannot open a scan page: sent to the login page, and the database is not asked', async () => {
    const response = await app.client().get(`/scan/${OWN_ID}`);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login');
    expect(app.scan.calls.getScan).toEqual([]);
  });

  test('gets 401 JSON, not a page, for the status answer', async () => {
    const response = await app.client().get(`/scan/${OWN_ID}/status`);
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: 'login_required' });
    expect(app.scan.calls.getScan).toEqual([]);
  });

  test('a person who has logged out cannot use the scan pages any more', async () => {
    const token = await ali.csrfFrom('/');
    await ali.post('/logout', { _csrf: token });
    expect((await ali.get(`/scan/${OWN_ID}`)).status).toBe(303);
    expect((await postUrl('example.com', ali, aliToken)).status).toBe(303);
    expect(app.scan.calls.startScan).toEqual([]);
  });
});

describe('POST /scan', () => {
  test('a good address starts a scan for the logged-in person and redirects to its status page', async () => {
    const response = await postUrl('example.com');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/scan/${OWN_ID}`);

    expect(app.scan.calls.followRedirects).toEqual(['https://example.com/']);
    expect(app.scan.calls.startScan).toHaveLength(1);
    expect(app.scan.calls.startScan[0].userId).toBe(1);
    expect(app.scan.calls.startScan[0].startUrl.href).toBe('https://example.com/');
    expect(app.scan.calls.startScan[0].finalUrl.href).toBe('https://www.example.com/');
  });

  test('a scan always belongs to the person who is logged in, not to someone else', async () => {
    const bob = await loggedInClient(app, 'bob@example.com');
    const bobToken = await bob.csrfFrom('/');
    await postUrl('example.com', bob, bobToken);
    expect(app.scan.calls.startScan[0].userId).toBe(2);
  });

  test('a user id sent in the form is ignored', async () => {
    await ali.post('/scan', { _csrf: aliToken, url: 'example.com', userId: '2', user_id: '2' });
    expect(app.scan.calls.startScan[0].userId).toBe(1);
  });

  test('a wrong address is refused with a message, the text stays in the box, and nothing starts', async () => {
    const response = await postUrl('ftp://example.com');
    const html = await response.text();
    expect(response.status).toBe(400);
    expect(html).toContain('Only http and https addresses are allowed.');
    expect(html).toContain('value="ftp://example.com"');
    expect(html).toMatch(/name="_csrf" value="[0-9a-f]{64}"/); // the form can be sent again
    expect(app.scan.calls.followRedirects).toEqual([]);
    expect(app.scan.calls.startScan).toEqual([]);
  });

  test('an address that the safety check refuses does not create a scan', async () => {
    app.scan.followRedirectsFn = async () => {
      throw new UserError('This address is not allowed.');
    };
    const response = await postUrl('http://127.0.0.1');
    const html = await response.text();
    expect(response.status).toBe(400);
    expect(html).toContain('This address is not allowed.');
    expect(app.scan.calls.startScan).toEqual([]);
  });

  test('an unexpected error shows a general message and never the details', async () => {
    app.scan.followRedirectsFn = async () => {
      throw new Error('secret internal detail');
    };
    const response = await postUrl('example.com');
    const html = await response.text();
    expect(response.status).toBe(500);
    expect(html).toContain('Something went wrong. Please try again.');
    expect(html).not.toContain('secret');
    expect(app.logger.error).toHaveBeenCalled();
  });

  test('a missing address is refused', async () => {
    const response = await ali.post('/scan', { _csrf: aliToken });
    expect(response.status).toBe(400);
    expect(app.scan.calls.startScan).toEqual([]);
  });
});

describe('POST /scan and CSRF', () => {
  test('without a form token the request is refused (403) and nothing runs', async () => {
    const response = await ali.post('/scan', { url: 'example.com' });
    expect(response.status).toBe(403);
    expect(app.scan.calls.followRedirects).toEqual([]);
    expect(app.scan.calls.startScan).toEqual([]);
  });

  test('a wrong token is refused', async () => {
    const response = await postUrl('example.com', ali, 'a'.repeat(64));
    expect(response.status).toBe(403);
    expect(app.scan.calls.startScan).toEqual([]);
  });

  test('the token of another person is refused', async () => {
    const bob = await loggedInClient(app, 'bob@example.com');
    const bobToken = await bob.csrfFrom('/');
    expect((await postUrl('example.com', ali, bobToken)).status).toBe(403);
  });

  test('a request that the browser marks as cross-site is refused, even with the right token', async () => {
    const response = await postUrl('example.com', ali, aliToken, { 'Sec-Fetch-Site': 'cross-site' });
    expect(response.status).toBe(403);
    expect(app.scan.calls.startScan).toEqual([]);
  });
});

describe('GET /scan/:id', () => {
  test('the owner sees the status page of a finished scan', async () => {
    const response = await ali.get(`/scan/${OWN_ID}`);
    const html = await response.text();
    expect(response.status).toBe(200);
    expect(html).toContain('The scan is finished.');
    expect(html).toContain('Address after redirects');
    expect(html).toContain('No measurements yet.');
    expect(html).not.toContain('scan-status.js'); // No script is needed after the scan ends.
    expect(app.scan.calls.getScan).toEqual([[OWN_ID, 1]]);
  });

  test('a running scan shows a message, a refresh link and the update script', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running', final_url: null });
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('The scan is running.');
    expect(html).toContain('Refresh this page');
    expect(html).toContain('/scan-status.js');
  });

  test('a failed scan shows the safe message', async () => {
    app.scan.add({
      id: OWN_ID,
      user_id: 1,
      status: 'failed',
      error_message: 'All parts of the scan failed. Please try again.',
    });
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('The scan failed.');
    expect(html).toContain('All parts of the scan failed.');
  });

  test('saved results are shown in a table, with the unit and the note', async () => {
    app.scan.results = [
      { code: 'A1', name: 'Alternative text for all images', measured_value: '92.50', note: '3 of 40 images have no alternative text.', details: { measured: true, measurement: { unit: 'percent' }, violations: [], incomplete: [] } },
      { code: 'A2', name: 'Sufficient color contrast ratio (min 4.5:1)', measured_value: null, note: 'The page has no visible text to check.' },
    ];
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('<caption>Measurements and scores</caption>');
    expect(html).toContain('<th scope="col">Notes</th>');
    expect(html).toContain('92.5%');
    expect(html).toContain('3 of 40 images have no alternative text.');
    expect(html).toContain('Not available');
    expect(html).toContain('The page has no visible text to check.');
    expect(html).not.toContain('Show evidence'); // nothing failed, so there is nothing to show
  });

  test('the evidence of a failed criterion is shown, and text from the website is escaped', async () => {
    app.scan.results = [
      {
        code: 'A1',
        name: 'Alternative text for all images',
        measured_value: '50.00',
        note: '1 of 2 images has no alternative text.',
        details: {
          source: 'axe-core',
          measured: true,
          measurement: { unit: 'percent' },
          violations: [{ id: 'image-alt', help: 'Images must have alternative text', nodeCount: 1, nodes: [{ target: ['img'], html: '<img src="x" onerror="alert(1)">', summary: 'no alt' }] }],
          incomplete: [],
        },
      },
    ];
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('Show evidence (1)');
    expect(html).toContain('Images must have alternative text (1 element)');
    expect(html).toContain('&lt;img src=&#34;x&#34; onerror=&#34;alert(1)&#34;&gt;');
    expect(html).not.toContain('<img src="x"');
  });

  test('a criterion that could not be measured shows the reason', async () => {
    app.scan.results = [
      { code: 'A3', name: 'Keyboard navigation', measured_value: null, note: 'We could not load this page.', details: { source: 'keyboard-test', measured: false, reason: 'We could not load this page.' } },
    ];
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('Not available');
    expect(html).toContain('We could not load this page.');
    expect(html).not.toContain('Show evidence');
  });

  test('the scores are shown: overall score, rating, the areas and a score for each criterion', async () => {
    app.scan.results = [
      { code: 'A1', name: 'Alternative text for all images', measured_value: '95.00', score: 4, note: null, details: { measured: true, measurement: { unit: 'percent' }, scoring: { status: 'scored', basis: '95%' } } },
      { code: 'A11', name: 'Largest Contentful Paint', measured_value: '3.2', score: 3, note: null, details: { measured: true, measurement: { unit: 'seconds' }, scoring: { status: 'scored', basis: '3.2 s' } } },
      { code: 'A19', name: 'Cookie security attributes', measured_value: null, score: null, note: 'The page sets no cookies.', details: { measured: true, measurement: { applicable: false }, scoring: { status: 'not-applicable', reason: 'The page sets no cookies.' } } },
    ];
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('Overall score: <strong>3.50 out of 5</strong> (<strong>Good</strong>)');
    expect(html).toContain('<caption>Scores by area</caption>');
    expect(html).toContain('<th scope="row">Accessibility</th>');
    expect(html).toContain('<th scope="row">Usability</th>');
    expect(html).toContain('(not scored: A16, A17, A18, A19, A20)');
    expect(html).toContain('<th scope="col">Score</th>');
    expect(html).toContain('<strong>4 of 5</strong>');
    expect(html).toContain('<strong>Not applicable</strong>');
    expect(html).toContain('never counted as 0');
  });

  test('results without any score show that there is no score yet', async () => {
    app.scan.results = [
      { code: 'A2', name: 'Sufficient color contrast ratio (min 4.5:1)', measured_value: null, score: null, note: 'The page has no visible text to check.' },
    ];
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('There is no score yet');
    expect(html).toContain('<strong>Not scored</strong>');
  });

  test('text from the scan is escaped, so it cannot run as code', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, url: 'https://example.com/<script>alert(1)</script>' });
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  test('the scan of another person gives 404, the same as a scan that does not exist', async () => {
    const other = await ali.get(`/scan/${OTHER_ID}`);
    expect(other.status).toBe(404);
    expect(await other.text()).toContain('Scan not found');

    const missing = await ali.get('/scan/33333333-3333-4333-8333-333333333333');
    expect(missing.status).toBe(404);

    const wrong = await ali.get('/scan/not-an-id');
    expect(wrong.status).toBe(404);
  });

  test('the second person sees their own scan, and cannot see the scan of the first', async () => {
    const bob = await loggedInClient(app, 'bob@example.com');
    expect((await bob.get(`/scan/${OTHER_ID}`)).status).toBe(200);
    expect((await bob.get(`/scan/${OWN_ID}`)).status).toBe(404);
  });
});

describe('GET /scan/:id/status', () => {
  test('returns the status as JSON, without caching', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    const response = await ali.get(`/scan/${OWN_ID}/status`);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ status: 'running', errorMessage: null });
  });

  test('gives 404 for an unknown scan and for the scan of another person', async () => {
    expect((await ali.get('/scan/33333333-3333-4333-8333-333333333333/status')).status).toBe(404);
    expect((await ali.get(`/scan/${OTHER_ID}/status`)).status).toBe(404);
  });
});