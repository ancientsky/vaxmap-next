// 來源 adapter（過渡用）：把現行擷取流程（scripts/harvest.mjs → scripts/normalize.mjs）產生的 hospitals.json
// 包成統一中介格式。在署內合約院所檔與庫存匯出就緒前，它是「合約院所名單、提供品項、庫存、預約資訊、座標」的來源。
//
// 為什麼讀 normalize 的輸出而不是原始擷取檔：normalize.mjs 已經做完品項對照、去重、清理（sanitize.mjs），
// 重做一次只會多一份要同步的規則。這個 adapter 只做「換包裝」，不改內容。
import fs from 'node:fs';
import { sanitizeDataset } from '../sanitize.mjs';

export const SOURCE = 'harvest';
export const DEFAULT_HARVEST_FILE = 'public/data/hospitals.json';

const MAX_BYTES = 20 * 1024 * 1024;

/**
 * @param {{ file?: string, now?: number }} [opts]
 * @returns {{ source, fetchedAt, records, vaccines, groups, meta } | null}
 */
export function load({ file = process.env.HARVEST_FILE || DEFAULT_HARVEST_FILE, now } = {}) {
  if (!fs.existsSync(file)) return null;
  if (fs.statSync(file).size > MAX_BYTES) throw new Error(`${file} 過大`);
  // 再過一次 sanitize：這份檔可能來自 data 分支（別台機器產生），一律視為不可信
  const d = sanitizeDataset(JSON.parse(fs.readFileSync(file, 'utf8')), now ? { now } : {});
  const records = d.hospitals.map((h) => {
    const r = { code: h.code, id: h.id, name: h.name, city: h.city, dist: h.dist, addr: h.addr, tel: h.tel, lat: h.lat, lng: h.lng, hours: h.hours, stock: h.stock };
    for (const k of ['apptTel', 'apptUrl', 'note']) if (h[k] !== undefined) r[k] = h[k];
    // 名單上有就代表是合約院所；提供品項＝stock 的鍵
    r.products = Object.keys(h.stock);
    return r;
  });
  return { source: SOURCE, fetchedAt: d.meta.generatedAt, files: [file], records, vaccines: d.vaccines, groups: d.groups, meta: d.meta, warnings: [] };
}
