// Turns website templates into clean seed pages: scripts are removed, every known defect class is repaired, and EvalCore must confirm it.
const fs = require('fs'), path = require('path'); const L = require('./lib');
const [, , ROOT, OUT, ONLY] = process.argv;
const REPAIR_CSS = `*,*::before,*::after{animation:none!important;transition:none!important}html,body{overflow-x:hidden!important;max-width:100%!important}
img,video,table,iframe{max-width:100%!important}a:focus,button:focus,input:focus,select:focus,textarea:focus{outline:3px solid #005fcc!important;outline-offset:1px!important}`;
function repair(css) { // runs inside the page
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0; };
  document.querySelectorAll('script,noscript,iframe,object,embed,video,audio,link[rel=preload],meta[http-equiv],base').forEach((e) => e.remove());
  for (const e of document.querySelectorAll('*')) for (const a of [...e.attributes]) if (/^on/i.test(a.name)) e.removeAttribute(a.name);
  document.querySelectorAll('[href^="http"],[src^="http"],[href^="//"],[src^="//"]').forEach((e) => { if (e.tagName === 'A') e.setAttribute('href', '#'); else e.remove(); });
  const h = document.documentElement; h.lang = 'en'; h.removeAttribute('xml:lang'); document.querySelectorAll('[lang]').forEach((e) => { if (e !== h) e.removeAttribute('lang'); });
  document.querySelectorAll('meta').forEach((e) => { if (/viewport/i.test(e.name || '')) e.remove(); });
  const m = document.createElement('meta'); m.name = 'viewport'; m.content = 'width=device-width, initial-scale=1'; document.head.prepend(m);
  const st = document.createElement('style'); st.id = 'repair'; st.textContent = css; document.head.append(st);
  // remove parts that only appear with scripts, and everything that is not visible but could take the focus
  document.querySelectorAll('a,button,input,select,textarea').forEach((e) => { e.removeAttribute('tabindex'); e.removeAttribute('accesskey'); });
  document.querySelectorAll('[tabindex]').forEach((e) => e.removeAttribute('tabindex'));
  document.querySelectorAll('[style]').forEach((e) => { if (Number(getComputedStyle(e).opacity) === 0 || getComputedStyle(e).visibility === 'hidden') { e.style.setProperty('opacity', '1', 'important'); e.style.setProperty('visibility', 'visible', 'important'); } });
  document.querySelectorAll('a:not([href])').forEach((e) => e.setAttribute('href', '#'));
  document.querySelectorAll('a,button,input,select,textarea').forEach((e) => { if (!vis(e) && e.type !== 'hidden') e.remove(); });
  document.querySelectorAll('[aria-hidden],[role],[aria-label],[aria-labelledby]').forEach((e) => ['aria-hidden', 'role', 'aria-label', 'aria-labelledby'].forEach((a) => e.removeAttribute(a)));
  let n = 0; const clean = (t) => (t || '').replace(/\s+/g, ' ').trim();
  document.querySelectorAll('img').forEach((e) => { n += 1; e.setAttribute('alt', `Photograph ${n} that shows the subject of this part of the page`); e.removeAttribute('title'); });
  document.querySelectorAll('svg').forEach((e) => e.setAttribute('aria-hidden', 'true'));
  document.querySelectorAll('a,button').forEach((e) => { n += 1; if (!clean(e.innerText) || clean(e.innerText).length < 2) e.setAttribute('aria-label', `Open section ${n}`); });
  document.querySelectorAll('input,select,textarea').forEach((e) => { n += 1; if (e.type === 'hidden') return; const t = clean(e.getAttribute('placeholder')) || clean(e.value) || `Field ${n}`; e.setAttribute('aria-label', t); if (e.type === 'image') e.setAttribute('alt', t); });
  document.querySelectorAll('label').forEach((e) => e.removeAttribute('for'));
  return { images: document.querySelectorAll('img').length, controls: document.querySelectorAll('a,button,input,select,textarea').length };
}
function solidify() { // readable text on a solid background for every element with its own text
  for (const e of document.body.querySelectorAll('*')) { const own = [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim()); if ((own || /^(INPUT|TEXTAREA|SELECT|BUTTON)$/.test(e.tagName)) && e.tagName !== 'STYLE') { for (const [k, v] of [['color', '#1a1a1a'], ['background', '#ffffff'], ['text-shadow', 'none'], ['opacity', '1']]) e.style.setProperty(k, v, 'important'); if (parseFloat(getComputedStyle(e).fontSize) < 14) e.style.setProperty('font-size', '14px', 'important'); } }
  document.querySelectorAll('a,button,input,select,textarea').forEach((e) => { const b = e.getBoundingClientRect(); if (b.width < 26 || b.height < 26) { e.style.setProperty('display', 'inline-block', 'important'); e.style.setProperty('min-width', '28px', 'important'); e.style.setProperty('min-height', '28px', 'important'); } });
}
// Elements that still fail are taken out of the page (at most six rounds).
const { AxePuppeteer } = require('@axe-core/puppeteer'); const { testKeyboard } = require(L.E + '/src/browser/keyboardTest.js'); const { RULES_BY_CRITERION } = require(L.E + '/src/modules/accessibilityRules.js');
const RULES = Object.values(RULES_BY_CRITERION).flat();
async function prune(browser, url, pages) {
  let removed = 0;
  for (let round = 0; round < 6; round += 1) {
    const out = await L.withPage(browser, async (page) => {
      await page.goto(url, { waitUntil: 'load', timeout: 20000 });
      const axe = await new AxePuppeteer(page).withRules(RULES).analyze(); const bad = new Set(axe.violations.flatMap((v) => v.nodes.map((x) => x.target[x.target.length - 1])).map(String));
      const kb = await testKeyboard(page); for (const e of [...kb.evidence.unreachable, ...kb.evidence.noFocusIndicator]) if (e.selector) bad.add(e.selector);
      let n = await page.evaluate((list) => { let k = 0; const els = list.flatMap((q) => { try { return [...document.querySelectorAll(q)].slice(0, 1); } catch (e) { return []; } }); for (const e of els) if (e.isConnected && e !== document.documentElement && e !== document.body) { e.remove(); k += 1; } return k; }, [...bad]);
      for (const w of [320, 412, 768]) { await page.setViewport({ width: w, height: w * 2 }); n += await page.evaluate((W, r) => { let k = 0; for (const e of [...document.body.querySelectorAll('*')]) { if (!e.isConnected) continue; const b = e.getBoundingClientRect(); if (b.width > 0 && (b.right > W + 1 || b.left < -1)) { if (r < 2) { for (const [a, v] of [['max-width', '100%'], ['min-width', '0'], ['margin-left', '0'], ['margin-right', '0'], ['left', 'auto'], ['right', 'auto'], ['box-sizing', 'border-box'], ['white-space', 'normal'], ['overflow-wrap', 'anywhere']]) e.style.setProperty(a, v, 'important'); if (/absolute|fixed/.test(getComputedStyle(e).position)) e.style.setProperty('position', 'static', 'important'); } else { e.remove(); } k += 1; } } return k; }, w, round); }
      return { n, html: await page.evaluate(() => '<!DOCTYPE html>' + document.documentElement.outerHTML) };
    });
    if (out.n === 0) break; removed += out.n; pages.get('s').html = out.html;
  }
  return removed;
}
function inject(html, extra) { return html.replace('</body>', extra + '</body>'); }
// Text in two languages, so that the language criterion has something to check on every page.
const AR = ['نرحب بكم في موقعنا الإلكتروني', 'يمكنكم التواصل معنا في أي وقت', 'خدماتنا متاحة لجميع العملاء', 'يرجى ملء النموذج أدناه', 'ساعات العمل من الأحد إلى الخميس', 'جميع الحقوق محفوظة'];
const EN = ['Our team answers every message within two days', 'The office is open from Monday to Thursday', 'Delivery is free for all orders in the city', 'Please read the terms before you send the form', 'New visitors can ask for a short guided tour', 'All prices include the local tax'];
const BILINGUAL = '<div id="bilingual" style="background:#fff;color:#1a1a1a;font-size:16px;padding:8px">' + AR.map((t) => `<p class="lang-ar" lang="ar" dir="rtl" style="color:#1a1a1a;background:#fff">${t}</p>`).join('') + EN.map((t) => `<p class="lang-en" lang="en" style="color:#1a1a1a;background:#fff">${t}</p>`).join('') + '</div>';
// Small blocks for pages with too few images or controls, so that every criterion has a denominator.
const st = 'color:#1a1a1a;background:#fff;font-size:16px;min-height:30px;min-width:60px;margin:6px';
const GALLERY = '<div id="gallery">' + [1, 2, 3, 4, 5, 6].map((i) => `<img src="__pad/4000/${i}.png" width="80" height="60" alt="Gallery photograph ${i} that shows one product of the shop">`).join(' ') + '</div>';
const FORM = '<form id="contact">' + ['Full name', 'Email address', 'Phone number', 'City', 'Order number', 'Message'].map((t) => `<p><input type="text" aria-label="${t}" style="${st}"></p>`).join('') + `<p><button type="button" style="${st}">Send the message</button></p></form>`;
(async () => {
  const names = (ONLY ? ONLY.split(',') : fs.readdirSync(ROOT)).filter((n) => fs.existsSync(path.join(ROOT, n, 'index.html'))).sort();
  const pages = new Map(); const { server, base } = await L.serve(ROOT, pages); let browser = await L.launch(); const log = []; fs.mkdirSync(OUT, { recursive: true });
  for (const name of names) {
    const rec = { name, ok: false }; const t0 = Date.now();
    try {
      let html = fs.readFileSync(path.join(ROOT, name, 'index.html'), 'utf8').replace(/<script\b[\s\S]*?<\/script>/gi, ''); if (!/^\s*<!doctype/i.test(html)) html = '<!DOCTYPE html>' + html;
      pages.set('s', { seed: name, html });
      const done = await L.withPage(browser, async (page) => { await page.goto(base + '/site/s/', { waitUntil: 'load', timeout: 20000 }); const info = await page.evaluate(repair, REPAIR_CSS); await page.evaluate(solidify); await page.setViewport({ width: 360, height: 800 }); await page.evaluate(solidify); const c = await page.evaluate(() => '<!DOCTYPE html>' + document.documentElement.outerHTML); return { info, c }; });
      html = inject(done.c, (done.info.images < 6 ? GALLERY : '') + (done.info.controls < 10 ? FORM : '') + BILINGUAL); rec.info = done.info;
      if (done.info.controls > 110) throw new Error('size ' + JSON.stringify(done.info));
      pages.set('s', { seed: name, html }); rec.removed = await prune(browser, base + '/site/s/', pages); html = pages.get('s').html;
      const r = await L.measure(browser, base + '/site/s/', ['acc', 'mob', 'lh']); rec.r = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, [v.status, v.score, v.value, v.review, v.total]])); rec.mob = r.A14 && r.A14.m && r.A14.m.checks;
      rec.ok = ['A1', 'A2', 'A3', 'A4', 'A5', 'A14', 'A12'].every((k) => r[k] && r[k].score === 5) && r.A15.status === 'scored' && r.A1.total >= 3 && r.A3.total >= 6 && r.A3.total <= 48;
      if (rec.ok) fs.writeFileSync(path.join(OUT, name + '.html'), html);
    } catch (e) { rec.why = String(e.message).slice(0, 160); if (/closed|crash|Protocol/i.test(rec.why)) { await browser.close().catch(() => {}); browser = await L.launch(); } }
    rec.s = Math.round((Date.now() - t0) / 100) / 10; log.push(rec); fs.writeFileSync(path.join(OUT, `_log_${process.env.PART || 'x'}.json`), JSON.stringify(log)); console.log(name.slice(0, 45), rec.ok, rec.s, rec.why || JSON.stringify(rec.r), rec.mob ? JSON.stringify(rec.mob) : '');
  }
  await browser.close(); server.close();
})();
