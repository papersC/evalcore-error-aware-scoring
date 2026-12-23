// Builds pages with known faults and measures them with EvalCore. One JSON line per page.
// node bench.js <templates> <clean seeds> <out.jsonl> <set name> <first> <count> <step> <repeats>
const fs = require('fs'), path = require('path'); const L = require('./lib');
const HCS = process.env.HTMLCS; // path of HTMLCS.js (npm package html_codesniffer 2.5.1)
const [, , ROOT, CLEAN, OUT, SET, FIRST, COUNT, STEP, REPEATS] = process.argv;
function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }
const hash = (s) => [...s].reduce((h, c) => Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0, 2166136261);
const seeds = fs.readdirSync(CLEAN).filter((f) => f.endsWith('.html')).sort();
// seen and blind fault probabilities: base + slope * u, where u is the carelessness of the page (shared by all criteria)
const MIX = { main: { seen: [0.25, 0.5], blind: [0.1, 0.5] }, shift: { seen: [0.25, 0.5], blind: [0.45, 0.5] }, check: { seen: [1, 0], blind: [0, 0] }, repeat: { seen: [0.25, 0.5], blind: [0.1, 0.5] } }[SET];
function plan(r) {
  const u = r(), P = {}; const on = (k) => r() < MIX[k][0] + MIX[k][1] * u; const rate = () => { let b = 0; for (let i = 0; i < 3; i += 1) b += -Math.log(1 - r()); const a = -Math.log(1 - r()); return Math.min(a / (a + b), 0.95); }; // Beta(1,3)
  for (const c of ['A1', 'A2', 'A3', 'A5']) P[c] = { seen: on('seen') ? rate() : 0, blind: on('blind') ? rate() : 0 };
  P.A4 = { seen: on('seen') ? (r() < 0.35 ? 'page' : 'blocks') : null, blind: on('blind') ? (r() < 0.35 ? 'page' : 'blocks') : null, ns: 1 + Math.floor(r() * 12), nb: 1 + Math.floor(r() * 6) }; if (P.A4.seen === 'page' && P.A4.blind === 'page') P.A4.blind = 'blocks';
  P.A12 = { seen: on('seen') ? Math.round(30 + r() * 260) : 0, blind: on('blind') ? Math.round(30 + r() * 260) : 0 };
  P.A14 = { zoom: on('seen') && r() < 0.6, reflow: on('seen') && r() < 0.6, tap: on('seen') && r() < 0.6, text: on('seen') && r() < 0.6, hidden: on('blind') };
  const size = () => Math.round(Math.exp(Math.log(5e4) + r() * Math.log(120))); P.A15 = { seen: on('seen') ? size() : 0, blind: on('blind') ? size() : 0 };
  P.A17 = ['csp', 'frame', 'hsts', 'nosniff', 'referrer', 'permissions'].map((h) => (r() < 0.15 + 0.7 * u ? 'absent' : (h === 'csp' || h === 'permissions') && on('blind') ? 'weak' : 'ok'));
  P.A19 = { header: Array.from({ length: Math.floor(r() * 5) }, () => r() > 0.15 + 0.7 * u), script: on('blind') ? 1 + Math.floor(r() * 3) : 0 };
  return { u, P };
}
function injectInPage(P, salt) { // runs in the clean page, returns the number of faults of every kind
  let a = salt >>> 0; const r = () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const mix = (l) => { const x = [...l]; for (let i = x.length - 1; i > 0; i -= 1) { const j = Math.floor(r() * (i + 1)); [x[i], x[j]] = [x[j], x[i]]; } return x; };
  const vis = (e) => { const b = e.getBoundingClientRect(); return b.width > 1 && b.height > 1; }; const imp = (e, o) => { for (const k of Object.keys(o)) e.style.setProperty(k, o[k], 'important'); };
  const D = {}; const split = (list, p) => { const l = mix(list), s = Math.round(p.seen * l.length), b = Math.min(Math.round(p.blind * l.length), l.length - s); return [l.slice(0, s), l.slice(s, s + b)]; };
  const controls = [...document.querySelectorAll('a,button,input,select,textarea')].filter((e) => vis(e) && e.type !== 'hidden');
  { const [s, b] = split([...document.querySelectorAll('img')].filter(vis), P.A1); s.forEach((e) => e.removeAttribute('alt')); const w = ['image', 'IMG_2041.jpg', 'photo', 'untitled', 'picture1.png']; b.forEach((e) => e.setAttribute('alt', w[Math.floor(r() * w.length)])); D.A1 = [s.length, b.length]; }
  { let gone = 0; const free = controls.filter((e) => !e.querySelector('img,svg')); const [s, b] = split(free, P.A5); s.forEach((e) => { for (const n of ['aria-label', 'title', 'placeholder', 'value', 'alt']) e.removeAttribute(n); if (/^(A|BUTTON)$/.test(e.tagName)) { gone += [e, ...e.querySelectorAll('*')].filter((x) => [...x.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim().length > 1)).length; e.innerHTML = '<i></i>'; imp(e, { display: 'inline-block', 'min-width': '40px', 'min-height': '30px' }); } else if (/button|submit|reset/.test(e.type)) e.setAttribute('value', ''); }); b.forEach((e) => e.setAttribute('aria-label', ['click here', 'link', 'more', 'item'][Math.floor(r() * 4)])); D.A5 = [s.length, b.length]; D.gone = gone; }
  { const leaf = [...document.body.querySelectorAll('p,span,li,h1,h2,h3,h4,h5,h6,td,a,label,div')].filter((e) => e.childElementCount === 0 && e.textContent.trim().length > 1 && vis(e)); const [s, b] = split(leaf, P.A2); s.forEach((e) => imp(e, { color: '#b5b5b5', background: '#ffffff' })); b.forEach((e) => imp(e, { color: '#b5b5b5', 'background-image': 'linear-gradient(90deg,#ffffff,#f6f6f6)' })); D.A2 = [s.length, b.length]; }
  { const [s, b] = split(controls, P.A3); let un = 0, faint = 0; const freeze = (e) => { const c = getComputedStyle(e), o = {}; for (const k of ['color', 'background-color', 'background-image', 'box-shadow', 'text-decoration', 'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color', 'border-top-width', 'border-top-style', 'transform', 'opacity', 'filter', 'font-weight']) o[k] = c.getPropertyValue(k); imp(e, o); };
    s.forEach((e) => { freeze(e); e.classList.add('nofocus'); }); b.forEach((e) => { if (r() < 0.5) { e.setAttribute('tabindex', '-1'); un += 1; } else { freeze(e); e.classList.add('faint'); faint += 1; } }); D.A3 = [s.length, un, faint];
    const st = document.createElement('style'); st.textContent = '#bench#bench#bench,a.nofocus.nofocus:focus,button.nofocus.nofocus:focus,input.nofocus.nofocus:focus,select.nofocus.nofocus:focus,textarea.nofocus.nofocus:focus{outline:0 none transparent!important}a.faint.faint:focus,button.faint.faint:focus,input.faint.faint:focus,select.faint.faint:focus,textarea.faint.faint:focus{outline:1px solid #f3f3f3!important}'; document.head.append(st); }
  { const ar = mix([...document.querySelectorAll('.lang-ar')]), en = mix([...document.querySelectorAll('.lang-en')]); const p = P.A4; let s = 0, b = 0; const h = document.documentElement;
    if (p.seen === 'blocks') { for (let i = 0; i < p.ns; i += 1) { const e = ar[i % 6]; if (i < 6) e.removeAttribute('lang'); else e.removeAttribute('dir'); s += 1; } } if (p.seen === 'page') h.lang = 'ar'; if (p.blind === 'page') h.lang = 'fr'; if (p.blind === 'blocks') { for (let i = 0; i < p.nb; i += 1) { en[i].setAttribute('lang', ['fr', 'de', 'es'][i % 3]); b += 1; } } D.A4 = [s, b, p.seen === 'page', p.blind === 'page']; }
  { const p = P.A14; if (p.zoom) document.querySelector('meta[name=viewport]').content = 'width=device-width, initial-scale=1, user-scalable=no';
    const box = document.createElement('div'); box.id = 'wide'; box.textContent = 'Price table of the current season'; imp(box, { color: '#1a1a1a', background: '#fff', 'font-size': '16px' }); document.body.append(box);
    const st = document.createElement('style'); st.textContent = 'html,body{overflow-x:visible!important}' + (p.reflow ? '#wide{width:1100px!important;max-width:none!important}' : '') + (p.hidden ? '@media (min-width:480px) and (max-width:700px){#wide{width:1300px!important;max-width:none!important}}' : ''); document.head.append(st);
    if (p.tap) { const row = controls.filter((e) => e.tagName === 'A' && !e.querySelector('img')).slice(0, 2); if (row.length === 2) { const w = document.createElement('div'); document.body.append(w); row.forEach((e) => { w.append(e); imp(e, { display: 'inline-block', width: '12px', height: '12px', 'min-width': '0', 'min-height': '0', margin: '0', padding: '0', overflow: 'hidden' }); }); imp(w, { 'font-size': '0', 'line-height': '0' }); D.tap = true; } }
    if (p.text) { const l = [...document.body.querySelectorAll('*')].filter((e) => [...e.childNodes].some((c) => c.nodeType === 3 && c.textContent.trim())); l.forEach((e, i) => { if (i % 5 !== 0) imp(e, { 'font-size': '9px' }); }); D.text = true; } }
  const js = []; if (P.A12.seen) js.push(`requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(()=>B(${P.A12.seen}),800)))`); if (P.A12.blind) js.push(`window.__late=()=>B(${P.A12.blind});setTimeout(window.__late,25000)`); if (P.A15.seen) js.push(`new Image().src='__pad/${P.A15.seen}/a.png'`); if (P.A15.blind) js.push(`addEventListener('scroll',()=>{new Image().src='__pad/${P.A15.blind}/b.png'},{once:true})`);
  for (let i = 0; i < P.A19.script; i += 1) js.push(`document.cookie='s${i}=1; path=/'`);
  const sc = document.createElement('script'); sc.textContent = `addEventListener('load',()=>{const B=(h)=>{const d=document.createElement('div');d.style.cssText='height:'+h+'px;background:#fff;width:100%';document.body.prepend(d)};${js.join(';')}})`; document.body.append(sc);
  return { D, html: '<!DOCTYPE html>' + document.documentElement.outerHTML };
}
const GOOD = { csp: ['Content-Security-Policy', "default-src 'self'; script-src 'self'"], frame: ['X-Frame-Options', 'DENY'], hsts: ['Strict-Transport-Security', 'max-age=31536000'], nosniff: ['X-Content-Type-Options', 'nosniff'], referrer: ['Referrer-Policy', 'no-referrer'], permissions: ['Permissions-Policy', 'camera=(), geolocation=()'] };
const WEAK = { csp: ['Content-Security-Policy', "default-src * 'unsafe-inline' 'unsafe-eval' data:"], permissions: ['Permissions-Policy', 'camera=*, geolocation=*'] };
const NAMES = Object.keys(GOOD);
// The true value of every criterion, in the unit that EvalCore measures.
// The true layout shift is read from the browser's own layout-shift record over both shifts, on a plain mobile screen.
const shiftOf = (browser, url) => L.withPage(browser, async (page) => {
  await page.evaluateOnNewDocument(() => { window.__ls = []; new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__ls.push(e.value); }).observe({ type: 'layout-shift', buffered: true }); });
  await page.goto(url, { waitUntil: 'load', timeout: 20000 }); const wait = (ms) => new Promise((ok) => setTimeout(ok, ms)); const sum = () => page.evaluate(() => window.__ls.splice(0).reduce((a, b) => a + b, 0));
  await wait(2000); const a = await sum(); await page.evaluate(() => window.__late && window.__late()); await wait(700); return Math.max(a, await sum());
}, { width: 412, height: 823 });
function truth(base, P, D) {
  const pct = (bad, n) => Math.max(0, (1 - bad / n) * 100); const T = {}; const latin = Math.max((base.A4.m.text.latinBlocks || 0) - 6 - D.gone + 1, 0), n4 = base.A4.total - D.gone + 1;
  T.A1 = pct(D.A1[0] + D.A1[1], base.A1.total); T.A2 = pct(D.A2[0] + D.A2[1], base.A2.total + (base.A2.review || 0) - D.gone + 1); const n3 = base.A3.total, un = D.A3[1]; T.A3 = pct(D.A3[0] + un + D.A3[2], n3);
  T.A4 = pct(D.A4[0] + D.A4[1] + (D.A4[2] || D.A4[3] ? latin : 0), n4); T.A5 = pct(D.A5[0] + D.A5[1], base.A5.total); T.A12 = D.cls;
  T.A14 = 5 - [P.A14.zoom, P.A14.reflow || P.A14.hidden, D.tap === true, D.text === true].filter(Boolean).length; T.A15 = (base.A15.m.valueBytes + P.A15.seen + P.A15.blind) / 1e6; T.A17 = P.A17.filter((x) => x === 'ok').length;
  const all = P.A19.header.length + P.A19.script; T.A19 = all === 0 ? null : (P.A19.header.filter(Boolean).length / all) * 100; return T;
}
(async () => {
  const pages = new Map(); const { server, base } = await L.serve(ROOT, pages); let browser = await L.launch(); const cacheFile = path.join(CLEAN, '_base.json'); const cache = fs.existsSync(cacheFile) ? JSON.parse(fs.readFileSync(cacheFile)) : {};
  const done = new Set(fs.existsSync(OUT) ? fs.readFileSync(OUT, 'utf8').split('\n').filter(Boolean).map((l) => { const x = JSON.parse(l); return x.k + ':' + x.rep; }) : []);
  for (let k = Number(FIRST); k < Number(COUNT); k += Number(STEP)) {
    const seedFile = seeds[k % seeds.length], name = seedFile.replace(/\.html$/, '');
    for (let rep = 0; rep < Number(REPEATS || 1); rep += 1) {
      if (done.has(k + ':' + rep)) continue;
      for (let attempt = 0; attempt < 3; attempt += 1) { const t0 = Date.now(); try {
        const clean = fs.readFileSync(path.join(CLEAN, seedFile), 'utf8'); pages.set('c', { seed: name, html: clean });
        if (false) { // the first measurement is not needed here
 cache[name] = await L.measure(browser, base + '/site/c/', ['acc', 'lh']); fs.writeFileSync(cacheFile + '.' + process.pid, JSON.stringify(cache)); }
        const { u, P } = plan(rng(hash(SET + ':' + k)));
        const { D, html } = await L.withPage(browser, async (page) => { await page.goto(base + '/site/c/', { waitUntil: 'load', timeout: 20000 }); return page.evaluate(injectInPage, P, hash('x' + SET + k)); });
        const headers = {}; NAMES.forEach((h, i) => { const v = P.A17[i] === 'ok' ? GOOD[h] : P.A17[i] === 'weak' ? WEAK[h] : null; if (v) headers[v[0]] = v[1]; });
        const cookies = P.A19.header.map((ok, i) => `c${i}=1; Path=/` + (ok ? '; Secure; HttpOnly; SameSite=Lax' : ['; Secure', '; HttpOnly', ''][i % 3]));
        pages.set('p', { seed: name, html }); pages.set('h', { seed: name, html: '<!DOCTYPE html><title>h</title>', headers, cookies });
        const hc = await L.withPage(browser, async (page) => { await page.goto(base + '/site/p/', { waitUntil: 'load', timeout: 20000 }); await page.evaluate(fs.readFileSync(HCS, 'utf8'));
          return page.evaluate(() => new Promise((ok) => { HTMLCS.process('WCAG2AA', document, () => { const S = { A1: new Set(), A2: new Set(), A5: new Set() }, codes = {}, ctl = new Set(), rev = new Set();
            for (const m of HTMLCS.getMessages()) { const e = m.element; if (!e || !e.tagName) continue; if (m.type !== HTMLCS.ERROR) { if (/1_4_3/.test(m.code)) rev.add(e); continue; } codes[m.code] = (codes[m.code] || 0) + 1;
              if (/1_1_1\.H37$/.test(m.code) && e.tagName === 'IMG') S.A1.add(e); if (/1_4_3\.G(18|145)/.test(m.code)) S.A2.add(e); if (/4_1_2|F68/.test(m.code) && /^(A|BUTTON|INPUT|SELECT|TEXTAREA)$/.test(e.tagName)) S.A5.add(e); }
            ok({ A1: S.A1.size, A2: S.A2.size, A5: S.A5.size, rev: rev.size, codes }); }, () => ok(null)); })); });
        if (!hc) throw new Error('HTML_CodeSniffer failed');
        fs.appendFileSync(OUT, JSON.stringify({ set: SET, k, rep, seed: name, D, hc, sec: (Date.now() - t0) / 1000 }) + '\n'); break;
      } catch (e) { fs.appendFileSync(OUT + '.err', `${k} ${rep} ${name} ${String(e.message).slice(0, 200)}\n`); await browser.close().catch(() => {}); browser = await L.launch(); } }
    }
  }
  await browser.close(); server.close();
})();
