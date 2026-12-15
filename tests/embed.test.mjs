// 嵌入模式與新官網連結：embed 參數解析、postMessage 白名單與訊息驗證、連結組裝（docs/EMBEDDING.md）。
// 執行：node --test tests/embed.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import {
  parseEmbed, stripEmbedParam, fullVersionUrl, embedHash, isAllowedOrigin, parentTargetOrigin,
  buildStateMessage, parseSetMessage, MSG_STATE,
} from '../public/js/embed.js';
import { newSiteLangPath, newSiteUrl, vaccinesHubUrl, fundedInfoLinks, reportUrl } from '../public/js/links.js';
import { EMBED_ALLOWED_ORIGINS, NEW_SITE_BASE, NEW_SITE_LANG_PATHS } from '../public/js/config.js';
import { SUPPORTED_LANGS, decodeState } from '../public/js/logic.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/* ---------------- embed 參數 ---------------- */

const EMBED_CASES = [
  // [search, hash, expected]
  ['', '#embed=1', true],
  ['', 'embed=1', true],
  ['', '#city=臺北市&g=flu&embed=1&lang=en', true],
  ['?embed=1', '', true],
  ['?tiles=osm&embed=1', '#city=臺北市', true],
  ['', '', false],
  ['', '#embed=0', false],
  ['', '#embed=true', false],
  ['', '#embed=', false],
  ['', '#embed', false],
  ['?embed=yes', '#embed=2', false],
  ['', '#xembed=1', false],
  ['', '#city=embed%3D1', false],
  ['?q=embed=1', '', false], // URLSearchParams 視為 q 的值
];

test('parseEmbed：hash 或 query 的 embed=1 才算，其他值一律不是嵌入模式', () => {
  for (const [search, hash, want] of EMBED_CASES) assert.equal(parseEmbed(search, hash), want, `${search} ${hash}`);
  assert.equal(parseEmbed(undefined, null), false);
});

test('embed-boot.js 的早期判斷與 parseEmbed 完全一致（避免版面先隱藏、功能卻沒開，或相反）', () => {
  const src = fs.readFileSync(path.join(ROOT, 'public/js/embed-boot.js'), 'utf8');
  for (const [search, hash, want] of EMBED_CASES) {
    const classes = new Set();
    const ctx = {
      URLSearchParams, String,
      location: { search, hash },
      document: { documentElement: { classList: { add: (c) => classes.add(c) } } },
    };
    vm.runInNewContext(src, ctx);
    assert.equal(classes.has('is-embed'), want, `${search} ${hash}`);
  }
});

test('stripEmbedParam / fullVersionUrl：完整版連結保留其他狀態、去掉 embed', () => {
  assert.equal(stripEmbedParam('#city=%E8%87%BA%E5%8C%97%E5%B8%82&embed=1&lang=en'), 'city=%E8%87%BA%E5%8C%97%E5%B8%82&lang=en');
  assert.equal(stripEmbedParam('?embed=1'), '');
  assert.equal(stripEmbedParam(''), '');
  const loc = { origin: 'https://ancientsky.github.io', pathname: '/vaxmap-next/', search: '?embed=1' };
  assert.equal(fullVersionUrl(loc, 'g=flu&city=x&embed=1'), 'https://ancientsky.github.io/vaxmap-next/#g=flu&city=x');
  assert.equal(fullVersionUrl({ ...loc, search: '?tiles=osm&embed=1' }, ''), 'https://ancientsky.github.io/vaxmap-next/?tiles=osm');
  assert.equal(fullVersionUrl({ ...loc, search: '' }, 'embed=1'), 'https://ancientsky.github.io/vaxmap-next/');
  // 完整版網址的 hash 仍能被 decodeState 正確還原
  const url = new URL(fullVersionUrl(loc, 'g=flu&today=1&city=%E8%87%BA%E5%8C%97%E5%B8%82&lang=en&embed=1'));
  const s = decodeState(url.hash);
  assert.deepEqual([s.groups, s.openToday, s.city, s.lang], [['flu'], true, '臺北市', 'en']);
  assert.equal(new URLSearchParams(url.hash.slice(1)).has('embed'), false);
});

