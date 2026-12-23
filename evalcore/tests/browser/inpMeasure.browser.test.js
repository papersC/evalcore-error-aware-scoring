// Tests of the INP measurement with a real Chrome. The pages are on this computer.
// Run them with: npm run test:browser
const { withSafePage } = require('../../src/browser/pageLoader');
const { measureInp, emulationFor } = require('../../src/browser/inpMeasure');
const { startServer, testProxy, chromeFolders } = require('./browserHelpers');

let site;
let secret;
let SITE;

const busy = (ms) => `const t=performance.now();while(performance.now()-t<${ms}){}`;
const page = (body, script = '') =>
  `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>INP test</title></head><body>${body}<script>${script}</script></body></html>`;
const BUTTON = 'style="display:block;width:200px;height:48px;margin:8px"';

beforeAll(async () => {
  // A second website. Links to it must never be used.
  secret = await startServer((req, res) => res.end('secret'));
  site = await startServer((req, res) => {
    const pages = {
      '/slow': page(`<button id="fast" ${BUTTON}>Fast button</button><button id="slow" ${BUTTON}>Slow button</button>`, `
        document.getElementById('fast').onclick = () => document.body.append('a');
        document.getElementById('slow').onclick = () => { ${busy(400)} document.body.append('b'); };`),
      '/fast': page(`<button id="a" ${BUTTON}>First</button><button id="b" ${BUTTON}>Second</button>`, `
        for (const id of ['a','b']) document.getElementById(id).onclick = () => document.body.append('x');`),
      '/nothing': page('<main><h1>Only text</h1><p>Nothing to use here.</p></main>'),
      '/safety': page(`
        <form id="f" method="post" action="/submit"><input type="text" id="q" placeholder="Search"><button type="submit" ${BUTTON}>Send form</button></form>
        <button id="post" ${BUTTON}>Save data</button><button id="get" ${BUTTON}>Load data</button>
        <a href="/other" ${BUTTON}>Other page</a>
        <a href="http://127.0.0.1:${secret.port}/secret" ${BUTTON}>Other website</a>
        <a href="https://ads.example.net/click" ${BUTTON}>Advertisement</a>
        <button id="out" ${BUTTON}>Log out</button><a href="/logout" ${BUTTON}>Sign out link</a>
        <ins class="adsbygoogle"><button ${BUTTON}>Ad button</button></ins>`, `
        document.getElementById('post').onclick = () => fetch('/log', { method: 'POST', body: 'x' }).catch(() => {});
        document.getElementById('get').onclick = () => fetch('/data').catch(() => {});`),
      '/spa': page(`<a id="go" href="/spa/next" ${BUTTON}>Go to next view</a>`, `
        document.getElementById('go').onclick = (e) => { e.preventDefault(); ${busy(300)} history.pushState({}, '', '/spa/next'); document.body.append('next view'); };`),
      // A button opens a layer over the whole page (like the search of a news site). The Escape key closes it.
      '/layer': page(`<button id="open" ${BUTTON}>Open search</button><button id="second" ${BUTTON}>Second button</button><button id="third" ${BUTTON}>Third button</button><div id="layer" style="display:none;position:fixed;inset:0;background:white;z-index:9">Search layer</div>`, `
        const layer = document.getElementById('layer');
        document.getElementById('open').onclick = () => { ${busy(200)} layer.style.display = 'block'; };
        document.addEventListener('keydown', (e) => { if (e.key === 'Escape') layer.style.display = 'none'; });
        for (const id of ['second','third']) document.getElementById(id).onclick = () => { ${busy(150)} document.body.append('x'); };`),
      // A button focuses a search field, and the field opens a menu over the page while it has the focus.
      // The menu ignores Escape and closes only when the field loses the focus.
      '/menu': page(`<style>body{padding-top:70px}#q{position:fixed;top:0;left:0;width:300px;height:44px;z-index:10}#menu{display:none;position:fixed;top:60px;left:0;right:0;bottom:0;background:white;z-index:9}</style>
        <input id="q" type="text" placeholder="Search"><div id="menu">Suggestions</div>
        <button id="open" ${BUTTON}>Open search</button><button id="one" ${BUTTON}>First button</button><button id="two" ${BUTTON}>Second button</button>`, `
        const menu = document.getElementById('menu');
        const q = document.getElementById('q');
        q.addEventListener('focus', () => { menu.style.display = 'block'; });
        q.addEventListener('blur', () => { menu.style.display = 'none'; });
        document.getElementById('open').onclick = () => q.focus();
        for (const id of ['one','two']) document.getElementById(id).onclick = () => { ${busy(150)} document.body.append('x'); };`),
      // A button opens a layer that nothing can close, only loading the page again.
      '/stuck': page(`<button id="open" ${BUTTON}>Open layer</button><button id="two" ${BUTTON}>Second button</button><button id="three" ${BUTTON}>Third button</button><div id="layer" style="display:none;position:fixed;inset:0;background:white;z-index:9">Stuck layer</div>`, `
        document.getElementById('open').onclick = () => { document.getElementById('layer').style.display = 'block'; };
        document.getElementById('two').onclick = () => { ${busy(150)} location.href = '/after'; };
        document.getElementById('three').onclick = () => { ${busy(150)} document.body.append('x'); };`),
      // The button comes first on the page, the link second. Links are used first.
      '/order': page(`<button id="b" ${BUTTON}>Menu button</button><a id="a" href="/other" ${BUTTON}>Next link</a>`, `
        document.getElementById('a').onclick = (e) => { e.preventDefault(); ${busy(60)} };
        document.getElementById('b').onclick = () => { ${busy(60)} };`),
      '/overlay': page(`<button ${BUTTON}>Covered button</button><div style="position:fixed;inset:0;background:rgba(0,0,0,0.5)"></div>`),
      '/typing': page('<input id="q" type="text" placeholder="Search">', `
        document.getElementById('q').addEventListener('keydown', () => { ${busy(120)} });`),
      '/frozen': page(`<button id="f" ${BUTTON}>Freeze</button>`, `
        document.getElementById('f').onclick = () => { ${busy(4000)} };`),
      // The page keeps the events from reaching the listeners that count them (it listens first and stops them).
      '/swallow-slow': page(`<button id="s" ${BUTTON}>Slow but quiet</button>`, `
        for (const type of ['pointerdown','keydown']) window.addEventListener(type, (e) => e.stopImmediatePropagation(), true);
        document.getElementById('s').onclick = () => { ${busy(300)} };`),
      // The main thread is almost always busy (like a page full of advertisement scripts on a slow processor).
      '/jam': page(`<button id="a" ${BUTTON}>First</button><button id="b" ${BUTTON}>Second</button>`, `
        setTimeout(function spin() { ${busy(700)} setTimeout(spin, 0); }, 800);`),
      '/popup': page(`<button id="p" ${BUTTON}>Open window</button>`, `
        document.getElementById('p').onclick = () => { window.open('/popped'); };`),
    };
    const body = pages[req.url.split('?')[0]];
    if (body) {
      res.writeHead(200, { 'Content-Type': 'text/html' });
      return res.end(body);
    }
    res.writeHead(200, { 'Content-Type': 'text/plain' });
    return res.end('ok');
  });
  SITE = `http://site.test:${site.port}`;
});

