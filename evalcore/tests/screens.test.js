const { startApp, loggedInClient } = require('./helpers/testApp');

// The screens of Sprint 6: the findings, the recommendations, the report page and the list of scans.
const OWN_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '22222222-2222-4222-8222-222222222222';

let app;
let ali;

const row = (code, dimension, score) => ({ code, dimension, name: `Criterion ${code}`, measured_value: score, score, details: null, note: null });

beforeEach(async () => {
  app = await startApp();
  ali = await loggedInClient(app, 'ali@example.com');
  app.scan.add({ id: OWN_ID, user_id: 1 });
  app.scan.add({ id: OTHER_ID, user_id: 2 });
  app.scan.results = [row('A1', 'Accessibility', 0), row('A2', 'Accessibility', 5), row('A16', 'Security', 2), row('A11', 'Performance', 4)];
});

afterEach(async () => {
  await app.close();
});

describe('the results, findings, recommendations and report pages', () => {
  test('the results page shows the overall score, the four areas and the pages', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('Overall score');
    expect(html).toContain('Four areas evaluated');
    expect(html).toContain('Pages evaluated');
    expect(html).toContain(`/scan/${OWN_ID}/findings`);
    expect(html).toContain(`/scan/${OWN_ID}/recommendations`);
    expect(html).toContain(`/scan/${OWN_ID}/report`);
  });

  test('the findings are grouped by severity and can be filtered by area', async () => {
    const all = await (await ali.get(`/scan/${OWN_ID}/findings`)).text();
    expect(all).toContain('Findings');
    expect(all).toMatch(/class="severity high"/);
    const security = await (await ali.get(`/scan/${OWN_ID}/findings?category=Security`)).text();
    expect(security).toContain('HTTPS enforcement');
    expect(security).not.toContain('Alternative text for all images');
  });

  test('an unknown category shows all the findings (no error)', async () => {
    const response = await ali.get(`/scan/${OWN_ID}/findings?category=%3Cscript%3E`);
    expect(response.status).toBe(200);
    expect(await response.text()).not.toContain('<script>');
  });

  test('the recommendations page lists the steps', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}/recommendations`)).text();
    expect(html).toContain('Steps to fix');
    expect(html).toContain('Why it matters');
  });

  test('the report page offers the PDF and the HTML download', async () => {
    const html = await (await ali.get(`/scan/${OWN_ID}/report`)).text();
    expect(html).toContain(`/scan/${OWN_ID}/report.pdf`);
    expect(html).toContain(`/scan/${OWN_ID}/report.html`);
    expect(html).toContain('Your report is private.');
  });

  test.each(['findings', 'recommendations', 'report'])('the %s page of another person gives 404', async (page) => {
    const response = await ali.get(`/scan/${OTHER_ID}/${page}`);
    expect(response.status).toBe(404);
  });

  test.each(['findings', 'recommendations', 'report'])('the %s page needs a login', async (page) => {
    const response = await app.client().get(`/scan/${OWN_ID}/${page}`);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login');
  });

  test.each(['findings', 'recommendations', 'report'])('the %s page of a scan that is not finished goes back to the scan page', async (page) => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    const response = await ali.get(`/scan/${OWN_ID}/${page}`);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/scan/${OWN_ID}`);
  });

  test('a running scan shows the progress screen', async () => {
    app.scan.add({ id: OWN_ID, user_id: 1, status: 'running' });
    const html = await (await ali.get(`/scan/${OWN_ID}`)).text();
    expect(html).toContain('We’re checking your website');
    expect(html).toContain('/scan-status.js');
  });
});

describe('My scans and the recent scans', () => {
  test('My scans lists only the scans of the person', async () => {
    const html = await (await ali.get('/scans')).text();
    expect(html).toContain('My scans');
    expect(html).toContain(`/scan/${OWN_ID}`);
    expect(html).not.toContain(OTHER_ID);
    expect(html).toMatch(/action="\/scan\/[0-9a-f-]+\/delete"/);
  });

  describe('content from scanned websites', () => {
  test('hostile text from a website is shown as plain text and hidden characters are removed', async () => {
    app.scan.results = [
      {
        code: 'A1',
        dimension: 'Accessibility',
        name: 'Criterion A1',
        measured_value: 0,
        score: 0,
        note: null,
        details: {
          evidence: {
            violations: [
              {
                id: 'image-alt',
                help: '<img src=x onerror=alert(1)>\u202E',
                nodes: [{ target: ['img'], html: '<script>alert(1)</script>\u0007', summary: 'Fix\u200B this' }],
              },
            ],
          },
        },
      },
    ];
    const html = await (await ali.get(`/scan/${OWN_ID}/findings`)).text();
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).not.toContain('<img src=x');
    expect(html).not.toMatch(/[\u202E\u0007\u200B]/);
  });
});

  test('My scans needs a login', async () => {
    const response = await app.client().get('/scans');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/login');
  });

  test('the home page shows the recent scans of the person', async () => {
    const html = await (await ali.get('/')).text();
    expect(html).toContain('Recent scans');
    expect(html).not.toContain(OTHER_ID);
  });

  describe('access control: a user only sees their own scans', () => {
  let sara;

  beforeEach(async () => {
    sara = await loggedInClient(app, 'sara@example.com');
  });

  const ownPages = ['', '/findings', '/recommendations', '/report', '/report.html', '/report.pdf'];

  test.each(ownPages)('another user gets "not found" for /scan/:id%s', async (suffix) => {
    const response = await sara.get(`/scan/${OWN_ID}${suffix}`);
    expect(response.status).toBe(404);
  });

  test('another user gets "not found" for the status answer', async () => {
    const response = await sara.get(`/scan/${OWN_ID}/status`);
    expect(response.status).toBe(404);
  });

  test('another user cannot delete the scan', async () => {
    const token = await sara.csrfFrom('/scans');
    const response = await sara.post(`/scan/${OWN_ID}/delete`, { _csrf: token });
    expect(response.status).toBe(404);
    // The owner can still open it.
    expect((await ali.get(`/scan/${OWN_ID}`)).status).toBe(200);
  });

  test('the list "My scans" shows only the scans of the person who is logged in', async () => {
    const saraList = await (await sara.get('/scans')).text();
    expect(saraList).toContain(OTHER_ID);
    expect(saraList).not.toContain(OWN_ID);
    const aliList = await (await ali.get('/scans')).text();
    expect(aliList).toContain(OWN_ID);
    expect(aliList).not.toContain(OTHER_ID);
  });

  test('a person who is not logged in cannot open any scan page', async () => {
    const guest = app.client();
    for (const suffix of ownPages) {
      const response = await guest.get(`/scan/${OWN_ID}${suffix}`);
      expect([303, 302]).toContain(response.status);
      expect(response.headers.get('location')).toBe('/login');
    }
    expect((await guest.get(`/scan/${OWN_ID}/status`)).status).toBe(401);
  });

  test('a scan ID that is not a real ID gives "not found"', async () => {
    expect((await ali.get('/scan/not-an-id')).status).toBe(404);
    expect((await ali.get("/scan/1'%20OR%20'1'='1")).status).toBe(404);
  });

  test('the pages of a scan are not stored by the browser', async () => {
    const response = await ali.get(`/scan/${OWN_ID}`);
    expect(response.headers.get('cache-control')).toMatch(/no-store/);
  });
});

});