test('embedHash：寫回網址時保留 embed=1', () => {
  assert.equal(embedHash(''), 'embed=1');
  assert.equal(embedHash('g=flu'), 'g=flu&embed=1');
  assert.equal(parseEmbed('', embedHash('city=x')), true);
});

/* ---------------- origin 白名單 ---------------- */

test('白名單：預設只有新官網原型的 origin，且不得含萬用字元或 http', () => {
  assert.deepEqual([...EMBED_ALLOWED_ORIGINS], ['https://ancientsky.github.io']);
  for (const o of EMBED_ALLOWED_ORIGINS) {
    assert.match(o, /^https:\/\/[a-z0-9.-]+(:\d+)?$/, o);
    assert.equal(new URL(o).origin, o, '必須是正規化的 origin（無路徑、無結尾斜線）');
  }
  assert.ok(Object.isFrozen(EMBED_ALLOWED_ORIGINS));
});

test('isAllowedOrigin：完全相等才放行', () => {
  assert.equal(isAllowedOrigin('https://ancientsky.github.io'), true);
  for (const bad of [
    'http://ancientsky.github.io', 'https://ancientsky.github.io.evil.example', 'https://evil.ancientsky.github.io',
    'https://ancientsky.github.io/', 'https://ANCIENTSKY.github.io:443x', 'null', '', '*', null, undefined, 42,
    { toString: () => 'https://ancientsky.github.io' },
  ]) assert.equal(isAllowedOrigin(bad), false, String(bad));
  assert.equal(isAllowedOrigin('https://www.cdc.gov.tw', ['https://www.cdc.gov.tw']), true, '可傳入自訂清單');
});

test('parentTargetOrigin：只有白名單內的 referrer 才回傳 origin，否則不送', () => {
  assert.equal(parentTargetOrigin('https://ancientsky.github.io/new_cdc_prototype/vaccines/influenza/'), 'https://ancientsky.github.io');
  assert.equal(parentTargetOrigin('https://ancientsky.github.io'), 'https://ancientsky.github.io');
  for (const bad of ['', 'https://evil.example/', 'http://ancientsky.github.io/x', 'not a url', 'about:blank', 'data:text/html,x', undefined]) {
    assert.equal(parentTargetOrigin(bad), null, String(bad));
  }
});

/* ---------------- 訊息內容 ---------------- */

test('buildStateMessage：只有篩選狀態，沒有座標、視野、搜尋字串', () => {
  const m = buildStateMessage({
    city: '臺北市', dist: '中山區', groups: ['flu'], products: ['flu'], openToday: true, inStock: false, id: 123,
    q: '我家地址', view: { lat: 25.05, lng: 121.5, z: 15 }, lat: 25, lng: 121, lang: 'en',
  });
  assert.deepEqual(m, {
    type: MSG_STATE, city: '臺北市', dist: '中山區', groups: ['flu'], products: ['flu'], today: true, stock: false, id: 123,
  });
  assert.deepEqual(Object.keys(m).sort(), ['city', 'dist', 'groups', 'id', 'products', 'stock', 'today', 'type']);
  const empty = buildStateMessage({ city: '', dist: '', groups: [], products: [], openToday: false, inStock: false, id: null });
  assert.equal(empty.id, null);
  assert.equal(buildStateMessage({ id: '1; x' }).id, null);
  // 能被結構化複製（postMessage 的前提）
  assert.deepEqual(structuredClone(m), m);
});

