// reads the text of the page and checks the language and the direction of the
// text blocks, for criterion A4. axe-core checks only the lang attribute of the page and of
// single elements. It does not look at the text itself, so this scan adds two checks:
//
//   Arabic text:  1. is it in the scope of an Arabic-script language (lang="ar", "fa", "ur"...)?
//                 2. is it shown from right to left?
//   Latin text:   3. is it NOT marked as an Arabic-script language? (a page with lang="ar"
//                 and English text is wrong, and so is a French sentence inside an Arabic page
//                 without lang="fr")
//
// The scan only reads the page. It does not change anything on it.
// Use it inside withSafePage(), for example after the axe-core test:
//   await withSafePage(url, async ({ page }) => scanLanguage(page));
const { UserError } = require('../services/errors');

const LIMITS = {
  maxTextNodes: 20000, // the most text nodes that are read
  maxExamples: 10, // the most examples kept for each problem
  minArabicLetters: 2, // a block needs this many Arabic letters to count as Arabic text
  minLatinLetters: 6, // a block needs this many Latin letters to count as Latin text
  minLatinWords: 2, // and this many Latin words: one word alone is most often a name or a technical term (for example "reCAPTCHA"), which WCAG 3.1.2 does not ask to be marked
};

// This function runs INSIDE the page. It must not use anything from outside.
function readLanguage(config) {
  const ARABIC_SCRIPT_LANGUAGES = ['ar', 'fa', 'ur', 'ps', 'sd', 'ug', 'ckb'];
  const SKIP = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'TEXTAREA', 'OPTION', 'HEAD', 'TITLE', 'META', 'LINK', 'SVG']);
  const arabicLetter = /\p{Script=Arabic}/u;
  const latinLetter = /\p{Script=Latin}/u;
  const anyLetter = /\p{L}/u;

  const describe = (el, extra) => {
    const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 80);
    let html = '';
    try {
      html = el.cloneNode(false).outerHTML.slice(0, 200);
    } catch (error) {
      html = '';
    }
    const path = [];
    let node = el;
    for (let depth = 0; node && node.nodeType === 1 && depth < 4; depth += 1) {
      let part = node.tagName.toLowerCase();
      if (node.id) {
        part += `#${CSS.escape(node.id)}`;
        path.unshift(part);
        break;
      }
      const parent = node.parentElement;
      if (parent) {
        const same = [...parent.children].filter((child) => child.tagName === node.tagName);
        if (same.length > 1) part += `:nth-of-type(${same.indexOf(node) + 1})`;
      }
      path.unshift(part);
      node = parent;
    }
    return { tag: el.tagName.toLowerCase(), text, selector: path.join(' > ').slice(0, 300), html, ...extra };
  };

  // The language that applies to an element: the nearest lang attribute, also through shadow trees.
  const effectiveLang = (el) => {
    let node = el;
    for (let depth = 0; node && depth < 200; depth += 1) {
      if (node.nodeType === 1 && node.hasAttribute('lang')) return node.getAttribute('lang').trim();
      node = node.parentElement || (node.getRootNode && node.getRootNode().host) || null;
    }
    return '';
  };
  const primary = (lang) => lang.toLowerCase().split(/[-_]/)[0];

  const isVisible = (el) => {
    try {
      if (typeof el.checkVisibility === 'function') return el.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
    } catch (error) {
      // Older browsers: the size check below is used.
    }
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };

  // The letters of the text that belongs to each element itself (not to its children).
  const blocks = new Map();
  let nodesRead = 0;
  let truncated = false;
  const roots = [document.body || document.documentElement];
  while (roots.length > 0) {
    const root = roots.pop();
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === 1) {
        if (node.shadowRoot) roots.push(node.shadowRoot);
        continue;
      }
      nodesRead += 1;
      if (nodesRead > config.maxTextNodes) {
        truncated = true;
        break;
      }
      const el = node.parentElement;
      if (!el || SKIP.has(el.tagName.toUpperCase())) continue;
      let arabic = 0;
      let latin = 0;
      const latinWords = (node.data.match(/\p{Script=Latin}+/gu) || []).length;
      for (const char of node.data) {
        if (!anyLetter.test(char)) continue;
        if (arabicLetter.test(char)) arabic += 1;
        else if (latinLetter.test(char)) latin += 1;
      }
      if (arabic + latin === 0) continue;
      const entry = blocks.get(el) || { arabic: 0, latin: 0, latinWords: 0 };
      entry.arabic += arabic;
      entry.latin += latin;
      entry.latinWords += latinWords;
      blocks.set(el, entry);
    }
    if (truncated) break;
  }

  const result = {
    truncated,
    arabic: { blocks: 0, language: { checked: 0, failed: 0 }, direction: { checked: 0, failed: 0 }, languageExamples: [], directionExamples: [] },
    latin: { blocks: 0, language: { checked: 0, failed: 0 }, languageExamples: [] },
  };
  const keep = (list, el, extra) => {
    if (list.length < config.maxExamples) list.push(describe(el, extra));
  };

  for (const [el, letters] of blocks) {
    if (SKIP.has(el.tagName.toUpperCase()) || !isVisible(el)) continue;
    const lang = effectiveLang(el);
    const inArabicLanguage = ARABIC_SCRIPT_LANGUAGES.includes(primary(lang));

    if (letters.arabic >= config.minArabicLetters && letters.arabic >= letters.latin) {
      const section = result.arabic;
      section.blocks += 1;
      // A page without any lang attribute is already reported by axe-core, so it is not counted twice.
      if (lang !== '') {
        section.language.checked += 1;
        if (!inArabicLanguage) {
          section.language.failed += 1;
          keep(section.languageExamples, el, { lang });
        }
      }
      const style = getComputedStyle(el);
      section.direction.checked += 1;
      // "unicode-bidi: plaintext" lets the browser choose the direction from the text.
      if (style.direction !== 'rtl' && style.unicodeBidi !== 'plaintext') {
        section.direction.failed += 1;
        keep(section.directionExamples, el, { direction: style.direction });
      }
    } else if (letters.latin >= config.minLatinLetters && letters.latinWords >= config.minLatinWords && letters.latin > letters.arabic) {
      const section = result.latin;
      section.blocks += 1;
      if (lang !== '') {
        section.language.checked += 1;
        if (inArabicLanguage) {
          section.language.failed += 1;
          keep(section.languageExamples, el, { lang });
        }
      }
    }
  }
  return result;
}

async function scanLanguage(page, options = {}) {
  const config = { ...LIMITS, ...(options.limits || {}) };
  try {
    return await page.evaluate(readLanguage, config);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError('The language check could not run on this page.');
  }
}

module.exports = { scanLanguage, LIMITS };