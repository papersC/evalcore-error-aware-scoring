//  finds the privacy policy of a website and reads its text, for criterion A20.
//
// From the pasted page it takes the links that look like a privacy policy (English or Arabic words in the link text or in the
// address). It opens at most a few of them in the SAME safe browser (same proxy, same rules as every other page, see pageLoader.js),
// reads the visible text, and works out the language of each text from its letters. A policy page may point to the same policy
// in the other language (a "hreflang" link, or a link named "Arabic" or "العربية"), and that link is followed too. It stops when an
// English and an Arabic policy are found.
//
// It only reads. Nothing is clicked, typed or sent. It returns the text of the policies (cut to a maximum), which the AI check
// reads next (policyMeasures.js).
const { UserError } = require('../services/errors');
const { BLOCKED_HEADER } = require('./safeProxy');

const POLICY = {
  maxCandidates: 8, // the most addresses that are looked at
  maxOpened: 5, // the most pages that are opened (besides the pasted page)
  maxLinks: 60, // the most links read from one page
  maxChars: 60000, // the text of a policy is cut at this length (a long policy has its last sections near the end)
  minChars: 400, // a page with less text is not a policy
  openTimeoutMs: 20 * 1000,
  totalTimeoutMs: 120 * 1000,
  arabicShare: 0.4, // from this share of Arabic letters, the text is Arabic
  englishShare: 0.6, // from this share of Latin letters, the text is English
};

const SKIPPED_ADDRESS = /log[-_ ]?(in|out)|sign[-_ ]?(in|up|out)|userlogin|token|password|session/i;

const MESSAGES = {
  error: 'The privacy policy could not be looked for.',
};

// ---------------------------------------------------------------------------------------------------------------
// Runs INSIDE the page. It only reads. It must not use anything from this file (it is sent to the browser as text).
// ---------------------------------------------------------------------------------------------------------------
function collectPolicyLinks(cfg) {
  const EN = /privacy|data[\s_-]*protection|personal[\s_-]*data/i;
  const AR = /خصوصي|حماية\s*البيانات|البيانات\s*الشخصية/;
  const LANGUAGE_TEXT = /^(ar|arabic|العربية|عربي|عربى|en|english)$/i;
  const LANGUAGE_HREF = /(^|[/=?&._-])(ar|ara|arabic|en|eng|english)([/=?&._-]|$)/i;
  const decode = (value) => { try { return decodeURIComponent(value); } catch (err) { return value; } };
  const out = [];
  const seen = new Set();
  const add = (href, footer, alternate) => {
    let url;
    try { url = new URL(href, document.baseURI); } catch (err) { return; }
    if (!/^https?:$/.test(url.protocol)) return;
    url.hash = '';
    if (seen.has(url.href)) return;
    seen.add(url.href);
    out.push({ href: url.href, footer, alternate });
  };
  const links = Array.from(document.querySelectorAll('a[href]')).slice(0, cfg.maxLinks * 20);
  const height = Math.max(document.documentElement.scrollHeight, 1);
  for (const link of links) {
    const text = `${link.textContent || ''} ${link.getAttribute('aria-label') || ''} ${link.getAttribute('title') || ''}`.slice(0, 200);
    const href = decode(link.getAttribute('href') || '');
    if (!(EN.test(text) || AR.test(text) || EN.test(href) || AR.test(href))) continue;
    // On a policy page, only the same policy in another language is wanted. The other links with "privacy" in the address (edit,
    // history, talk, login, other policies) are not followed.
    if (cfg.fromPolicy && !(link.hasAttribute('hreflang') || LANGUAGE_TEXT.test(text.trim()) || LANGUAGE_HREF.test(href))) continue;
    const top = link.getBoundingClientRect().top + window.scrollY;
    const footer = Boolean(link.closest('footer, [role="contentinfo"], [class*="footer"], [id*="footer"]')) || top > height * 0.75;
    add(link.href, footer, false);
    if (out.length >= cfg.maxLinks) break;
  }
  // The same page in another language. Only links that are about privacy count: the "other language" links of a page may lead to
  // other websites or other pages (for example a list of all languages of the website).
  for (const link of Array.from(document.querySelectorAll('link[rel~="alternate"][hreflang], a[hreflang]')).slice(0, 20)) {
    const target = link.getAttribute('href');
    if (target && (EN.test(decode(target)) || AR.test(decode(target)))) add(target, false, true);
  }
  return out;
}

// The visible text of the page (the main part if there is one) and the language marked by the page.
function readPolicyText(cfg) {
  const longest = (nodes) => nodes.map((node) => node.innerText || '').sort((a, b) => b.length - a.length)[0] || '';
  const main = longest(Array.from(document.querySelectorAll('main, [role="main"], article')));
  const body = (document.body && document.body.innerText) || '';
  const text = (main.trim().length >= 400 ? main : body).replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { text: text.slice(0, cfg.maxChars), chars: text.length, lang: (document.documentElement.getAttribute('lang') || '').slice(0, 10).toLowerCase() };
}

