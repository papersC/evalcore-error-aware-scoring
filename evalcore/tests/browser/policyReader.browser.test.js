// Tests of the privacy policy finder with a real Chrome. The pages are on this computer.
const { readPolicies, POLICY } = require('../../src/browser/policyReader');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

let site;
let SITE;

const doc = (body, head = '', lang = 'en') => `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><title>t</title>${head}</head><body>${body}</body></html>`;
const EN_TEXT = '<p>We collect your name and email address. We use them to answer you. We share data with partners. You can ask us to delete your data. Contact us at the address below.</p>'.repeat(6);
const AR_TEXT = '<p>نقوم بجمع اسمك وبريدك الإلكتروني. نستخدم هذه البيانات للرد عليك. نشارك البيانات مع الشركاء. يمكنك طلب حذف بياناتك. تواصل معنا على العنوان أدناه.</p>'.repeat(6);
const FILL = '<p>Some words to make the home page long enough to need scrolling.</p>'.repeat(5);

const PAGES = {
  '/both': doc(`<main><h1>Home</h1>${FILL}</main><footer><a href="/privacy">Privacy Policy</a> <a href="/about">About</a></footer>`),
  '/arabic-link': doc(`<main><h1>Home</h1>${FILL}</main><footer><a href="/ar/privacy">سياسة الخصوصية</a></footer>`),
  '/only-en': doc(`<main>${FILL}</main><footer><a href="/privacy-solo">Privacy</a></footer>`),
  '/nolink': doc(`<main><h1>Home</h1>${FILL}</main><footer><a href="/about">About</a></footer>`),
  '/top-link': doc(`<a href="/privacy-solo">Privacy</a><main>${FILL}</main>`),
  '/short-link': doc(`<main>${FILL}</main><footer><a href="/short">Privacy</a></footer>`),
  '/dead-link': doc(`<main>${FILL}</main><footer><a href="/missing">Privacy</a></footer>`),
  '/blocked-link': doc(`<main>${FILL}</main><footer><a href="http://127.0.0.1:9/privacy">Privacy</a></footer>`),
  '/loop-a': doc(`<main>${FILL}</main><footer><a href="/loop-b">Privacy</a></footer>`),
  '/loop-b': doc(`<main>${EN_TEXT}</main>${['c', 'd', 'e', 'f', 'g', 'h'].map((n) => `<a hreflang="en" href="/privacy-loop-${n}">English</a>`).join('')}`),
  '/privacy': doc(`<main><h1>Privacy</h1>${EN_TEXT}</main>`, '<link rel="alternate" hreflang="ar" href="/ar/privacy">'),
  '/alt-noise': doc(`<main>${FILL}</main><footer><a href="/privacy-noise">Privacy</a></footer>`, '<link rel="alternate" hreflang="ar" href="/ar/home">'),
  '/privacy-noise': doc(`<main><h1>Privacy</h1>${EN_TEXT}</main><a hreflang="fr" href="/other-site-home">Francais</a><a hreflang="ar" href="/ar/home">Arabic</a>`),
  '/ar/home': doc(`<main>${AR_TEXT}</main>`, '', 'ar'),
  '/other-site-home': doc(`<main>${EN_TEXT}</main>`),
  '/junk-entry': doc(`<main>${FILL}</main><footer><a href="/junk-policy">Privacy</a></footer>`),
  '/junk-policy': doc(`<main><h1>Privacy</h1>${EN_TEXT}</main><a href="/junk-policy?action=edit">Edit privacy</a><a href="/junk-policy-talk">Privacy talk</a><a href="/login?returnto=privacy&token=abc123">Log in to see privacy</a>`),
  '/lang-entry': doc(`<main>${FILL}</main><footer><a href="/lang-policy">Privacy</a></footer>`),
  '/lang-policy': doc(`<main><h1>Privacy</h1>${EN_TEXT}</main><a href="/ar/privacy">العربية</a>`),
  '/login-entry': doc(`<main>${FILL}</main><footer><a href="/login-privacy?token=abc">Privacy</a></footer>`),
  '/login-privacy': doc(`<main><h1>Privacy</h1>${EN_TEXT}</main>`),
  '/privacy-solo': doc(`<main><h1>Privacy</h1>${EN_TEXT}</main>`),
  '/ar/privacy': doc(`<main><h1>الخصوصية</h1>${AR_TEXT}</main>`, '', 'ar'),
  '/short': doc('<main><p>Privacy: we care.</p></main>'),
  '/about': doc('<main><p>About us.</p></main>'),
};
for (const name of ['c', 'd', 'e', 'f', 'g', 'h']) PAGES[`/privacy-loop-${name}`] = doc(`<main>${EN_TEXT}${name}</main>`);

beforeAll(async () => {
  site = await startServer((req, res) => {
    const page = PAGES[req.url];
    if (!page) { res.writeHead(404); return res.end('missing'); }
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return res.end(page);
  });
  SITE = `http://site.test:${site.port}`;
});
afterAll(() => site.close());

