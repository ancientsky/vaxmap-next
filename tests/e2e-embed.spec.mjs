#!/usr/bin/env node
// 嵌入模式（embed=1）與 postMessage 的 Playwright 測試（plain node，不需要 test runner）。
// 執行：node tests/e2e-embed.spec.mjs
//
// 為了測「被哪個網站框住」，宿主頁與本站都走 Playwright 的 route：
//   https://vaxmap.test/…            → 轉給本機 dev-server（保留它送出的 frame-ancestors 標頭）
//   https://ancientsky.github.io/…   → 白名單內的宿主（測試用頁面）
//   https://evil.example/…           → 白名單外的宿主
// 全部是 https 公開網址，不會碰到瀏覽器對「公開網站框住 127.0.0.1」的區域網路存取限制。
// 底圖圖磚一律回 1×1 透明 PNG（測試環境不一定連得到圖磚主機，也不需要）。
import { createRequire } from 'node:module';
import { execSync, spawn } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SCREEN_DIR = path.join(ROOT, 'tests/screenshots');
fs.mkdirSync(SCREEN_DIR, { recursive: true });

function loadPlaywright() {
  try { return createRequire(import.meta.url)('playwright'); } catch { /* 改找全域安裝 */ }
  const globalRoot = execSync('npm root -g', { encoding: 'utf8' }).trim();
  return createRequire(path.join(globalRoot, 'package.json'))(path.join(globalRoot, 'playwright'));
}
let chromium;
try {
  ({ chromium } = loadPlaywright());
} catch (e) {
  console.error('無法載入 playwright 套件（勿執行 `playwright install`；請確認環境已預先安裝）。');
  console.error(String(e?.message || e));
  process.exit(1);
}

const VAX = 'https://vaxmap.test';
const GOOD_HOST = 'https://ancientsky.github.io';
const EVIL_HOST = 'https://evil.example';
const NEW_SITE = 'https://ancientsky.github.io/new_cdc_prototype';
const SANDBOX = 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads';
const PNG_1x1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const TAIPEI = encodeURIComponent('臺北市');

function getFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => { const { port } = srv.address(); srv.close(() => resolve(port)); });
    srv.on('error', reject);
  });
}

function startServer(port) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'scripts/dev-server.mjs')], {
      cwd: ROOT, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'],
    });
    let done = false;
    child.stdout.on('data', (d) => { if (!done && /dev server/i.test(String(d))) { done = true; resolve(child); } });
    child.stderr.on('data', (d) => process.stderr.write(`[dev-server] ${d}`));
    child.on('error', reject);
    child.on('exit', (code) => { if (!done) reject(new Error(`dev-server exited early with code ${code}`)); });
    setTimeout(() => { if (!done) { done = true; resolve(child); } }, 1500);
  });
}

const failures = [];
let passCount = 0;
function ok(name, cond, detail) {
  if (cond) { passCount++; console.log(`  ok - ${name}`); } else {
    failures.push({ name, detail });
    console.log(`  FAIL - ${name}${detail ? ` :: ${detail}` : ''}`);
  }
}

function hostPage(src, height = 720) {
  return `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>host</title></head><body style="margin:0">
<h1 style="font:16px sans-serif;margin:8px">宿主頁</h1>
<iframe id="f" title="疫苗地圖" src="${src}" style="display:block;width:100%;height:${height}px;border:0"
  sandbox="${SANDBOX}" allow="geolocation"></iframe>
<script>
  window.msgs = [];
  addEventListener('message', (e) => { window.msgs.push({ origin: e.origin, data: e.data }); });
</script></body></html>`;
}

