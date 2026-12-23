// A scan evaluates a website, not only one page. This file finds the other pages that are evaluated with the submitted page:
// up to four more pages of the same website, taken from the links of the page (the menu and the footer first).
//
// Every page that is chosen goes through the same safety checks as the submitted page: the address format, the check that the
// address is public (SSRF guard) and every redirect (redirectChecker.js). A page that cannot be used is not hidden: it is listed with
// the reason, so the report and the status page can say which pages could not be evaluated.
//
// Nothing here throws to the caller: when the links of the page cannot be read, the scan simply continues with the submitted page.
const { validateUrlFormat } = require('./urlValidator');
const { followRedirects, defaultRequest } = require('./redirectChecker');
const { UserError } = require('./errors');

const DISCOVERY = {
  maxExtraPages: 4, // the submitted page plus four more = five pages in total
  maxCandidates: 12, // the most addresses that are tried, to find four that work
  maxLinksRead: 400, // the most links read from the page
  maxSkippedShown: 5, // the most "could not be opened" pages that are listed
  readTimeoutMs: 60 * 1000, // the most time to open the page in the browser and read its links
};

// Files that are not web pages are never chosen.
const NOT_A_PAGE = /\.(pdf|docx?|xlsx?|pptx?|zip|rar|7z|gz|tar|jpe?g|png|gif|webp|svg|ico|bmp|mp3|mp4|avi|mov|wav|css|js|json|xml|txt|csv|apk|exe|dmg)$/i;

// Pages that most websites have and that say a lot about the website. Higher is chosen earlier.
const KEYWORDS = [
  { pattern: /contact|اتصل|تواصل/i, weight: 50 },
  { pattern: /service|خدمات|خدمة/i, weight: 45 },
  { pattern: /privacy|policy|سياسة|خصوصية/i, weight: 40 },
  { pattern: /about|من-نحن|عن/i, weight: 35 },
  { pattern: /product|shop|store|منتج/i, weight: 25 },
  { pattern: /faq|help|support|مساعدة/i, weight: 20 },
  { pattern: /news|blog|article|أخبار/i, weight: 10 },
];
// Pages that are not useful to evaluate (they need a login, or they only do something).
const AVOID = /logout|log-out|signout|sign-out|login|log-in|signin|sign-in|register|cart|checkout|basket|download|print|search|\?s=/i;
const AREA_WEIGHT = { nav: 30, footer: 20, other: 0 };

// The same website means the same host name, with or without "www.".
function siteKey(url) {
  return url.hostname.toLowerCase().replace(/^www\./, '');
}

// The key that makes two addresses of the same page equal: no #fragment, no trailing slash.
function pageKey(url) {
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return `${siteKey(url)}${path}${url.search}`;
}

// Runs inside the browser page: reads the links and says where on the page each one is.
// (It is a function that is turned into text and sent to Chrome, so it uses nothing from this file.)
function readLinksInPage(maxLinks) {
  const places = [];
  const areaOf = (link) => {
    if (link.closest('nav, header, [role="navigation"]')) return 'nav';
    if (link.closest('footer, [role="contentinfo"]')) return 'footer';
    return 'other';
  };
  const links = document.querySelectorAll('a[href]');
  for (let i = 0; i < links.length && places.length < maxLinks; i += 1) {
    places.push({ href: links[i].getAttribute('href'), text: (links[i].textContent || '').trim().slice(0, 80), area: areaOf(links[i]) });
  }
  return places;
}

