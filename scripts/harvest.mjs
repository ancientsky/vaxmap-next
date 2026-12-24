#!/usr/bin/env node
// 從現站 (vaxmap.cdc.gov.tw) 擷取全國院所資料 → data/raw/vaxmap_raw_YYYYMMDD-HHmm.json.gz
// 名單、提供品項與「有無庫存」取自現站；看診時段取自健保署開放資料（現站標示的時段來源也是健保署）。
// 作法與限制見 docs/HARVEST.md。這是過渡方案；正式作法是由來源資料庫直接匯出 hospitals.json。
//
// 用法：node scripts/harvest.mjs
// 環境變數：
//   VAXMAP_BASE     來源網址（預設 https://vaxmap.cdc.gov.tw；測試時可指向模擬伺服器）
//   HARVEST_DELAY   每次請求間隔毫秒（預設 300；請勿調低，避免對正式站造成負擔）
//   HARVEST_MIN     最少應取得的院所數，低於此數視為失敗（預設 4000）
//   HARVEST_NHI_DIR 已下載的健保署時段檔所在目錄（預設自動下載；測試用）
//   HARVEST_UA      User-Agent（建議填入可聯絡到維運者的資訊）
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as nhiHours from './sources/nhi-hours.mjs';

const BASE = (process.env.VAXMAP_BASE || 'https://vaxmap.cdc.gov.tw').replace(/\/$/, '');
const DELAY = Math.max(0, Number(process.env.HARVEST_DELAY ?? 300));
const MIN_COUNT = Number(process.env.HARVEST_MIN ?? 4000);
const UA = process.env.HARVEST_UA || 'vaxmap-next-harvester/1.0 (scheduled snapshot; low rate)';
const OUT_DIR = 'data/raw';
const TAIWAN = [21.5, 117.5, 26.5, 122.5]; // [bottom, left, top, right]
const LAST_PAGE = 20;       // 少於此數視為已取完（現站單頁 500 筆，2026-12-24 以前為 20 筆）
const MAX_REQUESTS = 600;   // 保險絲：正常約 90 次
const MAX_MINUTES = 40;
// 來源不可信：限制單次回應大小、總傳輸量、單頁筆數與總院所數，避免異常回應吃光記憶體
const MAX_RESPONSE_BYTES = 5 * 1024 * 1024;   // 正常單次約 300 KB
const MAX_TOTAL_BYTES = 200 * 1024 * 1024;    // 正常全量約 15 MB
const MAX_PAGE_ITEMS = 2000;                  // 正常單頁 500 筆
const MAX_PRODUCTS = 40;                      // 正常 7 個品項
const MAX_RECORDS = 20000;                    // 正常約 5,100 家（與 sanitize.mjs 的 LIMITS.maxHospitals 一致）

const HOURS_CACHE = 'data/pipeline/sources/nhi-hours'; // 上次成功下載的時段檔（.gitignore，--sync 不會清掉）
const HOURS_CACHE_DAYS = 7;   // 健保署暫時連不上時，最多沿用幾天前的時段檔
const MIN_HOURS_RATIO = 0.95; // 名單至少要有這個比例對得上時段檔（2026-12-24 實測 99.7%）；其餘逐家向現站查
const VERIFY_PER_PRODUCT = 4; // 每個品項抽幾家，以單一院所 API 的庫存數字核對篩選結果

// 必要欄位：正常資料有 99% 以上的院所具備。現站改版若拿掉或改名，normalize.mjs 會把缺值當成「無庫存」「全休診」照常發布，
// 所以在這裡擋下。庫存 0 是正常值（prune 會保留），與「沒有這個欄位」不同
const MIN_FIELD_RATIO = 0.9;
const REQUIRED_FIELDS = {
  '醫事機構代碼 HospitalId': (x) => !!x.HospitalId,
  '名稱 HospitalName': (x) => !!x.HospitalName,
  '地址 Address': (x) => !!x.Address,
  '電話 Phone': (x) => !!x.Phone,
  '看診時段 FluOperationTimeData.Day1–7': (x) => [1, 2, 3, 4, 5, 6, 7].some((d) => x.FluOperationTimeData?.['Day' + d]),
  '庫存 VaccData[].VaccInventory': (x) => Array.isArray(x.VaccData) && x.VaccData.some((v) => typeof v?.VaccInventory === 'number'),
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 錯誤訊息可能夾帶來源回應片段：去除控制字元，避免偽造 GitHub Actions 的 ::workflow-command::
const logSafe = (s) => String(s).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 300);

