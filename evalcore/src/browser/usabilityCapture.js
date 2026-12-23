// takes the screenshots and collects the facts that the usability check (criteria A6 to A10) needs.
//
// It opens the page in the safe browser (see pageLoader.js), and then:
//   1. takes THREE pictures: the first screen on a desktop, the whole page on a desktop (cut at a maximum height), and the
//      first screen on a phone;
//   2. counts facts in the page itself: forms and their fields, sliders (carousels) and their pause controls, navigation,
//      buttons. These facts do two things: they say if A8 (forms) and A9 (sliders) apply to the page at all, and they are
//      given to the AI as reliable numbers next to the pictures.
// The page is only read and photographed. Nothing is clicked, typed or sent. The result holds numbers and pictures only: no
// text of the page is copied into it, so a page cannot give instructions to the AI through the facts.
const { UserError } = require('../services/errors');

const CAPTURE = {
  desktop: { width: 1366, height: 768 },
  mobile: { width: 390, height: 844 },
  fullPageMaxHeight: 2800, // the picture of the whole page is cut at this height (pixels)
  qualities: [70, 50, 35], // the picture is made again with a lower quality if it is too big
  maxImageBytes: 1500 * 1000,
  settleMs: 400, // after a change of the screen size, the page gets this time to adjust
  maxElements: 3000, // the most elements that the fact script looks at
  totalTimeoutMs: 90 * 1000,
};

const MESSAGES = {
  error: 'The screenshots of this page could not be taken.',
  empty: 'The page did not show any content, so it could not be judged.',
};