test('parseSetMessage：type 與 city 都要對，city 必須是已知縣市', () => {
  const cities = new Set(['臺北市', '新北市']);
  assert.deepEqual(parseSetMessage({ type: 'vaxmap:set', city: '新北市' }, cities), { city: '新北市' });
  assert.deepEqual(parseSetMessage({ type: 'vaxmap:set', city: ' 臺北市 ' }, [...cities]), { city: '臺北市' });
  assert.deepEqual(parseSetMessage({ type: 'vaxmap:set', city: '' }, cities), { city: '' }, '空字串＝全部縣市');
  assert.deepEqual(parseSetMessage({ type: 'vaxmap:set', city: '新北市', dist: '板橋區', q: 'x' }, cities), { city: '新北市' }, '其他欄位忽略');
  for (const bad of [
    null, undefined, 'vaxmap:set', ['vaxmap:set'], 42,
    { type: 'vaxmap:set' }, { type: 'vaxmap:set', city: 64000 }, { type: 'vaxmap:set', city: { toString: () => '臺北市' } },
    { type: 'vaxmap:set', city: '台北市' }, { type: 'vaxmap:set', city: '<img src=x>' }, { type: 'vaxmap:set', city: '__proto__' },
    { type: 'vaxmap:state', city: '臺北市' }, { type: 'VAXMAP:SET', city: '臺北市' }, { city: '臺北市' },
  ]) assert.equal(parseSetMessage(bad, cities), null, JSON.stringify(bad) ?? String(bad));
  assert.equal(parseSetMessage({ type: 'vaxmap:set', city: '臺北市' }, null), null, '沒有縣市清單就不接受');
});

/* ---------------- 新官網連結 ---------------- */

test('newSiteLangPath：與新官網語言路徑相同；ko 與未知語言連英文版', () => {
  assert.equal(newSiteLangPath('zh-Hant'), '');
  for (const l of ['en', 'ja', 'tl', 'vi', 'id', 'th']) assert.equal(newSiteLangPath(l), `/${l}`);
  assert.equal(newSiteLangPath('ko'), '/en');
  assert.equal(newSiteLangPath('xx'), '/en');
  assert.equal(newSiteLangPath('__proto__'), '/en');
  // 本站每個語言都有對應（直接或退回英文）
  for (const l of SUPPORTED_LANGS) assert.match(newSiteLangPath(l), /^(|\/[a-z]{2})$/);
  assert.equal(Object.keys(NEW_SITE_LANG_PATHS).includes('ko'), false);
});

test('vaccinesHubUrl / newSiteUrl：依語言路徑組出新官網疫苗專區', () => {
  assert.equal(NEW_SITE_BASE, 'https://ancientsky.github.io/new_cdc_prototype');
  assert.equal(vaccinesHubUrl('zh-Hant'), 'https://ancientsky.github.io/new_cdc_prototype/vaccines/');
  assert.equal(vaccinesHubUrl('en'), 'https://ancientsky.github.io/new_cdc_prototype/en/vaccines/');
  assert.equal(vaccinesHubUrl('ko'), 'https://ancientsky.github.io/new_cdc_prototype/en/vaccines/');
  assert.equal(vaccinesHubUrl('tl'), 'https://ancientsky.github.io/new_cdc_prototype/tl/vaccines/');
  assert.equal(newSiteUrl('/x/', 'th'), 'https://ancientsky.github.io/new_cdc_prototype/th/x/');
});

