// 來源 adapter（預留介面，尚未接上實際系統）：疾管署合約院所與提供品項。
//
// 現況：「合約院所」與「每家提供哪些品項」實際存在哪個署內系統（預防接種資訊系統 NIIS 或其他）**尚未確認**，
// 欄位、能否排程匯出、頻率也未確認。所以這裡不臆測任何 API，只定義「匯出檔長什麼樣子我們就接得上」的介面契約；
// 資訊室確認系統後，只要讓該系統排程輸出下列格式的檔案、把路徑設在環境變數，合併程式就會自動改用它，
// harvest 不再負責名單與品項。
//
// 介面契約（JSON，UTF-8）：
// {
//   "exportedAt": "2026-12-14T06:00:00+08:00",       // 匯出時間（ISO 8601，必填）
//   "records": [
//     {
//       "code": "0102020011",                         // 醫事機構代碼（10 碼，分院區加 1 碼英文字母，大小寫保留；必填）
//       "products": ["flu", "pcv20", "antiviral"],    // 提供品項，值為 hospitals.json vaccines[].id（必填，可為空陣列）
//       "apptTel": "(07)5552565",                     // 選填：預約電話
//       "apptUrl": "https://…",                       // 選填：預約網址，只收 https
//       "note": "…"                                   // 選填：給民眾看的備註
//     }
//   ]
// }
// 名單上沒有的院所＝非合約院所（不出現在地圖上）。
//
// 環境變數：NIIS_CONTRACT_EXPORT＝匯出檔路徑（未設定 → 回傳 null，合併程式退回 harvest）。
import fs from 'node:fs';
import { normCode, logSafe } from './util.mjs';
import { cleanHttpsUrl, cleanTel, cleanText, LIMITS } from '../sanitize.mjs';

export const SOURCE = 'niis-contract';
const MAX_BYTES = 50 * 1024 * 1024;
const PRODUCT_RE = /^[a-z0-9_]{1,32}$/;

/** @returns {{ source, fetchedAt, records, warnings } | { source, unavailable: string }} */
export function load({ file = process.env.NIIS_CONTRACT_EXPORT } = {}) {
  if (!file) return { source: SOURCE, unavailable: '未設定 NIIS_CONTRACT_EXPORT（署內合約院所匯出尚未就緒，沿用 harvest）' };
  if (!fs.existsSync(file)) return { source: SOURCE, unavailable: `找不到 NIIS_CONTRACT_EXPORT 指定的檔案：${logSafe(file)}` };
  if (fs.statSync(file).size > MAX_BYTES) throw new Error(`${file} 過大`);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const exportedAt = typeof j?.exportedAt === 'string' && Number.isFinite(Date.parse(j.exportedAt)) ? new Date(Date.parse(j.exportedAt)).toISOString() : null;
  if (!exportedAt || !Array.isArray(j.records)) throw new Error(`${file} 不符合介面契約（需要 exportedAt 與 records 陣列，見 scripts/sources/niis-contract.mjs）`);
  const warnings = [];
  const records = [];
  for (const r of j.records) {
    const code = normCode(r?.code);
    if (!code) { warnings.push(`合約院所代碼不合格：${logSafe(r?.code).slice(0, 20)}`); continue; }
    if (!Array.isArray(r.products)) { warnings.push(`${code} products 不是陣列`); continue; }
    const rec = { code, products: [...new Set(r.products.filter((p) => typeof p === 'string' && PRODUCT_RE.test(p)))] };
    if (r.apptTel !== undefined && cleanTel(r.apptTel)) rec.apptTel = cleanTel(r.apptTel);
    if (r.apptUrl !== undefined && cleanHttpsUrl(r.apptUrl)) rec.apptUrl = r.apptUrl;
    if (typeof r.note === 'string' && cleanText(r.note, LIMITS.note)) rec.note = cleanText(r.note, LIMITS.note);
    records.push(rec);
  }
  return { source: SOURCE, fetchedAt: exportedAt, files: [file], records, warnings };
}