afterAll(() => {
  site.close();
  secret.close();
});

// Opens the page like the real scan does (a phone, or a desktop) and measures.
async function measure(path, { formFactor = 'mobile', limits, after } = {}) {
  const emulation = emulationFor(formFactor);
  return withSafePage(
    `${SITE}${path}`,
    async ({ page: tab }) => {
      const result = await measureInp(tab, { formFactor, limits });
      const extra = after ? await after(tab) : null;
      return { result, extra, url: tab.url() };
    },
    { proxy: testProxy([site.port]), viewport: emulation.viewport, userAgent: emulation.userAgent, totalTimeoutMs: 60000 }
  );
}

describe('measureInp on real pages', () => {
  test('finds a slow button: the INP is the time of the slow button, and it is named', async () => {
    const { result } = await measure('/slow');
    expect(result.source).toBe('event-timing');
    expect(result.inpMs).toBeGreaterThanOrEqual(400);
    expect(result.inpMs).toBeLessThan(1500);
    expect(result.slowest[0]).toMatchObject({ label: 'Slow button', kind: 'button', tag: 'button', action: 'tap' });
    expect(result.slowest[0].processingMs).toBeGreaterThanOrEqual(380);
    expect(result.interactions.some((x) => x.label === 'Fast button')).toBe(true);
    expect(result.stopped).toBeNull();
    expect(result.belowFloor).toBe(false);
  }, 60 * 1000);

  test('a page with only fast buttons has a low INP', async () => {
    const { result } = await measure('/fast');
    expect(result.inpMs).not.toBeNull();
    expect(result.inpMs).toBeLessThan(300);
    expect(result.interactionCount).toBeGreaterThanOrEqual(2);
  }, 60 * 1000);

  test('works on a desktop setting too (a mouse click, no slow processor)', async () => {
    const { result } = await measure('/slow', { formFactor: 'desktop' });
    expect(result).toMatchObject({ formFactor: 'desktop', cpuSlowdown: 1 });
    expect(result.slowest[0]).toMatchObject({ label: 'Slow button', action: 'click' });
    expect(result.inpMs).toBeGreaterThanOrEqual(400);
  }, 60 * 1000);

  test('uses the phone settings: the user agent and the width of the screen', async () => {
    const { extra } = await measure('/fast', { after: (tab) => tab.evaluate(() => ({ ua: navigator.userAgent, width: innerWidth })) });
    expect(extra.ua).toContain('Mobile');
    expect(extra.width).toBe(412);
  }, 60 * 1000);

  test('a page with nothing to use has no value, and says why', async () => {
    const { result } = await measure('/nothing');
    expect(result.inpMs).toBeNull();
    expect(result.plan.planned).toBe(0);
    expect(result.note).toBe('The page has no buttons, links or fields that can be used safely, so the INP could not be measured.');
  }, 60 * 1000);

  test('types into a text field, and the key presses count as interactions', async () => {
    const { result } = await measure('/typing');
    const typed = result.interactions.filter((x) => x.action === 'type');
    expect(typed.length).toBeGreaterThanOrEqual(2);
    expect(result.inpMs).toBeGreaterThanOrEqual(120);
    expect(result.slowest[0].kind).toBe('input');
  }, 60 * 1000);

  test('a link that changes the view inside the page (like a single-page website) is measured', async () => {
    const { result, url } = await measure('/spa');
    expect(result.inpMs).toBeGreaterThanOrEqual(300);
    expect(result.slowest[0]).toMatchObject({ kind: 'link', label: 'Go to next view' });
    expect(url).toBe(`${SITE}/spa/next`);
    expect(result.blocked.navigations).toBe(0);
  }, 60 * 1000);

  test('a button that is covered by another element is skipped, and no fast value is invented', async () => {
    const { result } = await measure('/overlay');
    expect(result.skipped).toHaveLength(1);
    expect(result.skipped[0]).toMatchObject({ kind: 'button', label: 'Covered button', reason: 'covered' });
    expect(result.skipped[0].detail).toMatch(/^covered by div \(focus: body\); before Escape: covered by div \(focus: body\)$/);
    expect(result.inpMs).toBeNull();
    expect(result.delivered).toBe(0);
    expect(result.closedLayers).toBe(0);
    // Nothing was used before, so the page itself covers the button: the page is not loaded again.
    expect(result.reloads).toBe(0);
  }, 60 * 1000);

  test('a layer that an interaction opens is closed with Escape, so the next elements are still measured', async () => {
    const { result } = await measure('/layer');
    const labels = result.interactions.map((x) => x.label);
    expect(labels).toEqual(expect.arrayContaining(['Open search', 'Second button', 'Third button']));
    expect(result.skipped).toEqual([]);
    expect(result.closedLayers).toBeGreaterThanOrEqual(1);
    expect(result.inpMs).toBeGreaterThanOrEqual(200);
    // The Escape key that closed the layer is not one of the elements, so it is not part of the INP.
    expect(result.interactions.every((x) => x.kind !== 'key')).toBe(true);
  }, 60 * 1000);

  test('a menu that closes only when its field loses the focus does not hide the next elements', async () => {
    const { result } = await measure('/menu');
    const labels = result.interactions.map((x) => x.label);
    expect(labels).toEqual(expect.arrayContaining(['First button', 'Second button']));
    expect(result.skipped).toEqual([]);
    expect(result.closedLayers).toBeGreaterThanOrEqual(1);
    expect(result.inpMs).toBeGreaterThanOrEqual(150);
  }, 60 * 1000);

  test('a layer that nothing can close is cleared by loading the page again, and the other elements are measured', async () => {
    const loads = () => site.hits.filter((h) => h === '/stuck').length;
    const before = loads();
    const { result } = await measure('/stuck');
    expect(loads() - before).toBe(2);
    expect(result.reloads).toBe(1);
    const labels = result.interactions.map((x) => x.label);
    expect(labels).toEqual(expect.arrayContaining(['Second button', 'Third button']));
    expect(result.skipped).toEqual([]);
    expect(result.inpMs).toBeGreaterThanOrEqual(150);
    // The reload was allowed on purpose, so it is not counted. But the page change that the second button asks for
    // after the reload is stopped, so the door is closed again.
    expect(result.blocked.navigations).toBe(1);
    expect(site.hits).not.toContain('/after');
  }, 90 * 1000);

  test('links, tabs and switches are used before buttons, menus and fields', async () => {
    const { result } = await measure('/order');
    expect(result.interactions.map((x) => x.label)).toEqual(['Next link', 'Menu button']);
  }, 60 * 1000);

  test('an interaction that Chrome has measured counts, even if the page hides the event from our counter', async () => {
    const { result } = await measure('/swallow-slow');
    expect(result.delivered).toBe(0);
    expect(result.inpMs).toBeGreaterThanOrEqual(300);
    expect(result.belowFloor).toBe(false);
  }, 60 * 1000);

  test('a window that the page opens is closed and does not stop the measurement', async () => {
    const { result } = await measure('/popup');
    expect(result.stopped).toBeNull();
    expect(result.interactionCount + result.skipped.length).toBeGreaterThanOrEqual(1);
  }, 60 * 1000);
});