/** 讀取回應本文，超過 max 位元組就中止 */
async function readCapped(res, max) {
  const len = Number(res.headers.get('content-length'));
  if (Number.isFinite(len) && len > max) { await res.body?.cancel(); throw new Error(`回應過大（${len} bytes，超過上限 ${max}）`); }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks = [];
  let n = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    n += value.byteLength;
    if (n > max) { await reader.cancel(); throw new Error(`回應過大（超過上限 ${max} bytes）`); }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString('utf8');
}
const started = Date.now();
let requests = 0;
let bytes = 0;
let cookie = '';

// 與瀏覽器版擷取相同的瘦身規則：去掉伺服器組好的 HTML、空值與 false，保留庫存 0
function prune(v, key) {
  if (v === null || v === undefined || v === false || v === '') return undefined;
  if (typeof v === 'string') { const s = v.replace(/<[^>]*>/g, '').trim(); return s === '' ? undefined : s; }
  if (typeof v === 'number') return v === 0 && key !== 'VaccInventory' ? undefined : v;
  if (Array.isArray(v)) return v.map((x) => { const p = prune(x, key); return p === undefined ? null : p; });
  if (typeof v === 'object') {
    const o = {};
    for (const k of Object.keys(v)) {
      if (k === '__proto__') continue; // JSON.parse 會產生這個自有鍵；指定給一般物件會改寫其原型
      if (k === 'InfoWindowMessage' || k === 'DefaultVacc' || /^Day\dStr$/.test(k)) continue;
      if (key && (k === 'HospitalId' || k === 'HospitalName')) continue;
      const p = prune(v[k], k);
      if (p !== undefined) o[k] = p;
    }
    return o;
  }
  return v;
}