test('fundedInfoLinks：繁中連各疫苗頁的公費段落；外文與未選疫苗連專區的公費疫苗一覽', () => {
  const base = 'https://ancientsky.github.io/new_cdc_prototype';
  assert.deepEqual(fundedInfoLinks(['flu'], 'zh-Hant'), [{ group: 'flu', href: `${base}/vaccines/influenza/#funded` }]);
  assert.deepEqual(fundedInfoLinks(['covid', 'pcv', 'antiviral'], 'zh-Hant'), [
    { group: 'covid', href: `${base}/vaccines/covid-19/#funded` },
    { group: 'pcv', href: `${base}/vaccines/pneumococcal/#funded` },
  ]);
  assert.deepEqual(fundedInfoLinks([], 'zh-Hant'), [{ group: null, href: `${base}/vaccines/#vx-funded` }]);
  assert.deepEqual(fundedInfoLinks(['antiviral'], 'zh-Hant'), [{ group: null, href: `${base}/vaccines/#vx-funded` }]);
  assert.deepEqual(fundedInfoLinks(['flu'], 'en'), [{ group: null, href: `${base}/en/vaccines/#vx-funded` }]);
  assert.deepEqual(fundedInfoLinks(['flu'], 'ko'), [{ group: null, href: `${base}/en/vaccines/#vx-funded` }]);
  assert.deepEqual(fundedInfoLinks(undefined, 'zh-Hant'), [{ group: null, href: `${base}/vaccines/#vx-funded` }]);
  assert.deepEqual(fundedInfoLinks(['flu', 'flu'], 'zh-Hant').length, 1);
});

test('reportUrl：只帶院所代碼（含分院區字母）；不合格代碼不產生連結；表單路徑未設定時不顯示', () => {
  const base = 'https://ancientsky.github.io/new_cdc_prototype';
  // 預設路徑＝新官網回報頁；表單路徑設為 null ⇒ 一律不產生連結
  assert.equal(reportUrl('0101090517', 'zh-Hant'), `${base}/vaccines/sites/report/?code=0101090517`);
  assert.equal(reportUrl('0101090517', 'zh-Hant', null), null);
  const P = '/vaccines/sites/report/';
  const reportUrlP = (c, l) => reportUrl(c, l, P);
  assert.equal(reportUrlP('0101090517', 'zh-Hant'), `${base}/vaccines/sites/report/?code=0101090517`);
  assert.equal(reportUrlP('0101090517a', 'en'), `${base}/en/vaccines/sites/report/?code=0101090517a`);
  for (const bad of ['', '123', '0101090517ab', '01010905&x=1', '0101090517/', '<svg>', null, undefined, 101090517]) {
    assert.equal(reportUrlP(bad, 'zh-Hant'), null, String(bad));
  }
  const u = new URL(reportUrlP('0101090517a', 'zh-Hant'));
  assert.deepEqual([...u.searchParams.keys()], ['code'], '網址只有 code 一個參數');
  // 現有資料的每個代碼都能產生回報連結
  const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/hospitals.json'), 'utf8'));
  for (const h of data.hospitals) if (h.code) assert.ok(reportUrlP(h.code, 'zh-Hant'), h.code);
});

/* ---------------- 靜態檢查 ---------------- */

test('前端程式不操作 window.top／parent 的屬性（只允許 parent.postMessage 與身分比較）', () => {
  for (const f of fs.readdirSync(path.join(ROOT, 'public/js')).filter((x) => x.endsWith('.js'))) {
    const src = fs.readFileSync(path.join(ROOT, 'public/js', f), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/\b(?:window|self|globalThis)\.top\b/.test(src), `${f}: window.top`);
    assert.ok(!/(^|[^.\w])top\.\w/m.test(src), `${f}: top.*`);
    for (const m of src.matchAll(/\b(?:window|self|globalThis)\.parent\.(\w+)/g)) assert.equal(m[1], 'postMessage', `${f}: window.parent.${m[1]}`);
  }
});

test('index.html：嵌入底部列的連結開新分頁且不帶 opener／referrer', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const a = html.match(/<a [^>]*id="embed-full"[^>]*>/)[0];
  assert.match(a, /target="_blank"/);
  assert.match(a, /rel="noopener noreferrer"/);
  // 早期標記腳本在 head、在樣式表之前或附近同步載入（不是 module、不是 defer）
  const head = html.slice(0, html.indexOf('</head>'));
  assert.match(head, /<script src="js\/embed-boot\.js"><\/script>/);
});