describe('measureInp is safe', () => {
  test('sends no data, goes to no other page, and does not use links to other websites, advertisements or "log out"', async () => {
    const { result, url } = await measure('/safety');
    const hits = site.hits.filter((h) => !h.startsWith('/favicon'));
    // The page itself, and the read request of the "Load data" button. Nothing else.
    expect(hits).toContain('/data');
    for (const forbidden of ['/submit', '/log', '/other', '/logout']) expect(hits).not.toContain(forbidden);
    expect(secret.hits).toEqual([]);
    expect(url).toBe(`${SITE}/safety`);
    // The submit button and the link to the other page were used (the page's own code ran), and the browser stopped the change.
    expect(result.blocked.navigations).toBeGreaterThanOrEqual(1);
    expect(result.blocked.writes).toBeGreaterThanOrEqual(1);
    expect(result.blocked.list.some((x) => x.kind === 'write' && x.url === `${SITE}/log`)).toBe(true);
    const labels = [...result.interactions.map((x) => x.label), ...result.skipped.map((x) => x.label)];
    for (const unwanted of ['Other website', 'Advertisement', 'Log out', 'Sign out link', 'Ad button']) expect(labels).not.toContain(unwanted);
    expect(result.plan.candidates).toBeLessThanOrEqual(6);
  }, 60 * 1000);

  test('puts the browser back as it was: reads and writes work again, and the processor is not slower', async () => {
    const timeLoop = (tab) => tab.evaluate(() => { const t = performance.now(); let n = 0; for (let i = 0; i < 2e7; i += 1) n += i; return performance.now() - t + (n < 0 ? 1 : 0); });
    const { extra } = await measure('/safety', {
      after: async (tab) => {
        const before = site.hits.length;
        const status = await tab.evaluate(() => fetch('/after-write', { method: 'POST', body: 'x' }).then((r) => r.status));
        return { status, reachedServer: site.hits.slice(before).includes('/after-write'), loop: Math.min(await timeLoop(tab), await timeLoop(tab), await timeLoop(tab)) };
      },
    });
    expect(extra.status).toBe(200);
    expect(extra.reachedServer).toBe(true);
    // Measured without any slowdown, for comparison.
    const { extra: plain } = await measure('/nothing', { formFactor: 'desktop', after: (tab) => Promise.all([timeLoop(tab), timeLoop(tab), timeLoop(tab)]).then((t) => ({ loop: Math.min(...t) })) });
    expect(extra.loop).toBeLessThan(plain.loop * 2.5 + 20);
  }, 90 * 1000);

  test('stops at the time limit and says so', async () => {
    const { result } = await measure('/slow', { limits: { deadlineMs: 1 } });
    expect(result.stopped).toBe('time');
    expect(result.inpMs).toBeNull();
    expect(result.note).toContain('time limit');
  }, 60 * 1000);

  test('a page that freezes on an interaction gets that waiting time as its INP, and the measurement stops', async () => {
    const { result } = await measure('/frozen', { limits: { actionTimeoutMs: 800 } });
    expect(result.stopped).toBe('hung');
    expect(result.inpMs).toBe(800);
    expect(result.slowest[0]).toMatchObject({ label: 'Freeze', action: 'stuck' });
  }, 60 * 1000);

  test('a page that is too busy for the tool to get an element ready is "stalled", not "frozen", and gets no invented time', async () => {
    const { result } = await measure('/jam', { limits: { prepareTimeoutMs: 700, actionTimeoutMs: 5000, quietMaxMs: 500 } });
    expect(result.stopped).toBe('stalled');
    expect(result.interactions.some((x) => x.action === 'stuck')).toBe(false);
    expect(result.inpMs).toBeNull();
    expect(result.stalls).toBe(2);
    expect(result.skipped.map((x) => x.reason)).toEqual(['too slow to prepare', 'too slow to prepare']);
  }, 60 * 1000);

  test('leaves no Chrome folder behind', async () => {
    const before = chromeFolders().length;
    await measure('/fast');
    expect(chromeFolders().length).toBeLessThanOrEqual(before);
  }, 60 * 1000);
});