const unescapeHtml = (s) => s
  .replace(/&#x([0-9a-f]{1,6});/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d{1,7});/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** 取首頁：確認連得到、帶上伺服器給的 cookie，並讀出品項目錄（篩選庫存時要用的代碼、名稱、類別） */
async function openSession() {
  const res = await fetch(BASE + '/', { headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw new Error(`首頁回應 HTTP ${res.status}`);
  const set = res.headers.getSetCookie?.() || [];
  cookie = set.map((c) => c.split(';')[0]).join('; ');
  const m = (await readCapped(res, MAX_RESPONSE_BYTES)).match(/<div id="VaccData"[^>]*>([^<]*)<\/div>/);
  let list = null;
  try { list = JSON.parse(unescapeHtml(m[1])); } catch { /* 下面統一處理 */ }
  const catalog = (Array.isArray(list) ? list : []).filter((c) => typeof c?.VaccineId === 'string' && c.VaccineId).map((c) => prune(c));
  if (!catalog.length || catalog.length > MAX_PRODUCTS) throw new Error('首頁找不到品項目錄（VaccData），現站可能已改版');
  return catalog;
}

/** 對現站送出查詢；check 檢查回應，不合格時丟出例外（會重試） */
async function post(pathname, params, check) {
  const body = new URLSearchParams(params);
  let lastErr;
  for (let attempt = 0; attempt < 4; attempt++) {
    if (requests >= MAX_REQUESTS) throw new Error(`請求數超過上限 ${MAX_REQUESTS}`);
    if (Date.now() - started > MAX_MINUTES * 60000) throw new Error(`執行超過 ${MAX_MINUTES} 分鐘`);
    try {
      requests++;
      const res = await fetch(BASE + pathname, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'X-Requested-With': 'XMLHttpRequest', // 少了這個標頭現站會回 404
          'User-Agent': UA, Referer: BASE + '/', Origin: BASE,
          ...(cookie ? { Cookie: cookie } : {}),
        },
        body,
        signal: AbortSignal.timeout(45000),
      });
      if (!res.ok) { await res.body?.cancel(); throw new Error(`HTTP ${res.status}`); }
      const text = await readCapped(res, MAX_RESPONSE_BYTES);
      bytes += text.length;
      if (bytes > MAX_TOTAL_BYTES) throw new Error(`總傳輸量超過上限 ${MAX_TOTAL_BYTES} bytes`);
      const data = JSON.parse(text);
      check(data);
      return data;
    } catch (e) {
      lastErr = e;
      if (/上限/.test(e?.message)) break; // 保險絲觸發不重試
      await sleep(3000 * (attempt + 1));
    }
  }
  throw new Error(`${pathname} 擷取失敗：${logSafe(lastErr?.message || lastErr)}`);
}

/**
 * 取回全國院所清單；給 product 時只回該品項「有庫存」的院所（後端篩選，2026-12-24 抽 16 家核對全部一致）。
 * 現站每次最多回 500 筆，並排除 ids 內的院所。ids 是「一個逗號分隔的欄位」：舊格式 ids[]=…&ids[]=… 已失效。
 */
async function list(product) {
  const what = product ? `品項「${logSafe(product.VaccineId)}」` : '院所清單';
  const got = new Map();
  for (;;) {
    const page = await post('/Home/GetHospitalData', {
      ids: [...got.keys()].join(','),
      bottom: TAIWAN[0], left: TAIWAN[1], right: TAIWAN[3], top: TAIWAN[2],
      vaccKindType: '4', matchMode: 'all',
      ...(product ? {
        'vaccLabel[0][VaccId]': product.VaccineId,
        'vaccLabel[0][VaccName]': product.AbbrVaccName || product.VaccineName || product.VaccineId,
        'vaccLabel[0][VaccType]': product.VaccKindType || '',
      } : {}),
    }, (data) => {
      if (!Array.isArray(data)) throw new Error('回應不是陣列');
      if (data.length > MAX_PAGE_ITEMS) throw new Error(`單頁 ${data.length} 筆，超過上限 ${MAX_PAGE_ITEMS}`);
    });
    let fresh = 0;
    for (const x of page) {
      // Id 必須是正整數（會被送回來源）、座標必須是數字；否則略過
      if (!x || typeof x !== 'object' || !Number.isSafeInteger(x.Id) || x.Id <= 0 ||
          typeof x.Lat !== 'number' || typeof x.Long !== 'number') continue;
      if (!got.has(x.Id)) { got.set(x.Id, prune(x)); fresh++; }
    }
    if (got.size > MAX_RECORDS) throw new Error(`院所數 ${got.size} 超過上限 ${MAX_RECORDS}`);
    await sleep(DELAY);
    if (page.length < LAST_PAGE) return got;
    // 滿滿一頁卻沒有新院所：來源沒有排除 ids，後面的院所拿不到。當成取完會少資料，所以視為失敗
    if (!fresh) throw new Error(`${what}：來源沒有排除已取得的院所（只拿到 ${got.size} 家），現站可能已改版`);
  }
}

const details = new Map();
/** 單一院所的完整資料（含庫存數字與時段）。每家一次請求，只用於抽樣核對與補少數缺漏，不可拿來抓全部 */
async function detail(id) {
  if (!details.has(id)) {
    const x = await post('/Home/GetHospitalOne', { id, vaccKindType: '4' }, (d) => {
      if (d?.Id !== id) throw new Error(`院所 ${id} 的回應不正確`);
    });
    details.set(id, prune(x));
    await sleep(DELAY);
  }
  return details.get(id);
}

/** 從陣列平均取 n 個 */
const spread = (a, n) => (a.length <= n ? a : Array.from({ length: n }, (_, i) => a[Math.floor((i * a.length) / n)]));

/** 把每家的品項補上類別與有無庫存（VaccInventory：1＝有、0＝無；本站只發布有／無） */
async function addStock(recs, catalog) {
  const offering = new Map(catalog.map((c) => [c.VaccineId, []]));
  const unknown = new Map();
  for (const x of recs.values()) {
    x.VaccData = (Array.isArray(x.VaccData) ? x.VaccData : []).filter((v) => {
      const o = offering.get(v?.VaccineId);
      if (!o) { if (v?.VaccineId) unknown.set(v.VaccineId, (unknown.get(v.VaccineId) || 0) + 1); return false; }
      o.push(x.Id);
      return true;
    });
  }
  // 不在目錄裡的品項無法查庫存。少數幾家略過；多了就是目錄或代碼改了，略過會讓整個品項消失
  for (const [id, n] of unknown) {
    if (n > 20) throw new Error(`${n} 家提供的品項「${logSafe(id)}」不在首頁的品項目錄，現站可能已改版`);
    console.log(`  略過不在品項目錄的「${logSafe(id)}」（${n} 家）`);
  }

  for (const c of catalog) {
    const ids = offering.get(c.VaccineId);
    const label = logSafe(c.AbbrVaccName || c.VaccineId);
    if (!ids.length) { console.log(`  ${label}：沒有院所提供`); continue; }
    const inStock = await list(c);
    const offers = new Set(ids);
    // 篩選條件若被忽略，會連沒提供這個品項的院所也回來
    const foreign = [...inStock.keys()].filter((id) => !offers.has(id)).length;
    if (foreign > Math.max(5, inStock.size * 0.05)) throw new Error(`「${label}」的庫存篩選回了 ${foreign} 家沒有提供此品項的院所，篩選可能已失效`);

    // 抽樣核對：有庫存、無庫存各半，一邊不夠就由另一邊補
    const yes = ids.filter((id) => inStock.has(id)), no = ids.filter((id) => !inStock.has(id));
    const nNo = Math.min(no.length, Math.max(VERIFY_PER_PRODUCT / 2, VERIFY_PER_PRODUCT - yes.length));
    const sample = [...spread(no, nNo), ...spread(yes, VERIFY_PER_PRODUCT - nNo)];
    let wrong = 0;
    for (const id of sample) {
      const v = (await detail(id)).VaccData?.find((y) => y?.VaccineId === c.VaccineId);
      if (typeof v?.VaccInventory !== 'number' || (v.VaccInventory > 0) !== inStock.has(id)) wrong++;
    }
    // 容許 1 家不同：清單與核對相隔數秒，庫存可能剛好變動
    if (wrong > 1 || wrong === sample.length) throw new Error(`「${label}」的庫存篩選與單一院所資料不一致（抽 ${sample.length} 家錯 ${wrong} 家），篩選可能已失效`);

    for (const id of ids) {
      const x = recs.get(id);
      x.VaccData = x.VaccData.map((v) => (v.VaccineId !== c.VaccineId ? v : {
        VaccineId: c.VaccineId, VaccineName: c.VaccineName, VaccKindType: c.VaccKindType, AbbrVaccName: c.AbbrVaccName,
        VaccInventory: inStock.has(id) ? 1 : 0,
      }));
    }
    console.log(`  ${label}：${ids.length} 家提供，${yes.length} 家有庫存（抽查 ${sample.length} 家，${wrong} 家不同）`);
  }
}

/** 健保署固定服務時段（代碼 → 週一..週日位元遮罩）。下載失敗或內容不完整時，沿用 HOURS_CACHE_DAYS 天內的上一份 */
function loadHours(codes) {
  const read = (dir) => {
    const s = nhiHours.load({ dir });
    if (!s) throw new Error('沒有時段檔');
    const m = new Map(s.records.map((r) => [r.code, r.hours]));
    const n = codes.filter((c) => m.has(c)).length;
    if (n < codes.length * MIN_HOURS_RATIO) throw new Error(`只有 ${n}／${codes.length} 家對得上健保署時段檔`);
    return m;
  };
  if (process.env.HARVEST_NHI_DIR) return read(process.env.HARVEST_NHI_DIR);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nhi-hours-'));
  try {
    execFileSync(process.execPath, [fileURLToPath(new URL('./sources/nhi-download.mjs', import.meta.url)), '--only', '39291', '--out', tmp],
      { stdio: 'pipe', timeout: 5 * 60000 });
    const m = read(tmp);
    fs.rmSync(HOURS_CACHE, { recursive: true, force: true });
    fs.cpSync(tmp, HOURS_CACHE, { recursive: true });
    return m;
  } catch (e) {
    const why = logSafe(`${e?.stdout || ''} ${e?.stderr || ''}`.trim() || e?.message || e);
    const at = Date.parse(JSON.parse(fs.existsSync(path.join(HOURS_CACHE, 'manifest.json'))
      ? fs.readFileSync(path.join(HOURS_CACHE, 'manifest.json'), 'utf8') : '{}').generatedAt);
    if (!(Date.now() - at < HOURS_CACHE_DAYS * 86400000)) throw new Error(`健保署看診時段取得失敗：${why}`);
    console.log(`  健保署看診時段取得失敗（${why}），沿用 ${new Date(at).toISOString()} 下載的版本`);
    return read(HOURS_CACHE);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** 補上看診時段；時段檔沒有的少數院所逐家向現站查 */
async function addHours(recs) {
  const all = [...recs.values()];
  const hours = loadHours(all.map((x) => String(x.HospitalId || '')));
  let asked = 0;
  for (const x of all) {
    const h = hours.get(x.HospitalId);
    const src = h ? Object.fromEntries(h.map((v, i) => ['Day' + (i + 1), v])) : (asked++, (await detail(x.Id)).FluOperationTimeData);
    x.FluOperationTimeData = {};
    for (let d = 1; d <= 7; d++) if (src?.['Day' + d]) x.FluOperationTimeData['Day' + d] = src['Day' + d];
  }
  console.log(`  看診時段：${all.length - asked} 家取自健保署，${asked} 家向現站查詢`);
}

async function main() {
  console.log(`來源 ${BASE}，間隔 ${DELAY} ms`);
  const catalog = await openSession();
  const recs = await list();
  console.log(`  院所清單：${recs.size} 家，${requests} 次請求`);
  if (recs.size < MIN_COUNT) throw new Error(`只取得 ${recs.size} 家，低於門檻 ${MIN_COUNT}，視為失敗`);
  await addHours(recs);
  await addStock(recs, catalog);
  const all = [...recs.values()];
  for (const [label, has] of Object.entries(REQUIRED_FIELDS)) {
    const n = all.filter(has).length;
    if (n < all.length * MIN_FIELD_RATIO) throw new Error(`只有 ${n}／${all.length} 家有「${label}」，現站回應格式可能已改變，視為失敗`);
  }

  const now = new Date();
  const stamp = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei', dateStyle: 'short', timeStyle: 'short' })
    .format(now).replace(/[-:]/g, '').replace(' ', '-');
  const out = { harvestedAt: now.toISOString(), source: BASE, count: recs.size, catalog, hospitals: all };
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const file = path.join(OUT_DIR, `vaxmap_raw_${stamp}.json.gz`);
  fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(out)));
  console.log(`完成：${recs.size} 家，${requests} 次請求，${(bytes / 1e6).toFixed(0)} MB，` +
    `${((Date.now() - started) / 60000).toFixed(1)} 分鐘 → ${file}`);
}

main().catch((e) => { console.error('擷取失敗：' + logSafe(e?.message || e)); if (e?.cause) console.error('  原因：', logSafe(e.cause?.code || e.cause)); process.exit(1); });
