#!/usr/bin/env node
// public/data/hospitals.json → public/data/summary.json ＋ public/data/sites/{5 碼縣市代碼}.json
// 契約見 docs/DATA_SCHEMA.md「summary.json 與 sites/*.json」。
//
// 為什麼要有這兩種檔：hospitals.json 整份約 2 MB，新官網疫苗頁與 LINE 疾管家只需要「某縣市的院所精簡欄位」與全國計數；
// 切成每縣市一個小檔（約 10–150 KB）後，消費者不必下載、解析整包。新官網原型原本在它自己的建置時切檔
// （new_cdc_prototype 的 scripts/lib/vaxmap.mjs），改由本 repo 發布後，兩邊的輸出必須逐位元相同（驗收條件），
// 所以這裡的驗證、白名單、center 計算、欄位順序都照該檔移植；改規則時兩邊要一起改。
//
// 用法：node scripts/build-summary.mjs [hospitals.json 路徑] [輸出資料夾]
//       預設 public/data/hospitals.json → public/data/（summary.json、sites/）
// 呼叫時機：normalize.mjs 之後（update-data、publish-data.sh），以及部署時 keep-live-data 決定採用哪份 hospitals.json 之後（deploy.yml）。
// 將來的 scripts/merge.mjs 直接 import { buildSummary, writeSummary } 即可，不需經過檔案。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const COUNTIES_FILE = path.join(ROOT, 'data/counties.json');

/** 群組 → 品項 id；與 hospitals.json 的 vaccines[].group 相同（tests/summary.test.mjs 會對照）。新官網的 vaxsites-rules.js 用同一份 */
export const GROUP_PRODUCTS = { flu: ['flu'], covid: ['mod_adult', 'mod_child', 'novavax'], pcv: ['pcv20', 'pcv21'], antiviral: ['antiviral'] };
export const GROUPS = Object.keys(GROUP_PRODUCTS);
export const PRODUCTS = Object.values(GROUP_PRODUCTS).flat();
/** 臺澎金馬（含連江、蘭嶼、彭佳嶼）的經緯度外框 */
export const TW_BOUNDS = { latMin: 21.7, latMax: 26.5, lngMin: 118.0, lngMax: 122.4 };
export const MAX_AGE_HOURS = 36;

