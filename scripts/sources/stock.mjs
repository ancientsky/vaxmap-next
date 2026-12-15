// 來源 adapter（預留介面，尚未接上實際系統）：疫苗與防疫藥品庫存「有／無」。
//
// 現況：現站庫存數字來自哪個署內系統（疫苗與防疫藥品配撥／庫存系統或其他）**尚未確認**，
// 匯出頻率也未確認（其他文件假設每 15 分鐘，未經資訊室證實）。所以這裡只定義介面契約，不臆測 API。
//
// 介面契約（JSON，UTF-8）：
// {
//   "exportedAt": "2026-12-14T10:15:00+08:00",     // 匯出時間（ISO 8601，必填）；地圖上「資料時間」以這個為準
//   "records": [
//     { "code": "0102020011", "stock": { "flu": 1, "pcv20": 0 } }   // 1＝有庫存、0＝無；只放有提供的品項
//   ]
// }
// 只收有／無（0／1）：大於 0 的數字一律轉成 1，原始數量不進入任何公開檔案（與現行 normalize.mjs 一致；
// 為什麼不公開數量：數字會讓民眾以為「還剩 3 劑就保證打得到」，且庫存數字在院所端未必即時）。
//
// 環境變數：STOCK_EXPORT＝匯出檔路徑（未設定 → 回傳 unavailable，合併程式退回 harvest 的庫存）。
import fs from 'node:fs';
import { normCode, logSafe } from './util.mjs';

export const SOURCE = 'stock';
const MAX_BYTES = 50 * 1024 * 1024;
const PRODUCT_RE = /^[a-z0-9_]{1,32}$/;

export function load({ file = process.env.STOCK_EXPORT } = {}) {
  if (!file) return { source: SOURCE, unavailable: '未設定 STOCK_EXPORT（署內庫存匯出尚未就緒，沿用 harvest）' };
  if (!fs.existsSync(file)) return { source: SOURCE, unavailable: `找不到 STOCK_EXPORT 指定的檔案：${logSafe(file)}` };
  if (fs.statSync(file).size > MAX_BYTES) throw new Error(`${file} 過大`);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  const exportedAt = typeof j?.exportedAt === 'string' && Number.isFinite(Date.parse(j.exportedAt)) ? new Date(Date.parse(j.exportedAt)).toISOString() : null;
  if (!exportedAt || !Array.isArray(j.records)) throw new Error(`${file} 不符合介面契約（需要 exportedAt 與 records 陣列，見 scripts/sources/stock.mjs）`);
  const warnings = [];
  const records = [];
  for (const r of j.records) {
    const code = normCode(r?.code);
    if (!code || !r.stock || typeof r.stock !== 'object' || Array.isArray(r.stock)) { warnings.push(`庫存資料不合格：${logSafe(r?.code).slice(0, 20)}`); continue; }
    const stock = {};
    for (const [k, v] of Object.entries(r.stock)) {
      if (!PRODUCT_RE.test(k) || typeof v !== 'number' || !Number.isFinite(v)) continue;
      stock[k] = v > 0 ? 1 : 0;
    }
    records.push({ code, stock });
  }
  return { source: SOURCE, fetchedAt: exportedAt, files: [file], records, warnings };
}
