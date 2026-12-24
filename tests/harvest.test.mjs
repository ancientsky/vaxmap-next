// 以模擬伺服器驗證 scripts/harvest.mjs：名單、有無庫存、時段都正確，且現站再改版時會失敗而不是產出錯的資料
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { startMockSource, writeNhiHours } from './mock-source.mjs';

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RAW_DIR = path.join(ROOT, 'data/raw');
const SEED = path.join(RAW_DIR, fs.readdirSync(RAW_DIR).filter((f) => f.endsWith('.json.gz')).sort().pop());

/** 啟動模擬來源並執行 harvest.mjs；body 收到 { mock, tmp, run } */
async function withMock(opts, body, keep = (h, i) => i % 100 !== 0) {
  const mock = await startMockSource(SEED, opts);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'harvest-'));
  try {
    writeNhiHours(path.join(tmp, 'nhi'), mock.hospitals, keep);
    // 必須用非同步版本：模擬伺服器跑在同一個行程，execFileSync 會卡住事件迴圈
    const run = (env = {}) => execFileAsync('node', [path.join(ROOT, 'scripts/harvest.mjs')], {
      cwd: tmp, env: { ...process.env, VAXMAP_BASE: mock.url, HARVEST_DELAY: '0', HARVEST_NHI_DIR: path.join(tmp, 'nhi'), ...env },
    });
    await body({ mock, tmp, run });
  } finally {
    mock.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

test('harvest.mjs：名單、有無庫存、時段與來源逐家相同，請求數維持在低量', { timeout: 60000 }, () => withMock({}, async ({ mock, tmp, run }) => {
  await run();
  const out = fs.readdirSync(path.join(tmp, 'data/raw'));
  assert.equal(out.length, 1);
  assert.match(out[0], /^vaxmap_raw_\d{8}-\d{4}\.json\.gz$/);
  const got = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(tmp, 'data/raw', out[0]))));
  assert.equal(got.hospitals.length, mock.hospitals.length);
  const byId = new Map(got.hospitals.map((h) => [h.Id, h]));
  const stock = (h) => h.VaccData.map((v) => `${v.VaccineId}:${v.VaccInventory > 0 ? 1 : 0}`).sort().join();
  const hours = (h) => [1, 2, 3, 4, 5, 6, 7].map((d) => h.FluOperationTimeData?.['Day' + d] || 0).join();
  const bad = mock.hospitals.filter((h) => { const g = byId.get(h.Id); return !g || stock(g) !== stock(h) || hours(g) !== hours(h); });
  assert.deepEqual(bad.map((h) => h.Id).slice(0, 10), [], `${bad.length} 家不同`);
  assert.ok(got.hospitals.some((h) => h.VaccData.some((v) => v.VaccInventory === 0)));
  assert.ok(got.hospitals.every((h) => h.VaccData.every((v) => v.VaccKindType)));
  assert.ok(got.catalog.length > 0 && got.catalog.every((c) => c.VaccineId && c.VaccKindType));
  assert.ok(mock.stats.list + mock.stats.one < 150, JSON.stringify(mock.stats));
  console.log(`# 模擬擷取：清單 ${mock.stats.list} 次、單一院所 ${mock.stats.one} 次`);
  // 輸出可直接餵給 normalize.mjs
  execFileSync('node', [path.join(ROOT, 'scripts/normalize.mjs')], { cwd: tmp, stdio: 'pipe' });
  const norm = JSON.parse(fs.readFileSync(path.join(tmp, 'public/data/hospitals.json'), 'utf8'));
  assert.ok(norm.hospitals.length > 4000);
}));

for (const [label, opts, message, keep] of [
  ['來源不再排除 ids', { honorIds: false }, /沒有排除已取得的院所/],
  ['庫存篩選被忽略（回傳全部院所）', { filter: 'ignored' }, /篩選可能已失效/],
  ['庫存篩選一律回空', { filter: 'empty' }, /篩選可能已失效/],
  ['首頁沒有品項目錄', { withCatalog: false }, /找不到品項目錄/],
  ['清單沒有品項', { listItem: ({ VaccData, ...h }) => h }, /「庫存 .*格式可能已改變/],
  ['清單沒有電話', { listItem: ({ Phone, ...h }) => h }, /「電話 .*格式可能已改變/],
  ['清單的品項代碼與目錄不同', { listItem: (h) => ({ ...h, VaccData: h.VaccData.map((v) => ({ ...v, VaccineId: v.VaccineId + '_2027' })) }) }, /不在首頁的品項目錄/],
  ['健保署時段檔不完整', {}, /對得上健保署時段檔/, (h, i) => i % 2 === 0],
]) test(`harvest.mjs：${label} → 失敗且不寫檔`, { timeout: 60000 }, () => withMock(opts, async ({ tmp, run }) => {
  await assert.rejects(run(), (e) => { assert.equal(e.code, 1); assert.match(e.stderr, message); return true; });
  assert.equal(fs.existsSync(path.join(tmp, 'data/raw')), false);
}, keep));

test('harvest.mjs：健保署下載失敗時沿用 7 天內的時段檔，超過就失敗', { timeout: 60000 }, () => withMock({}, async ({ mock, tmp, run }) => {
  const cache = path.join(tmp, 'data/pipeline/sources/nhi-hours');
  writeNhiHours(cache, mock.hospitals);
  const age = (days) => fs.writeFileSync(path.join(cache, 'manifest.json'), JSON.stringify({ generatedAt: new Date(Date.now() - days * 86400000).toISOString() }));
  // 代理指向不通的位址，讓下載必定失敗（不連外部網路）
  const env = { HARVEST_NHI_DIR: '', NODE_USE_ENV_PROXY: '1', HTTPS_PROXY: 'http://127.0.0.1:9', https_proxy: 'http://127.0.0.1:9', NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' };
  age(8);
  await assert.rejects(run(env), (e) => /健保署看診時段取得失敗/.test(e.stderr));
  age(2);
  assert.match((await run(env)).stdout, /沿用 .* 下載的版本/);
}));
