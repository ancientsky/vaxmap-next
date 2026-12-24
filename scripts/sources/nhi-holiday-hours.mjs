// 來源 adapter：健保署「全民健康保險特約院所特定假期服務時段」（data.gov.tw 39334）。不定期（超過 3 日的假期前更新）。
// 提供：連假期間逐日看診時段。春節、連假正逢流感高峰，民眾最常問「連假哪裡有開」。
//
// 欄位依 data.gov.tw 主要欄位說明：醫事機構代號、醫事機構名稱、業務組別、特約類別、特定節日、
// 節日看診時段-上午、節日看診時段-下午、節日看診時段-晚上、機構開業狀況。
// 「特定節日」為假期起日；三個時段欄各為逐日一碼（最多 15 天），N＝開診、Y＝休診（已由資料集說明確認）。
// 實際檔的欄名用全形「－」（2026-12-24 確認），mapColumns 比對時不分全形半形。
// 「特定節日」的日期格式（西元／民國）「待以實際檔驗證」，parseDate 兩種都收。
//
// 前端契約（hospitals.json）沒有連假欄位，前端也不能改；所以這份資料只寫進側檔 holiday-hours.json，
// 供日後前端或新官網使用（見 docs/PIPELINE.md 的輸出清單）。
import { readTable, mapColumns, normCode, parseDate, logSafe } from './util.mjs';
import { findFiles, fetchedAtFor, DEFAULT_NHI_DIR } from './nhi-common.mjs';

export const SOURCE = 'nhi-holiday-hours';
const MAX_DAYS = 15;

const COLUMNS = {
  code: ['醫事機構代號', '醫事機構代碼'],
  name: ['醫事機構名稱'],
  start: ['特定節日'],
  am: ['節日看診時段-上午'],
  pm: ['節日看診時段-下午'],
  eve: ['節日看診時段-晚上'],
  status: ['機構開業狀況', '開業狀況'],
};

const DAY_MS = 86400000;
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/** 三個時段字串 → [{ date, hours }]（hours 同 hours[] 的位元遮罩） */
export function holidayDays(start, am, pm, eve) {
  const parts = [am, pm, eve].map((s) => String(s ?? '').trim().toUpperCase());
  if (parts.some((s) => s && !/^[YN]+$/.test(s))) return null;
  const n = Math.min(MAX_DAYS, Math.max(...parts.map((s) => s.length)));
  if (!n) return null;
  const days = [];
  for (let i = 0; i < n; i++) {
    const bits = (parts[0][i] === 'N' ? 1 : 0) | (parts[1][i] === 'N' ? 2 : 0) | (parts[2][i] === 'N' ? 4 : 0);
    days.push({ date: addDays(start, i), hours: bits });
  }
  return days;
}

export function load({ dir = process.env.NHI_DIR || DEFAULT_NHI_DIR } = {}) {
  const [f] = findFiles(dir, 'holiday-hours');
  if (!f) return null;
  const { header, rows } = readTable(f.file);
  const col = mapColumns(header, COLUMNS, { file: f.file, required: ['code', 'start', 'am', 'pm', 'eve'] });
  const warnings = [];
  const byCode = new Map();
  for (const r of rows) {
    const code = normCode(r[col.code]);
    if (!code) { warnings.push(`醫事機構代號不合格：${logSafe(r[col.code]).slice(0, 20)}`); continue; }
    const start = parseDate(r[col.start]);
    if (!start) { warnings.push(`${code} 特定節日日期不合格：${logSafe(r[col.start]).slice(0, 20)}`); continue; }
    const days = holidayDays(start, r[col.am], r[col.pm], r[col.eve]);
    if (!days) { warnings.push(`${code} 節日看診時段格式不合格`); continue; }
    const rec = byCode.get(code) || { code, holidays: [] };
    rec.holidays.push({ start, days });
    rec.holidays.sort((a, b) => a.start.localeCompare(b.start));
    byCode.set(code, rec);
  }
  return { source: SOURCE, fetchedAt: fetchedAtFor(dir, f.id, f.file), files: [f.file], records: [...byCode.values()], warnings };
}