// ---------------------------------------------------------------------------------------------------------------

// The language of a text from its letters: 'ar', 'en' or 'other'.
function classifyLanguage(text, settings = POLICY) {
  const arabic = (String(text).match(/[\u0600-\u06FF]/g) || []).length;
  const latin = (String(text).match(/[A-Za-z]/g) || []).length;
  const total = arabic + latin;
  if (total < 50) return 'other';
  if (arabic / total >= settings.arabicShare) return 'ar';
  if (latin / total >= settings.englishShare) return 'en';
  return 'other';
}

// Opens one address in a new tab. Returns { url, text, chars, language } or { skipped: reason }.
async function openOne(newPage, href, settings) {
  // Only plain web addresses. The safe proxy of the browser then applies all the other rules (private addresses, ports, redirects).
  let address;
  try { address = new URL(href); } catch (err) { return { skipped: 'address' }; }
  if (!/^https?:$/.test(address.protocol) || address.username || address.password) return { skipped: 'address' };
  // Sign-in and similar pages are never opened (their addresses can hold secrets, and they are not policies).
  if (SKIPPED_ADDRESS.test(`${address.pathname}${address.search}`)) return { skipped: 'address' };
  let tab;
  try {
    tab = await newPage();
    const response = await tab.goto(address.href, { waitUntil: 'load', timeout: settings.openTimeoutMs });
    if (!response || response.status() >= 400) return { skipped: 'error' };
    if (response.headers()[BLOCKED_HEADER]) return { skipped: 'blocked' };
    await tab.waitForNetworkIdle({ idleTime: 400, timeout: 3000 }).catch(() => {});
    const read = await tab.evaluate(readPolicyText, { maxChars: settings.maxChars });
    const links = await tab.evaluate(collectPolicyLinks, { maxLinks: settings.maxLinks, fromPolicy: true });
    return { url: tab.url(), ...read, language: classifyLanguage(read.text, settings), links };
  } catch (err) {
    return { skipped: 'error' };
  } finally {
    if (tab) await tab.close().catch(() => {});
  }
}

const defaultWithPage = (...args) => require('./pageLoader').withSafePage(...args);

// Looks for the privacy policy of the pasted page. Returns
//   { ok: true, finalUrl, linkOnPage, inFooter, candidates, opened, skipped, policies: [{ url, language, chars, truncated, text }] }
//   or { ok: false, reason, message }.
// options.withPage / options.pageOptions / options.settings are only for the tests. It never throws.
async function readPolicies(address, options = {}) {
  const settings = { ...POLICY, ...(options.settings || {}) };
  const withPage = options.withPage || defaultWithPage;
  try {
    return await withPage(address, async ({ page, finalUrl, newPage }) => {
      const first = await page.evaluate(collectPolicyLinks, { maxLinks: settings.maxLinks });
      const policyLinks = first.filter((link) => !link.alternate);
      const queue = [...policyLinks.filter((link) => link.footer), ...policyLinks.filter((link) => !link.footer), ...first.filter((link) => link.alternate)].map((link) => link.href);
      const seen = new Set([new URL(finalUrl).href.replace(/#.*$/, '')]);
      const policies = [];
      let opened = 0;
      let skipped = 0;
      const have = (language) => policies.some((policy) => policy.language === language);
      const queued = new Set(queue);
      while (queue.length > 0 && opened < settings.maxOpened && !(have('en') && have('ar'))) {
        const href = queue.shift();
        if (seen.has(href)) continue;
        seen.add(href);
        opened += 1;
        // eslint-disable-next-line no-await-in-loop
        const page2 = await openOne(newPage, href, settings);
        if (page2.skipped || page2.chars < settings.minChars || page2.language === 'other') {
          skipped += 1;
          continue;
        }
        if (policies.some((policy) => policy.url === page2.url)) continue;
        policies.push({ url: page2.url, language: page2.language, chars: page2.chars, truncated: page2.chars > page2.text.length, text: page2.text });
        // A policy page may point to the same policy in the other language.
        for (const link of page2.links) {
          if (queued.size < settings.maxCandidates && !queued.has(link.href)) {
            queued.add(link.href);
            queue.push(link.href);
          }
        }
      }
      return { ok: true, finalUrl, linkOnPage: policyLinks.length > 0, inFooter: policyLinks.some((link) => link.footer), candidates: queued.size, opened, skipped, policies };
    }, { totalTimeoutMs: settings.totalTimeoutMs, ...(options.pageOptions || {}) });
  } catch (err) {
    return { ok: false, reason: 'error', message: err instanceof UserError ? err.message : MESSAGES.error };
  }
}

module.exports = { SKIPPED_ADDRESS, readPolicies, classifyLanguage, collectPolicyLinks, readPolicyText, POLICY, MESSAGES };