/** 新的瀏覽器 context，掛上所有 route。opts.stripFrameAncestors：模擬正式環境漏設標頭（測第二道防線） */
async function newContext(browser, port, { stripFrameAncestors = false, ...ctxOpts } = {}) {
  const context = await browser.newContext({ locale: 'zh-TW', ...ctxOpts });
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin === VAX) {
      const res = await route.fetch({ url: `http://127.0.0.1:${port}${url.pathname}${url.search}` });
      const headers = { ...res.headers() };
      if (stripFrameAncestors) delete headers['content-security-policy'];
      return route.fulfill({ response: res, headers });
    }
    if ((url.origin === GOOD_HOST || url.origin === EVIL_HOST) && url.pathname === '/host.html') {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: hostPage(url.searchParams.get('src')) });
    }
    if (/^(wmts\.nlsc\.gov\.tw|tile\.openstreetmap\.org)$/.test(url.hostname)) {
      return route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1x1 });
    }
    return route.abort();
  });
  return context;
}

function trackErrors(page) {
  const errors = [];
  page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
  page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`); });
  return errors;
}

async function waitReady(target) {
  await target.waitForFunction(() => /\d/.test(document.getElementById('results-heading')?.textContent || ''), null, { timeout: 20000 });
  await target.waitForTimeout(400);
}

/** 換頁並確保整頁重新載入（只改 hash 時 page.goto 不會重新載入，嵌入模式又只在載入時判斷） */
async function go(page, url) {
  await page.goto('about:blank');
  return page.goto(url);
}

const visible = (target, sel) => target.locator(sel).first().isVisible().catch(() => false);

/* ---------------- 版面、底部列、語言與偏好 ---------------- */

async function runLayout(browser, port) {
  console.log('\n=== embed layout (desktop 1280x800) ===');
  const context = await newContext(browser, port, { viewport: { width: 1280, height: 800 } });
  // 預先放入「個人偏好」：嵌入模式不得讀取它們
  await context.addInitScript(() => {
    if (location.origin !== 'https://vaxmap.test') return;
    if (!sessionStorage.getItem('seeded')) {
      localStorage.setItem('vaxmap.lang', 'ja');
      localStorage.setItem('vaxmap.basemap', JSON.stringify({ zh: 'osm' }));
      localStorage.setItem('vaxmap.banner.v1', 'dismissed');
      sessionStorage.setItem('seeded', '1');
    }
  });
  const page = await context.newPage();
  const errors = trackErrors(page);
  await go(page, `${VAX}/index.html#g=flu&city=${TAIPEI}&embed=1`);
  await waitReady(page);

  ok('html has is-embed class', await page.evaluate(() => document.documentElement.classList.contains('is-embed')));
  ok('site header hidden', !(await visible(page, '.app-header')));
  ok('site nav hidden', !(await visible(page, '.site-nav')));
  ok('announcement banner hidden', !(await visible(page, '#banner')));
  for (const [sel, name] of [['#search-input', 'search'], ['#group-chips', 'group chips'], ['#filter-toggle', 'filter toggle'], ['#map', 'map'], ['#sheet', 'list']]) {
    ok(`${name} still visible`, await visible(page, sel));
  }
  ok('bottom bar visible', await visible(page, '#embed-bar'));
  const bar = await page.evaluate(() => {
    const a = document.getElementById('embed-full');
    const r = document.getElementById('embed-bar').getBoundingClientRect();
    return { href: a.href, target: a.target, rel: a.rel, text: a.textContent, time: document.getElementById('embed-time').textContent, bottom: r.bottom, vh: innerHeight };
  });
  ok('bottom bar is pinned to the bottom edge', Math.abs(bar.bottom - bar.vh) <= 1, JSON.stringify(bar));
  ok('bottom bar link text', bar.text.startsWith('疫苗及流感藥劑地圖') && bar.text.includes('↗'), bar.text);
  ok('bottom bar link opens a new tab without opener/referrer', bar.target === '_blank' && bar.rel === 'noopener noreferrer', `${bar.target} ${bar.rel}`);
  const full = new URL(bar.href);
  const fp = new URLSearchParams(full.hash.slice(1));
  ok('full-version link: same page, same filters, no embed', full.origin === VAX && full.pathname === '/index.html'
    && fp.get('g') === 'flu' && fp.get('city') === '臺北市' && !fp.has('embed') && !full.search.includes('embed'), bar.href);
  ok('bottom bar shows the data time', /\d/.test(bar.time), bar.time);
  ok('hash keeps embed=1 after state writes', new URLSearchParams((await page.evaluate(() => location.hash)).slice(1)).get('embed') === '1');

  // 語言：localStorage 的 ja 不得生效；底圖偏好不得讀取
  ok('language ignores stored preference (zh-Hant, not ja)', (await page.evaluate(() => document.documentElement.lang)) === 'zh-Hant-TW');
  ok('basemap ignores stored preference (NLSC default, not osm)', (await page.evaluate(() => document.getElementById('map').dataset.basemap)) === 'nlsc');

  // 篩選改變 → 底部列連結跟著更新
  await page.locator('#toggle-stock').evaluate((b) => b.click());
  await page.waitForTimeout(700);
  const href2 = await page.locator('#embed-full').getAttribute('href');
  ok('bottom bar link follows filter changes', new URLSearchParams(new URL(href2).hash.slice(1)).get('stock') === '1', href2);

  // 滾輪：沒按 Ctrl 不縮放、顯示提示；按 Ctrl 才縮放
  const zoomOf = async () => Number(new URLSearchParams((await page.evaluate(() => location.hash)).slice(1)).get('map')?.split(',')[2]);
  const box = await page.locator('#map').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  const z0 = await zoomOf();
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(150);
  ok('plain wheel shows the Ctrl hint', await page.evaluate(() => document.querySelector('.map-gesture-hint')?.classList.contains('is-shown')
    && /Ctrl|⌘/.test(document.querySelector('.map-gesture-hint').textContent)));
  await page.waitForTimeout(800);
  const z1 = await zoomOf();
  ok('plain wheel does not zoom the map', z1 === z0, `${z0} → ${z1}`);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -400);
  await page.keyboard.up('Control');
  await page.waitForTimeout(1200);
  const z2 = await zoomOf();
  ok('Ctrl + wheel zooms the map', z2 > z1, `${z1} → ${z2}`);
  await page.screenshot({ path: path.join(SCREEN_DIR, 'embed-desktop.png') });

  // 嵌入期間沒有寫入任何偏好
  const store = await page.evaluate(() => ({ lang: localStorage.getItem('vaxmap.lang'), basemap: localStorage.getItem('vaxmap.basemap') }));
  ok('localStorage prefs untouched while embedded', store.lang === 'ja' && store.basemap === '{"zh":"osm"}', JSON.stringify(store));
  // 切換底圖（使用者在圖例選擇）也不寫入
  await page.evaluate(() => { const i = document.querySelector('input[name="basemap"][value="osm"]'); i.checked = true; i.dispatchEvent(new Event('change', { bubbles: true })); });
  await page.waitForTimeout(200);
  ok('choosing a basemap while embedded is not persisted', (await page.evaluate(() => localStorage.getItem('vaxmap.basemap'))) === '{"zh":"osm"}');

  // URL 的 lang 仍然有效
  await go(page, `${VAX}/index.html#embed=1&lang=en`);
  await waitReady(page);
  ok('embed: language from URL lang=en', (await page.evaluate(() => document.documentElement.lang)) === 'en');
  ok('embed: English bottom bar', /Vaccine/.test(await page.locator('#embed-full').innerText()));

  // ?embed=1（query）也能啟用
  await go(page, `${VAX}/index.html?embed=1`);
  await waitReady(page);
  ok('?embed=1 (query) also enables embed mode', !(await visible(page, '.app-header')) && await visible(page, '#embed-bar'));
  const q = new URL(await page.locator('#embed-full').getAttribute('href'));
  ok('?embed=1: full-version link drops the query flag', !q.search.includes('embed') && !q.hash.includes('embed'), q.href);
  ok('?embed=1: hash does not gain embed=1', !(await page.evaluate(() => location.hash)).includes('embed'));

  // 非嵌入：一切照舊
  await go(page, `${VAX}/index.html#embed=0`);
  await waitReady(page);
  ok('embed=0 is the normal layout (header visible, no bottom bar)', await visible(page, '.app-header') && !(await visible(page, '#embed-bar')));
  ok('normal page still honours the stored language preference', (await page.evaluate(() => document.documentElement.lang)) === 'ja');

  ok('no console errors (embed layout)', errors.length === 0, errors.slice(0, 3).join(' || '));
  await context.close();
}