const read = (path, extra = {}) => readPolicies(new URL(`${SITE}${path}`), { pageOptions: { proxy: testProxy([site.port]) }, ...extra });

test('finds the English policy and follows the link to the Arabic one', async () => {
  const before = chromeFolders().length;
  const result = await read('/both');
  expect(result).toMatchObject({ ok: true, linkOnPage: true, inFooter: true });
  expect(result.policies.map((p) => p.language).sort()).toEqual(['ar', 'en']);
  const en = result.policies.find((p) => p.language === 'en');
  expect(en.url).toBe(`${SITE}/privacy`);
  expect(en.text).toContain('We collect your name');
  expect(result.policies.find((p) => p.language === 'ar').text).toContain('نقوم بجمع');
  expect(chromeFolders().length).toBeLessThanOrEqual(before);
}, 120000);

test('an Arabic link text is recognised', async () => {
  const result = await read('/arabic-link');
  expect(result.policies).toHaveLength(1);
  expect(result.policies[0].language).toBe('ar');
}, 120000);

test('other-language links that are not about privacy are not opened', async () => {
  const result = await read('/alt-noise');
  expect(result.policies.map((p) => p.url)).toEqual([`${SITE}/privacy-noise`]);
  expect(result.opened).toBe(1);
  expect(site.hits).not.toContain('/ar/home');
  expect(site.hits).not.toContain('/other-site-home');
}, 120000);

test('on a policy page, edit, talk and login links with "privacy" in the address are not followed', async () => {
  const result = await read('/junk-entry');
  expect(result.policies.map((p) => p.url)).toEqual([`${SITE}/junk-policy`]);
  expect(result.opened).toBe(1);
  expect(site.hits.some((hit) => /action=edit|junk-policy-talk|login/.test(hit))).toBe(false);
}, 120000);

test('on a policy page, a link with the name of a language is followed', async () => {
  const result = await read('/lang-entry');
  expect(result.policies.map((p) => p.language).sort()).toEqual(['ar', 'en']);
}, 120000);

test('a sign-in style address is never opened, even from the pasted page', async () => {
  const result = await read('/login-entry');
  expect(result).toMatchObject({ ok: true, linkOnPage: true, policies: [], skipped: 1 });
  expect(site.hits.some((hit) => /login-privacy/.test(hit))).toBe(false);
}, 120000);

test('a page with an English policy only gives one policy', async () => {
  const result = await read('/only-en');
  expect(result.policies.map((p) => p.language)).toEqual(['en']);
}, 120000);

test('no policy link: linkOnPage is false and nothing is opened', async () => {
  const result = await read('/nolink');
  expect(result).toMatchObject({ ok: true, linkOnPage: false, inFooter: false, opened: 0, policies: [] });
}, 120000);

test('a link at the top of the page is a link, but not in the footer', async () => {
  const result = await read('/top-link');
  expect(result).toMatchObject({ linkOnPage: true, inFooter: false });
  expect(result.policies).toHaveLength(1);
}, 120000);

test('a page with too little text is not a policy', async () => {
  const result = await read('/short-link');
  expect(result).toMatchObject({ ok: true, linkOnPage: true, policies: [], skipped: 1 });
}, 120000);

test('a dead link and a refused address are skipped, and nothing crashes', async () => {
  for (const path of ['/dead-link', '/blocked-link']) {
    // eslint-disable-next-line no-await-in-loop
    const result = await read(path);
    expect(result).toMatchObject({ ok: true, linkOnPage: true, policies: [], skipped: 1 });
  }
}, 180000);

test('the number of opened pages is limited', async () => {
  const result = await read('/loop-a', { settings: { maxOpened: 3 } });
  expect(result.opened).toBeLessThanOrEqual(3);
  expect(result.candidates).toBeLessThanOrEqual(POLICY.maxCandidates);
}, 180000);

test('the text of a policy is cut at the maximum length', async () => {
  const result = await read('/privacy-solo', { settings: { maxChars: 500 } });
  const result2 = await read('/top-link', { settings: { maxChars: 500 } });
  expect(result2.policies[0].text.length).toBeLessThanOrEqual(500);
  expect(result2.policies[0].truncated).toBe(true);
  expect(result.ok).toBe(true);
}, 180000);

test('a failing browser gives the safe message, and never throws', async () => {
  const result = await readPolicies(new URL(`${SITE}/both`), { withPage: async () => { throw new Error('secret detail'); } });
  expect(result).toEqual({ ok: false, reason: 'error', message: 'The privacy policy could not be looked for.' });
});

test('an address that is not allowed is refused with the normal message', async () => {
  const result = await readPolicies(new URL('http://127.0.0.1:9/'), { pageOptions: { totalTimeoutMs: 30000 } });
  expect(result.ok).toBe(false);
  expect(result.message).toMatch(/not allowed|could not/i);
}, 90000);