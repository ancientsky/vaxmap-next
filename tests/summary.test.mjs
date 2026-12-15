// summary.json 與 sites/*.json（scripts/build-summary.mjs）的契約測試。
// 以 public/data/hospitals.json 在記憶體與暫存資料夾建構，不依賴已產生的檔案（這些檔案不進版控）。
// 執行：node --test tests/summary.test.mjs
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildSummary, buildSummaryFiles, toSite, readCounties, GROUP_PRODUCTS } from '../scripts/build-summary.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const data = JSON.parse(fs.readFileSync(path.join(ROOT, 'public/data/hospitals.json'), 'utf8'));
const counties = readCounties();
const out = buildSummary(data);
const { summary, files } = out;
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

test('縣市主檔：22 個縣市、5 碼代碼、名稱與資料的 city 同一套（臺）', () => {
  assert.equal(counties.length, 22);
  assert.equal(new Set(counties.map((c) => c.code)).size, 22);
  for (const c of counties) assert.match(c.code, /^\d{5}$/);
  const cities = new Set(data.hospitals.map((h) => h.city));
  for (const c of cities) assert.ok(counties.some((x) => x.name === c), `資料中的縣市 ${c} 不在主檔`);
});

test('群組對照與 hospitals.json 的 vaccines 一致', () => {
  const fromData = {};
  for (const v of data.vaccines) (fromData[v.group] ??= []).push(v.id);
  assert.deepEqual(GROUP_PRODUCTS, fromData);
});

test('各縣市計數加總 = summary.count；加上丟棄的列 = hospitals.json 筆數', () => {
  assert.equal(sum(Object.values(summary.byCounty).map((c) => c.count).reduce((a, n, i) => ({ ...a, [i]: n }), {})), summary.count);
  assert.equal(summary.count + summary.dropped, data.hospitals.length);
  // 丟棄的只可能是「沒有任何品項」之類的不合格列；目前資料不應丟超過 1% （否則多半是規則或來源出了問題）
  assert.ok(summary.dropped <= data.hospitals.length * 0.01, `丟棄 ${summary.dropped} 列`);
});

test('byCounty 的 key 全部來自主檔，且每個主檔縣市都有項目', () => {
  assert.deepEqual(Object.keys(summary.byCounty).sort(), counties.map((c) => c.code).sort());
  for (const c of counties) {
    const e = summary.byCounty[c.code];
    assert.equal(e.name, c.name);
    assert.equal(e.nameEn, c.nameEn);
  }
});

test('全國 offer／inStock = 各縣市加總；inStock ≤ offer', () => {
  for (const g of Object.keys(GROUP_PRODUCTS)) {
    assert.equal(summary.offer[g], sum(Object.fromEntries(Object.entries(summary.byCounty).map(([k, c]) => [k, c.offer[g]]))), `offer.${g}`);
    assert.equal(summary.inStock[g], sum(Object.fromEntries(Object.entries(summary.byCounty).map(([k, c]) => [k, c.inStock[g]]))), `inStock.${g}`);
    assert.ok(summary.inStock[g] <= summary.offer[g]);
  }
});

test('每個 sites 檔的筆數 = summary 該縣市 count；沒有院所的縣市不出檔且 path 為 null', () => {
  for (const [code, e] of Object.entries(summary.byCounty)) {
    if (e.count === 0) {
      assert.equal(e.path, null);
      assert.equal(e.center, null);
      assert.ok(!(code in files));
      continue;
    }
    const f = files[code];
    assert.ok(f, `缺 ${code} 檔`);
    assert.equal(e.path, `/data/sites/${code}.json`);
    assert.equal(f.sites.length, e.count);
    assert.equal(f.count, e.count);
    assert.equal(f.code, code);
    assert.equal(f.name, e.name);
    assert.equal(e.center.length, 2);
  }
});

test('generatedAt：summary、每個縣市檔都等於 hospitals.json 的 meta.generatedAt', () => {
  assert.equal(summary.generatedAt, data.meta.generatedAt);
  for (const f of Object.values(files)) assert.equal(f.generatedAt, data.meta.generatedAt);
});