// ---------------------------------------------------------------------------------------------------------------
// The script that runs INSIDE the page. It only reads. It must not use anything from this file (it is sent to the browser as
// text). It returns numbers and yes/no values, never text of the page.
// ---------------------------------------------------------------------------------------------------------------
function collectFacts(cfg) {
  const visible = (element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 2 || rect.height < 2) return false;
    const style = window.getComputedStyle(element);
    return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
  };
  const all = Array.from(document.querySelectorAll('*')).slice(0, cfg.maxElements);
  const textOf = (element) => `${element.getAttribute('aria-label') || ''} ${element.getAttribute('title') || ''} ${element.textContent || ''}`.slice(0, 200);
  const hasLabel = (field) => {
    if (field.getAttribute('aria-label') || field.getAttribute('aria-labelledby')) return true;
    if (field.id && document.querySelector(`label[for="${CSS.escape(field.id)}"]`)) return true;
    return Boolean(field.closest('label'));
  };

  // Forms: the fields that a visitor can fill in.
  const fieldNodes = Array.from(document.querySelectorAll('input, textarea, select')).filter((field) => {
    const type = (field.getAttribute('type') || 'text').toLowerCase();
    return !['hidden', 'submit', 'button', 'reset', 'image'].includes(type) && visible(field);
  });
  const forms = Array.from(document.forms).filter((form) => visible(form) && form.querySelectorAll('input, textarea, select').length > 0);
  const submits = Array.from(document.querySelectorAll('button[type="submit"], input[type="submit"], form button:not([type])')).filter(visible);
  const typed = fieldNodes.filter((field) => ['email', 'tel', 'number', 'date', 'url', 'time', 'datetime-local'].includes((field.getAttribute('type') || '').toLowerCase()));
  const formFacts = {
    count: forms.length,
    fields: fieldNodes.length,
    labelled: fieldNodes.filter(hasLabel).length,
    required: fieldNodes.filter((field) => field.required || field.getAttribute('aria-required') === 'true').length,
    typed: typed.length,
    withAutocomplete: fieldNodes.filter((field) => field.getAttribute('autocomplete')).length,
    withPattern: fieldNodes.filter((field) => field.getAttribute('pattern') || field.getAttribute('maxlength') || field.getAttribute('min') || field.getAttribute('max')).length,
    submitButtons: submits.length,
    hasDateField: fieldNodes.some((field) => ['date', 'datetime-local', 'time'].includes((field.getAttribute('type') || '').toLowerCase())),
  };

  // Sliders (carousels): the outermost elements that look like one.
  const SLIDER_SELECTOR = '[aria-roledescription="carousel"], [data-ride="carousel"], [data-bs-ride], .carousel, .swiper, .slick-slider, .owl-carousel, .splide, .glide, [class*="slider"], [class*="carousel"]';
  const candidates = Array.from(document.querySelectorAll(SLIDER_SELECTOR)).filter(visible).filter((element) => {
    const rect = element.getBoundingClientRect();
    if (rect.width < 150 || rect.height < 80) return false;
    const slides = element.querySelectorAll('[class*="slide"], [class*="item"], [role="group"], [aria-roledescription="slide"]');
    return element.getAttribute('aria-roledescription') === 'carousel' || slides.length >= 2;
  });
  const outer = candidates.filter((element) => !candidates.some((other) => other !== element && other.contains(element))).slice(0, 10);
  const PAUSE = /pause|stop|play|autoplay|rotation/i;
  const controlsOf = (element) => {
    const area = element.parentElement || element;
    return Array.from(area.querySelectorAll('button, a, [role="button"]')).filter((control) => PAUSE.test(`${control.getAttribute('aria-label') || ''} ${control.getAttribute('title') || ''} ${control.className && control.className.toString ? control.className.toString() : ''} ${(control.textContent || '').slice(0, 40)}`));
  };
  const autoplays = (element) => Array.from(element.attributes).concat(Array.from(element.parentElement ? element.parentElement.attributes : [])).some((attribute) => /autoplay|data-ride|data-bs-ride|data-interval|data-slick|data-swiper/i.test(`${attribute.name}=${attribute.value}`) && !/false/i.test(attribute.value));
  const sliderFacts = {
    count: outer.length,
    withPauseControl: outer.filter((element) => controlsOf(element).length > 0).length,
    withAutoplayHint: outer.filter(autoplays).length,
    withArrows: outer.filter((element) => (element.parentElement || element).querySelectorAll('[class*="prev"], [class*="next"], [aria-label*="rev"], [aria-label*="ext"]').length > 0).length,
    withDots: outer.filter((element) => (element.parentElement || element).querySelectorAll('[class*="dot"], [class*="pagination"], [class*="bullet"], [role="tablist"]').length > 0).length,
  };

  // Navigation and buttons.
  const navs = Array.from(document.querySelectorAll('nav, [role="navigation"]')).filter(visible);
  const links = Array.from(document.querySelectorAll('a[href]')).filter(visible);
  const buttonLike = Array.from(document.querySelectorAll('button, [role="button"], a[class*="btn"], a[class*="button"], a[class*="cta"], input[type="submit"]')).filter(visible);
  const inFirstScreen = (element) => element.getBoundingClientRect().top < window.innerHeight && element.getBoundingClientRect().bottom > 0;
  const GENERIC = /^(click here|here|submit|more|read more|learn more|go|ok|send)$/i;
  const navFacts = {
    navElements: navs.length,
    links: links.length,
    currentMarked: document.querySelectorAll('[aria-current]:not([aria-current="false"]), .active, .current, [class*="current-menu"]').length,
    buttons: buttonLike.length,
    buttonsInFirstScreen: buttonLike.filter(inFirstScreen).length,
    genericButtons: buttonLike.filter((element) => GENERIC.test((textOf(element) || '').trim().replace(/\s+/g, ' '))).length,
    h1: document.querySelectorAll('h1').length,
    h2: document.querySelectorAll('h2').length,
    images: document.images.length,
    loadingIndicators: document.querySelectorAll('[role="progressbar"], [aria-busy="true"], progress').length,
    liveRegions: document.querySelectorAll('[aria-live], [role="status"], [role="alert"]').length,
  };

  const text = (document.body && document.body.innerText) || '';
  return {
    forms: formFacts,
    sliders: sliderFacts,
    navigation: navFacts,
    page: { width: Math.max(document.documentElement.scrollWidth, window.innerWidth), height: Math.max(document.documentElement.scrollHeight, window.innerHeight), textLength: text.trim().length, elements: all.length },
  };
}