// Chooses the addresses to try, best first. Input: the links of the submitted page.
// Only normal web pages of the same website are kept, once each; the submitted page itself is left out.
function pickCandidates(links, { startUrl, finalUrl, max = DISCOVERY.maxCandidates } = {}) {
  const base = finalUrl;
  const own = new Set([pageKey(startUrl), pageKey(finalUrl)]);
  const seen = new Set(own);
  const found = [];
  (Array.isArray(links) ? links : []).forEach((link, index) => {
    if (!link || typeof link.href !== 'string') return;
    const href = link.href.trim();
    if (href === '' || href.startsWith('#') || /^(mailto|tel|javascript|sms|data):/i.test(href)) return;
    let url;
    try {
      url = new URL(href, base);
    } catch (err) {
      return;
    }
    const format = validateUrlFormat(url.href);
    if (!format.ok) return;
    url = format.url;
    url.hash = '';
    if (siteKey(url) !== siteKey(base)) return;
    if (NOT_A_PAGE.test(url.pathname)) return;
    const key = pageKey(url);
    if (seen.has(key)) return;
    seen.add(key);
    let path = url.pathname;
    try {
      path = decodeURIComponent(path);
    } catch (err) {
      // a path that is not valid text is used as it is
    }
    const text = `${path} ${link.text || ''}`;
    let weight = AREA_WEIGHT[link.area] ?? 0;
    const keyword = KEYWORDS.find((entry) => entry.pattern.test(text));
    if (keyword) weight += keyword.weight;
    if (AVOID.test(url.href)) weight -= 100;
    // A shorter path is nearer to the top of the website, so it says more about the whole website.
    weight -= url.pathname.split('/').filter(Boolean).length;
    found.push({ url, weight, index });
  });
  return found
    .filter((entry) => entry.weight > -50)
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .slice(0, max)
    .map((entry) => entry.url);
}

// The reason shown to the user when a page cannot be used. Only safe, short texts.
function reasonFrom(err) {
  return err instanceof UserError ? err.message : 'The page could not be reached.';
}

// Finds the other pages of the website.
//   startUrl, finalUrl  the submitted page (URL objects that already passed the safety checks)
// Returns { pages: [URL, ...] (at most four), skipped: [{ url, reason }, ...], note }.
// The tests replace withPage, resolve and request, so they need no browser and no network.
async function discoverPages({ startUrl, finalUrl }, {
  withPage = (...args) => require('../browser/pageLoader').withSafePage(...args),
  resolve = followRedirects,
  request = defaultRequest,
  maxExtraPages = DISCOVERY.maxExtraPages,
} = {}) {
  let links;
  try {
    links = await withPage(finalUrl.href, async ({ page }) => page.evaluate(readLinksInPage, DISCOVERY.maxLinksRead), { totalTimeoutMs: DISCOVERY.readTimeoutMs });
  } catch (err) {
    return { pages: [], skipped: [], note: 'The links of the page could not be read, so only the submitted page was evaluated.' };
  }

  const candidates = pickCandidates(links, { startUrl, finalUrl });
  const used = new Set([pageKey(startUrl), pageKey(finalUrl)]);
  const pages = [];
  const skipped = [];
  for (const candidate of candidates) {
    if (pages.length >= maxExtraPages) break;
    try {
      // eslint-disable-next-line no-await-in-loop
      const reached = await resolve(candidate);
      if (siteKey(reached) !== siteKey(finalUrl)) {
        skipped.push({ url: candidate.href, reason: 'The page leads to another website.' });
        continue;
      }
      const key = pageKey(reached);
      if (used.has(key)) continue; // it leads to a page that is already evaluated
      // eslint-disable-next-line no-await-in-loop
      const answer = await request(reached);
      if (!answer || typeof answer.status !== 'number' || answer.status >= 400) {
        skipped.push({ url: candidate.href, reason: answer && answer.status ? `The page answered with an error (status ${answer.status}).` : 'The page did not answer.' });
        continue;
      }
      used.add(key);
      pages.push(reached);
    } catch (err) {
      skipped.push({ url: candidate.href, reason: reasonFrom(err) });
    }
  }
  const note = pages.length === 0 && skipped.length === 0 ? 'No other pages of the website were found in the links of the submitted page.' : null;
  return { pages, skipped: skipped.slice(0, DISCOVERY.maxSkippedShown), note };
}

module.exports = { discoverPages, pickCandidates, readLinksInPage, siteKey, pageKey, DISCOVERY };