test('縣市檔的列：欄位白名單、依 id 排序、id 不重複、縣市正確', () => {
  const allowed = new Set(['id', 'code', 'name', 'nameEn', 'dist', 'distEn', 'addr', 'tel', 'lat', 'lng', 'hours', 'stock', 'apptTel', 'apptUrl']);
  const names = new Map(data.hospitals.map((h) => [h.id, h.city]));
  const seen = new Set();
  for (const [code, f] of Object.entries(files)) {
    let prev = 0;
    for (const s of f.sites) {
      for (const k of Object.keys(s)) assert.ok(allowed.has(k), `未預期的欄位 ${k}`);
      assert.ok(s.id > prev, `${code} 未依 id 排序`);
      prev = s.id;
      assert.ok(!seen.has(s.id));
      seen.add(s.id);
      assert.equal(names.get(s.id), f.name);
      assert.equal(s.hours.length, 7);
      assert.ok(Object.keys(s.stock).length > 0);
    }
  }
  assert.equal(seen.size, summary.count);
});

test('11 碼醫事機構代碼（10 碼＋分院區字母）原樣保留，不被截斷或丟棄', () => {
  const src = data.hospitals.filter((h) => h.code.length === 11);
  const got = new Map(Object.values(files).flatMap((f) => f.sites).map((s) => [s.id, s.code]));
  for (const h of src) assert.equal(got.get(h.id), h.code);
  assert.ok(src.length === 0 || src.every((h) => /^[0-9A-Z]{10}[A-Za-z]$/.test(h.code)));
});

test('stock 為空的院所：丟棄並計入 dropped，不讓整份失敗', () => {
  const r = toSite({ ...data.hospitals[0], stock: {} }, new Set(counties.map((c) => c.name)));
  assert.match(r.error, /stock/);
  const emptyN = data.hospitals.filter((h) => !Object.keys(h.stock).length).length;
  assert.equal(out.dropped, data.hospitals.filter((h) => toSite(h, new Set(counties.map((c) => c.name))).error).length);
  assert.ok(out.dropped >= emptyN);
});

test('合成資料：覆蓋 11 碼、空縣市、群組計數、center、https 限制', () => {
  const base = data.hospitals.find((h) => h.city === '連江縣') ?? data.hospitals[0];
  const mk = (id, over) => ({ ...base, id, code: `01010905${String(id).padStart(2, '0')}`, city: '臺北市', stock: { flu: 1 }, ...over });
  const d = {
    meta: { generatedAt: '2026-12-14T00:00:00.000Z' },
    hospitals: [mk(2, { code: '0101090517a', stock: { flu: 0, mod_adult: 1 }, apptUrl: 'http://x.example/' }), mk(1, { lat: 25, lng: 121 }), mk(3, { lat: 26, lng: 122, apptUrl: 'https://ok.example/a' })],
  };
  const r = buildSummary(d, { counties });
  assert.equal(r.summary.count, 3);
  const tp = r.summary.byCounty['63000'];
  assert.deepEqual([tp.offer.flu, tp.inStock.flu, tp.offer.covid, tp.inStock.covid], [3, 2, 1, 1]);
  assert.equal(tp.center[0], Math.round(((25 + 26 + base.lat) / 3) * 1e3) / 1e3);
  const sites = r.files['63000'].sites;
  assert.deepEqual(sites.map((s) => s.id), [1, 2, 3]);
  assert.equal(sites[1].code, '0101090517a');
  assert.ok(!('apptUrl' in sites[1]), 'http 預約網址不收');
  assert.equal(sites[2].apptUrl, 'https://ok.example/a');
  assert.equal(Object.keys(r.files).length, 1);
  assert.equal(r.summary.byCounty['65000'].path, null);
});

test('寫檔：summary.json 與 sites/*.json 為 minified、與記憶體結果一致，並清掉舊的縣市檔', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sum-'));
  try {
    fs.mkdirSync(path.join(tmp, 'sites'));
    fs.writeFileSync(path.join(tmp, 'sites/99999.json'), '{}');
    buildSummaryFiles(path.join(ROOT, 'public/data/hospitals.json'), tmp);
    assert.ok(!fs.existsSync(path.join(tmp, 'sites/99999.json')));
    const s = JSON.parse(fs.readFileSync(path.join(tmp, 'summary.json'), 'utf8'));
    assert.deepEqual(s, summary);
    const written = fs.readdirSync(path.join(tmp, 'sites')).sort();
    assert.deepEqual(written, Object.keys(files).sort().map((c) => `${c}.json`));
    const raw = fs.readFileSync(path.join(tmp, `sites/${Object.keys(files)[0]}.json`), 'utf8');
    assert.ok(!raw.includes('\n'));
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