// A picture as base64 text. If it is too big, it is made again with a lower quality.
async function takePicture(page, label, description, shotOptions, settings) {
  for (const quality of settings.qualities) {
    // eslint-disable-next-line no-await-in-loop
    const data = await page.screenshot({ ...shotOptions, type: 'jpeg', quality, encoding: 'base64' });
    const bytes = Math.floor((data.length * 3) / 4);
    if (bytes <= settings.maxImageBytes || quality === settings.qualities[settings.qualities.length - 1]) {
      return bytes > settings.maxImageBytes ? null : { label, description, mimeType: 'image/jpeg', data, bytes, quality };
    }
  }
  return null;
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Takes the pictures and the facts from a page that is already loaded (the work of withSafePage).
async function capturePage(page, settings = CAPTURE) {
  await page.setViewport({ width: settings.desktop.width, height: settings.desktop.height, deviceScaleFactor: 1 });
  await wait(settings.settleMs);
  const facts = await page.evaluate(collectFacts, { maxElements: settings.maxElements });
  if (!facts || !facts.page || facts.page.textLength === 0) return { ok: false, reason: 'empty', message: MESSAGES.empty };

  const images = [];
  const add = (picture) => { if (picture) images.push(picture); };
  add(await takePicture(page, 'desktop-first-screen', 'The first screen on a desktop (1366 x 768).', { clip: { x: 0, y: 0, width: settings.desktop.width, height: settings.desktop.height } }, settings));
  const fullHeight = Math.min(Math.max(facts.page.height, settings.desktop.height), settings.fullPageMaxHeight);
  add(await takePicture(page, 'desktop-full-page', `The whole page on a desktop${facts.page.height > fullHeight ? ' (cut after the first part)' : ''}.`, { captureBeyondViewport: true, clip: { x: 0, y: 0, width: settings.desktop.width, height: fullHeight } }, settings));

  await page.setViewport({ width: settings.mobile.width, height: settings.mobile.height, deviceScaleFactor: 1, isMobile: true, hasTouch: true });
  await wait(settings.settleMs);
  add(await takePicture(page, 'mobile-first-screen', 'The first screen on a phone (390 x 844).', { clip: { x: 0, y: 0, width: settings.mobile.width, height: settings.mobile.height } }, settings));

  if (images.length === 0) return { ok: false, reason: 'error', message: MESSAGES.error };
  return { ok: true, images, facts: { ...facts, truncated: facts.page.height > fullHeight } };
}

const defaultWithPage = (...args) => require('./pageLoader').withSafePage(...args);

// Opens the address and takes the pictures. Returns { ok: true, finalUrl, images, facts } or { ok: false, reason, message }.
// options.withPage / options.pageOptions are only for the tests. It never throws.
async function captureUsability(address, options = {}) {
  const settings = { ...CAPTURE, ...(options.settings || {}) };
  const withPage = options.withPage || defaultWithPage;
  try {
    const outcome = await withPage(address, async ({ page, finalUrl }) => {
      const captured = await capturePage(page, settings);
      return captured.ok ? { ...captured, finalUrl } : captured;
    }, { totalTimeoutMs: settings.totalTimeoutMs, ...(options.pageOptions || {}) });
    return outcome && typeof outcome === 'object' ? outcome : { ok: false, reason: 'error', message: MESSAGES.error };
  } catch (err) {
    return { ok: false, reason: 'error', message: err instanceof UserError ? err.message : MESSAGES.error };
  }
}

module.exports = { captureUsability, capturePage, collectFacts, CAPTURE, MESSAGES };