/* ---------------- 手機 375px ---------------- */

async function runMobile(browser, port) {
  console.log('\n=== embed mobile (375x740, touch) ===');
  for (const lang of ['zh-Hant', 'en', 'th']) {
    const context = await newContext(browser, port, { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await go(page, `${VAX}/index.html#embed=1&g=flu&lang=${lang}`);
    await waitReady(page);
    const m = await page.evaluate(() => {
      const se = document.scrollingElement;
      const wide = [...document.querySelectorAll('body *')].filter((e) => {
        const r = e.getBoundingClientRect();
        // 收合的 <details>（圖例）內容不會繪製，getBoundingClientRect 仍可能回傳寬度，排除
        return r.width > 0 && r.right > innerWidth + 1 && getComputedStyle(e).position !== 'fixed'
          && !e.closest('.leaflet-pane, .leaflet-control-container, .sr-only, details:not([open]) > :not(summary)');
      }).map((e) => `${e.tagName}.${e.className}`).slice(0, 5);
      return { sw: se.scrollWidth, cw: se.clientWidth, wide };
    });
    ok(`${lang} 375px: no horizontal scroll`, m.sw <= m.cw && m.wide.length === 0, JSON.stringify(m));
    ok(`${lang} 375px: header hidden, bottom bar visible`, !(await visible(page, '.app-header')) && await visible(page, '#embed-bar'));
    const barH = await page.locator('#embed-bar').evaluate((e) => e.getBoundingClientRect().height);
    ok(`${lang} 375px: bottom bar is compact (≤ 90px)`, barH <= 90, `height=${barH}`);
    ok(`${lang} touch: one-finger drag released to the page (Leaflet dragging off)`,
      await page.evaluate(() => !document.getElementById('map').classList.contains('leaflet-touch-drag')));
    if (lang === 'zh-Hant') await page.screenshot({ path: path.join(SCREEN_DIR, 'embed-mobile-375.png') });
    ok(`${lang} mobile: no console errors`, errors.length === 0, errors.slice(0, 3).join(' || '));
    await context.close();
  }
}

/* ---------------- 被白名單宿主框住：postMessage ---------------- */

async function runAllowedHost(browser, port) {
  console.log('\n=== framed by allowlisted host ===');
  const context = await newContext(browser, port, { viewport: { width: 420, height: 800 }, isMobile: true, hasTouch: true });
  const page = await context.newPage();
  const errors = trackErrors(page);
  const src = `${VAX}/index.html#embed=1&g=flu`;
  const res = await page.goto(`${GOOD_HOST}/host.html?src=${encodeURIComponent(src)}`);
  ok('host page loads', res.ok());
  const frame = await (await page.waitForSelector('#f')).contentFrame();
  await waitReady(frame);

  ok('framed: embed layout inside the iframe', !(await visible(frame, '.app-header')) && await visible(frame, '#embed-bar'));
  await page.waitForFunction(() => window.msgs.some((m) => m.data?.type === 'vaxmap:state'), null, { timeout: 5000 }).catch(() => {});
  const first = await page.evaluate(() => window.msgs.filter((m) => m.data?.type === 'vaxmap:state'));
  ok('host receives vaxmap:state from the map origin', first.length >= 1 && first[0].origin === VAX, JSON.stringify(first[0]));
  const d = first[0]?.data || {};
  ok('state message carries the filter state', JSON.stringify(d.groups) === '["flu"]' && d.city === '' && d.today === false && d.stock === false && d.id === null, JSON.stringify(d));
  ok('state message has exactly the documented keys (no coordinates)',
    JSON.stringify(Object.keys(d).sort()) === JSON.stringify(['city', 'dist', 'groups', 'id', 'products', 'stock', 'today', 'type']), JSON.stringify(Object.keys(d)));

  // 宿主切換縣市
  await page.evaluate(() => document.getElementById('f').contentWindow.postMessage({ type: 'vaxmap:set', city: '臺中市' }, 'https://vaxmap.test'));
  await frame.waitForFunction(() => document.getElementById('city-select').value === '臺中市', null, { timeout: 5000 }).catch(() => {});
  ok('vaxmap:set switches the city without reload', (await frame.evaluate(() => document.getElementById('city-select').value)) === '臺中市');
  ok('vaxmap:set: same document (no reload)', (await frame.evaluate(() => performance.getEntriesByType('navigation').length)) === 1
    && (await frame.evaluate(() => document.getElementById('embed-bar') !== null)));
  const tokens = await frame.locator('#tokens .token').allInnerTexts();
  ok('vaxmap:set shows the city token', tokens.some((tx) => tx.includes('臺中市')), JSON.stringify(tokens));
  await page.waitForTimeout(600);
  const last = await page.evaluate(() => window.msgs.filter((m) => m.data?.type === 'vaxmap:state').pop()?.data);
  ok('host is told about the new city', last?.city === '臺中市', JSON.stringify(last));
  const hrefAfter = await frame.locator('#embed-full').getAttribute('href');
  ok('bottom bar link carries the host-selected city', new URLSearchParams(new URL(hrefAfter).hash.slice(1)).get('city') === '臺中市', hrefAfter);

  // 不合格的訊息一律忽略
  const before = await page.evaluate(() => window.msgs.length);
  await page.evaluate(() => {
    const w = document.getElementById('f').contentWindow;
    w.postMessage({ type: 'vaxmap:set', city: '台北市' }, '*'); // 異體字：不在縣市清單
    w.postMessage({ type: 'vaxmap:set', city: '<img src=x onerror=alert(1)>' }, '*');
    w.postMessage({ type: 'vaxmap:set', city: 64000 }, '*');
    w.postMessage({ type: 'other', city: '高雄市' }, '*');
    w.postMessage('vaxmap:set', '*');
  });
  await page.waitForTimeout(600);
  ok('invalid vaxmap:set messages are ignored', (await frame.evaluate(() => document.getElementById('city-select').value)) === '臺中市');
  ok('invalid messages trigger no state echo', (await page.evaluate(() => window.msgs.length)) === before);

  // 空字串＝全部縣市
  await page.evaluate(() => document.getElementById('f').contentWindow.postMessage({ type: 'vaxmap:set', city: '' }, '*'));
  await page.waitForTimeout(600);
  ok('vaxmap:set with empty city clears the region', (await frame.evaluate(() => document.getElementById('city-select').value)) === '');

  // 選取院所 → id 回報（仍不含座標）
  await frame.locator('#sheet-handle').click().catch(() => {});
  await frame.waitForTimeout(400);
  await frame.locator('.card__btn').first().click();
  await frame.waitForSelector('#detail-name');
  await page.waitForTimeout(700);
  const sel = await page.evaluate(() => window.msgs.filter((m) => m.data?.type === 'vaxmap:state').pop()?.data);
  ok('selecting a clinic reports its id', Number.isInteger(sel?.id), JSON.stringify(sel));
  // 詳細資料的站外連結都開新分頁
  const ext = await frame.evaluate(() => [...document.querySelectorAll('#detail a[href^="http"]')].map((a) => ({ href: a.href, target: a.target, rel: a.rel })));
  ok('detail external links open in a new tab (noopener noreferrer)', ext.length > 0 && ext.every((a) => a.target === '_blank' && /noopener/.test(a.rel) && /noreferrer/.test(a.rel)), JSON.stringify(ext));
  const report = ext.find((a) => a.href.includes('/vaccines/sites/report/'));
  ok('detail has「資訊有誤？」link carrying only the clinic code', report && /^\?code=[0-9A-Za-z]{10,11}$/.test(new URL(report.href).search), JSON.stringify(report));

  ok('no console errors (allowlisted host)', errors.length === 0, errors.slice(0, 3).join(' || '));
  await context.close();
}

/* ---------------- 白名單外的宿主 ---------------- */

async function runEvilHost(browser, port) {
  console.log('\n=== framed by non-allowlisted host ===');
  // 1) 標頭正常：frame-ancestors 直接擋下，地圖不會出現在別人的網站裡
  {
    const context = await newContext(browser, port, { viewport: { width: 420, height: 800 } });
    const page = await context.newPage();
    await page.goto(`${EVIL_HOST}/host.html?src=${encodeURIComponent(`${VAX}/index.html#embed=1`)}`);
    await page.waitForTimeout(1500);
    const frame = await (await page.$('#f')).contentFrame();
    const loaded = frame ? await frame.evaluate(() => !!document.getElementById('results-heading')).catch(() => false) : false;
    ok('frame-ancestors blocks a non-allowlisted host from framing the map', !loaded, frame?.url());
    await context.close();
  }
  // 2) 模擬漏設標頭：仍可載入，但訊息一律不送、不收
  {
    const context = await newContext(browser, port, { viewport: { width: 420, height: 800 }, stripFrameAncestors: true });
    const page = await context.newPage();
    const errors = trackErrors(page);
    await page.goto(`${EVIL_HOST}/host.html?src=${encodeURIComponent(`${VAX}/index.html#embed=1&g=flu`)}`);
    const frame = await (await page.waitForSelector('#f')).contentFrame();
    await waitReady(frame);
    await page.waitForTimeout(800);
    ok('non-allowlisted host receives no vaxmap:state', (await page.evaluate(() => window.msgs.length)) === 0,
      JSON.stringify(await page.evaluate(() => window.msgs.slice(0, 2))));
    await page.evaluate(() => document.getElementById('f').contentWindow.postMessage({ type: 'vaxmap:set', city: '臺中市' }, '*'));
    await page.waitForTimeout(800);
    ok('non-allowlisted vaxmap:set is ignored (city unchanged)', (await frame.evaluate(() => document.getElementById('city-select').value)) === '');
    const groups = new URLSearchParams((await frame.evaluate(() => location.hash)).slice(1)).get('g');
    ok('non-allowlisted message leaves the other state intact', groups === 'flu', groups);
    ok('no console errors (non-allowlisted host)', errors.length === 0, errors.slice(0, 3).join(' || '));
    await context.close();
  }
}

/* ---------------- 新官網連結（一般模式） ---------------- */

async function runLinks(browser, port) {
  console.log('\n=== new-site links (normal mode) ===');
  const context = await newContext(browser, port, { viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const errors = trackErrors(page);

  await go(page, `${VAX}/index.html#g=flu&q=${encodeURIComponent('zzzz查無此院所qqqq')}`);
  await waitReady(page);
  const funded = await page.locator('.empty__funded a').evaluateAll((as) => as.map((a) => ({ href: a.href, text: a.textContent, target: a.target, rel: a.rel })));
  ok('empty state shows「公費對象與接種時程」→ influenza page', funded.length === 1 && funded[0].href === `${NEW_SITE}/vaccines/influenza/#funded`
    && funded[0].text.startsWith('公費對象與接種時程') && funded[0].target === '_blank', JSON.stringify(funded));

  await go(page, `${VAX}/index.html#g=flu,pcv&q=${encodeURIComponent('zzzz查無此院所qqqq')}&lang=en`);
  await waitReady(page);
  const fundedEn = await page.locator('.empty__funded a').evaluateAll((as) => as.map((a) => a.href));
  ok('en empty state links the English vaccines hub (funded list)', JSON.stringify(fundedEn) === JSON.stringify([`${NEW_SITE}/en/vaccines/#vx-funded`]), JSON.stringify(fundedEn));

  await go(page, `${VAX}/index.html#city=${TAIPEI}&lang=ko`);
  await waitReady(page);
  const info = await page.locator('.list-info a').evaluateAll((as) => as.map((a) => ({ href: a.href, target: a.target })));
  ok('list footer: new-site link (ko → /en/) and 1922', info.some((a) => a.href === `${NEW_SITE}/en/vaccines/` && a.target === '_blank') && info.some((a) => a.href === 'tel:1922'), JSON.stringify(info));

  await go(page, `${VAX}/index.html#city=${TAIPEI}`);
  await waitReady(page);
  const caveat = await page.locator('.list-info p').first().innerText();
  ok('unified disclaimer in the list footer', caveat === '庫存與看診時段為定時快照（每日兩次），僅顯示『有／無庫存』，不代表現場即時情形。出發前請先電話確認。', caveat);
  const zhInfo = await page.locator('.list-info a').evaluateAll((as) => as.map((a) => a.href));
  ok('zh list footer links /vaccines/ without language prefix', zhInfo.includes(`${NEW_SITE}/vaccines/`), JSON.stringify(zhInfo));

  // 嵌入模式：不再連回新官網（宿主就是新官網），1922 保留
  await go(page, `${VAX}/index.html#city=${TAIPEI}&embed=1`);
  await waitReady(page);
  const embInfo = await page.locator('.list-info a').evaluateAll((as) => as.map((a) => a.href));
  ok('embed list footer keeps 1922, drops the new-site link', JSON.stringify(embInfo) === JSON.stringify(['tel:1922']), JSON.stringify(embInfo));

  // 接種資訊頁頁尾
  await go(page, `${VAX}/info.html#lang=th`);
  await page.waitForSelector('#footer-newsite a', { timeout: 15000 }).catch(() => {});
  const foot = await page.locator('#footer-newsite a').evaluateAll((as) => as.map((a) => ({ href: a.href, target: a.target, rel: a.rel })));
  ok('info.html footer links the new site in the same language (th)', foot.length === 1 && foot[0].href === `${NEW_SITE}/th/vaccines/` && foot[0].rel === 'noopener noreferrer', JSON.stringify(foot));

  ok('no console errors (links)', errors.length === 0, errors.slice(0, 3).join(' || '));
  await context.close();
}

async function checkHeaders(port) {
  console.log('\n=== dev-server headers ===');
  const r = await fetch(`http://127.0.0.1:${port}/index.html`);
  const csp = r.headers.get('content-security-policy') || '';
  const fa = (csp.split(';').map((d) => d.trim().split(/\s+/)).find((d) => d[0] === 'frame-ancestors') || []).slice(1);
  ok('dev-server sends frame-ancestors for HTML (allowlisted host, never *)', fa.includes('https://ancientsky.github.io') && !fa.includes('*'), csp);
  const j = await fetch(`http://127.0.0.1:${port}/data/hospitals.json`, { method: 'HEAD' });
  ok('frame-ancestors only on HTML responses', !j.headers.get('content-security-policy'));
}

async function main() {
  const port = await getFreePort();
  const server = await startServer(port);
  await new Promise((r) => setTimeout(r, 300));
  let browser;
  try {
    await checkHeaders(port);
    browser = await chromium.launch();
    await runLayout(browser, port);
    await runMobile(browser, port);
    await runAllowedHost(browser, port);
    await runEvilHost(browser, port);
    await runLinks(browser, port);
  } finally {
    if (browser) await browser.close();
    server.kill();
  }
  console.log(`\n${passCount} passed, ${failures.length} failed`);
  if (failures.length) {
    console.log('\nFailures:');
    for (const f of failures) console.log(`  - ${f.name}${f.detail ? ` :: ${f.detail}` : ''}`);
    process.exit(1);
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