// 醫事機構代碼 10 碼；同一代碼的分院區另加 1 個英文字母（0101090517a、0433050018B），必須原樣保留，不可截成 10 碼
const CODE_RE = /^[0-9A-Z]{10}[A-Za-z]?$/;
const TEL_RE = /^[0-9()\-#~＃ ,、或轉分機]{6,40}$/;
const LATIN_RE = /^[A-Za-z0-9 '.,()-]+$/;
const CTRL_RE = new RegExp("[\\u0000-\\u001f\\u007f-\\u009f\\u200b-\\u200f\\u2028-\\u202e\\u2060-\\u206f\\ufeff]", "g");

function cleanText(v, max) {
  if (typeof v !== 'string') return null;
  const c = v.normalize('NFKC').replace(CTRL_RE, '').replace(/\s+/g, ' ').trim();
  if (!c || [...c].length > max || /[<>]/.test(c)) return null;
  return c;
}
function cleanLatin(v, max) {
  if (typeof v !== 'string') return null;
  const c = v.replace(/\s+/g, ' ').trim();
  return c && c.length <= max && LATIN_RE.test(c) ? c : null;
}
function cleanTel(v) {
  const c = cleanText(v, 40);
  return c && TEL_RE.test(c) && /\d{6,}/.test(c.replace(/[^\d]/g, '')) ? c : null;
}
function cleanHttpsUrl(v) {
  if (typeof v !== 'string' || v.length > 300) return null;
  try {
    const u = new URL(v);
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.href;
  } catch {
    return null;
  }
}

/**
 * 一列院所 → 精簡列；不合格回 { error }。欄位與順序：
 *   id, code, name, city, dist, addr, tel, lat, lng, hours[7], stock, nameEn?, distEn?, apptTel?, apptUrl?
 * （city 在輸出檔裡拿掉：檔案本身就是一個縣市。note、addrEn、cityEn 不收：清單用不到。）
 * stock 沒有任何品項的院所視為不合格——它不提供任何疫苗或藥劑，列在清單裡只會讓民眾白跑。
 */
export function toSite(h, cityNames) {
  if (!h || typeof h !== 'object' || Array.isArray(h)) return { error: '不是物件' };
  if (!Number.isSafeInteger(h.id) || h.id <= 0 || h.id > 9999999999) return { error: 'id 不是 1–10 位正整數' };
  if (typeof h.code !== 'string' || !CODE_RE.test(h.code)) return { error: 'code 不是 10 碼醫事機構代碼（分院區可加 1 個英文字母）' };
  const name = cleanText(h.name, 80);
  if (!name) return { error: 'name 不合法' };
  if (typeof h.city !== 'string' || !cityNames.has(h.city)) return { error: `city 不是 22 縣市之一：${String(h.city).slice(0, 10)}` };
  const dist = cleanText(h.dist, 20);
  if (!dist) return { error: 'dist 不合法' };
  const addr = cleanText(h.addr, 160);
  if (!addr) return { error: 'addr 不合法' };
  const tel = cleanTel(h.tel);
  if (!tel) return { error: 'tel 不合法' };
  const { latMin, latMax, lngMin, lngMax } = TW_BOUNDS;
  if (typeof h.lat !== 'number' || !Number.isFinite(h.lat) || h.lat < latMin || h.lat > latMax) return { error: 'lat 不在臺灣範圍' };
  if (typeof h.lng !== 'number' || !Number.isFinite(h.lng) || h.lng < lngMin || h.lng > lngMax) return { error: 'lng 不在臺灣範圍' };
  if (!Array.isArray(h.hours) || h.hours.length !== 7 || !h.hours.every((x) => Number.isInteger(x) && x >= 0 && x <= 7)) return { error: 'hours 不是 7 個 0–7 的整數' };
  if (!h.stock || typeof h.stock !== 'object' || Array.isArray(h.stock)) return { error: 'stock 不是物件' };
  const stock = {};
  for (const [k, v] of Object.entries(h.stock)) {
    if (!PRODUCTS.includes(k)) return { error: `stock 有未知品項：${k.slice(0, 20)}` };
    if (v !== 0 && v !== 1) return { error: `stock.${k} 不是 0 或 1` };
    stock[k] = v;
  }
  if (!Object.keys(stock).length) return { error: 'stock 沒有任何品項' };
  const out = { id: h.id, code: h.code, name, city: h.city, dist, addr, tel, lat: Math.round(h.lat * 1e6) / 1e6, lng: Math.round(h.lng * 1e6) / 1e6, hours: [...h.hours], stock };
  const nameEn = cleanLatin(h.nameEn, 160);
  if (nameEn) out.nameEn = nameEn;
  const distEn = cleanLatin(h.distEn, 40);
  if (distEn) out.distEn = distEn;
  if (h.apptTel != null) {
    const t = cleanTel(h.apptTel);
    if (t && t !== tel) out.apptTel = t;
  }
  if (h.apptUrl != null) {
    const u = cleanHttpsUrl(h.apptUrl);
    if (u) out.apptUrl = u;
  }
  return { value: out };
}

const productsOf = (g) => GROUP_PRODUCTS[g] ?? [];
export const offers = (s, g) => productsOf(g).some((p) => s?.stock?.[p] === 0 || s?.stock?.[p] === 1);
export const inStock = (s, g) => productsOf(g).some((p) => s?.stock?.[p] === 1);

export function readCounties(file = COUNTIES_FILE) {
  const list = JSON.parse(fs.readFileSync(file, 'utf8')).counties;
  if (!Array.isArray(list) || list.length !== 22) throw new Error('縣市主檔應有 22 個縣市');
  return list;
}

/**
 * 純函式：hospitals.json 內容 → { summary, files: { [code]: 縣市檔內容 }, dropped, droppedSample }。不碰檔案系統。
 * generatedAt 取 data.meta.generatedAt 原字串，三種檔案（hospitals／summary／sites）時間一致，消費者可用它判斷是否同一次快照。
 * 不合格的列丟掉（dropped，不是整份拒收）：hospitals.json 已經過 sanitize.mjs，正常只會丟掉 stock 為空的院所。
 */
export function buildSummary(data, { counties = readCounties() } = {}) {
  if (!data || !Array.isArray(data.hospitals) || typeof data.meta?.generatedAt !== 'string') throw new Error('hospitals.json 格式不正確');
  const generatedAt = data.meta.generatedAt;
  const cityNames = new Set(counties.map((c) => c.name));
  const byCity = new Map();
  const seen = new Set();
  let dropped = 0;
  const droppedSample = [];
  for (const [i, h] of data.hospitals.entries()) {
    const r = toSite(h, cityNames);
    if (r.value && seen.has(r.value.id)) r.error = `id 重複：${r.value.id}`;
    if (r.error) {
      dropped++;
      if (droppedSample.length < 10) droppedSample.push(`#${i} id=${h?.id}：${r.error}`);
      continue;
    }
    seen.add(r.value.id);
    if (!byCity.has(r.value.city)) byCity.set(r.value.city, []);
    byCity.get(r.value.city).push(r.value);
  }
  const zero = () => Object.fromEntries(GROUPS.map((g) => [g, 0]));
  const offer = zero();
  const stocked = zero();
  const byCounty = {};
  const files = {};
  let count = 0;
  for (const c of counties) {
    const list = (byCity.get(c.name) ?? []).sort((a, b) => a.id - b.id);
    const o = zero();
    const k = zero();
    for (const s of list)
      for (const g of GROUPS) {
        if (offers(s, g)) o[g]++;
        if (inStock(s, g)) k[g]++;
      }
    for (const g of GROUPS) {
      offer[g] += o[g];
      stocked[g] += k[g];
    }
    count += list.length;
    // center：該縣市院所座標平均（小數 3 位≈100 公尺），供「用我的位置」但尚未選縣市時挑最近的縣市
    const avg = (key) => Math.round((list.reduce((a, s) => a + s[key], 0) / list.length) * 1e3) / 1e3;
    byCounty[c.code] = { name: c.name, nameEn: c.nameEn, count: list.length, offer: o, inStock: k, center: list.length ? [avg('lat'), avg('lng')] : null, path: list.length ? `/data/sites/${c.code}.json` : null };
    if (list.length) files[c.code] = { code: c.code, name: c.name, nameEn: c.nameEn, generatedAt, count: list.length, sites: list.map(({ city: _c, ...row }) => row) };
  }
  const summary = { generatedAt, count, dropped, maxAgeHours: MAX_AGE_HOURS, groups: GROUP_PRODUCTS, offer, inStock: stocked, byCounty };
  return { summary, files, dropped, droppedSample };
}

/** 寫出 summary.json 與 sites/*.json（minified）。先清掉 sites/ 內舊的 *.json：縣市變成沒有院所時，不能留著上一版的檔案 */
export function writeSummary({ summary, files }, outDir) {
  const sitesDir = path.join(outDir, 'sites');
  fs.mkdirSync(sitesDir, { recursive: true });
  for (const f of fs.readdirSync(sitesDir)) if (/^\d{5}\.json$/.test(f)) fs.rmSync(path.join(sitesDir, f));
  for (const [code, body] of Object.entries(files)) fs.writeFileSync(path.join(sitesDir, `${code}.json`), JSON.stringify(body));
  fs.writeFileSync(path.join(outDir, 'summary.json'), JSON.stringify(summary));
}

/** 檔案 → 檔案：CLI 與其他腳本共用 */
export function buildSummaryFiles(hospitalsFile = path.join(ROOT, 'public/data/hospitals.json'), outDir = path.join(ROOT, 'public/data')) {
  const r = buildSummary(JSON.parse(fs.readFileSync(hospitalsFile, 'utf8')));
  writeSummary(r, outDir);
  return r;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const r = buildSummaryFiles(process.argv[2] || undefined, process.argv[3] || undefined);
    const logSafe = (s) => String(s).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 300);
    console.log(`summary.json：${r.summary.count} 家（丟棄 ${r.dropped}），${Object.keys(r.files).length} 個縣市檔，資料時間 ${r.summary.generatedAt}`);
    for (const d of r.droppedSample) console.log(`  丟棄 ${logSafe(d)}`);
  } catch (e) {
    console.error(`產生 summary 失敗：${e.message}`);
    process.exit(1);
  }
}
