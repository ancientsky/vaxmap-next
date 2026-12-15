// 來源 adapter：衛生局修正層（預約電話、預約網址、備註）。
//
// 為什麼要有這層：健保署名冊沒有「預約方式」，合約院所檔（待確認）可能也沒有；最清楚的是轄區衛生局。
// 規劃由新官網後台讓衛生局帳號修改轄區院所（審核流程同其他內容），後台匯出成下列 JSON；
// 在後台做好之前，可由維運人員依衛生局來函手動編修這個檔案（每筆記錄誰、何時改，方便追溯）。
//
// 安全：
//   - 只接受白名單欄位 apptTel、apptUrl、note；其他欄位（名稱、地址、庫存…）一律忽略——
//     那些有正本來源，衛生局發現錯誤應回報正本單位修正，而不是在這裡蓋掉（否則下次正本更新就看不出差異）。
//   - apptUrl 只收 https（sanitize.mjs 的 cleanHttpsUrl）；若檔案有 allowedHosts，網址主機必須是其中之一或其子網域。
//
// 檔案格式（預設 data/pipeline/overrides.json，或環境變數 OVERRIDES_FILE）：
// {
//   "allowedHosts": ["gov.tw", "org.tw", "com.tw"],          // 選填
//   "overrides": [
//     { "code": "0102020011", "apptUrl": "https://…", "note": "…", "updatedAt": "2026-12-14T09:00:00+08:00", "by": "高雄市政府衛生局" }
//   ]
// }
import fs from 'node:fs';
import { normCode, logSafe } from './util.mjs';
import { cleanHttpsUrl, cleanTel, cleanText, LIMITS } from '../sanitize.mjs';

export const SOURCE = 'overrides';
export const DEFAULT_OVERRIDES_FILE = 'data/pipeline/overrides.json';
export const ALLOWED_FIELDS = ['apptTel', 'apptUrl', 'note'];
const MAX_BYTES = 5 * 1024 * 1024;

const hostAllowed = (url, hosts) => {
  if (!hosts?.length) return true;
  const h = new URL(url).hostname.toLowerCase();
  return hosts.some((a) => h === a || h.endsWith('.' + a));
};

export function load({ file = process.env.OVERRIDES_FILE || DEFAULT_OVERRIDES_FILE } = {}) {
  if (!fs.existsSync(file)) return { source: SOURCE, unavailable: `沒有衛生局修正檔（${logSafe(file)}），略過` };
  if (fs.statSync(file).size > MAX_BYTES) throw new Error(`${file} 過大`);
  const j = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!Array.isArray(j?.overrides)) throw new Error(`${file} 需要 overrides 陣列`);
  const hosts = Array.isArray(j.allowedHosts) ? j.allowedHosts.filter((s) => typeof s === 'string').map((s) => s.toLowerCase()) : [];
  const warnings = [];
  const byCode = new Map();
  let latest = null;
  for (const o of j.overrides) {
    const code = normCode(o?.code);
    if (!code) { warnings.push(`修正檔代碼不合格：${logSafe(o?.code).slice(0, 20)}`); continue; }
    const updatedAt = typeof o.updatedAt === 'string' && Number.isFinite(Date.parse(o.updatedAt)) ? new Date(Date.parse(o.updatedAt)).toISOString() : null;
    if (!updatedAt) { warnings.push(`${code} 缺少 updatedAt（每筆修正都要記時間，才能追溯），略過`); continue; }
    const rec = { code, fetchedAt: updatedAt, by: cleanText(o.by, 60) || '' };
    for (const k of Object.keys(o)) {
      if (!['code', 'updatedAt', 'by', ...ALLOWED_FIELDS].includes(k)) warnings.push(`${code} 欄位 ${logSafe(k).slice(0, 20)} 不在白名單（${ALLOWED_FIELDS.join('、')}），忽略`);
    }
    if (o.apptTel !== undefined) {
      const t = cleanTel(o.apptTel);
      if (t) rec.apptTel = t; else warnings.push(`${code} 預約電話不合格，忽略`);
    }
    if (o.apptUrl !== undefined) {
      const u = cleanHttpsUrl(o.apptUrl);
      if (u && hostAllowed(u, hosts)) rec.apptUrl = u; else warnings.push(`${code} 預約網址不合格（只收 https${hosts.length ? '、且須在 allowedHosts 內' : ''}），忽略`);
    }
    if (o.note !== undefined) {
      const n = cleanText(o.note, LIMITS.note);
      if (n) rec.note = n;
    }
    if (!latest || updatedAt > latest) latest = updatedAt;
    byCode.set(code, { ...byCode.get(code), ...rec });
  }
  return { source: SOURCE, fetchedAt: latest, perRecordFetchedAt: true, files: [file], records: [...byCode.values()], warnings };
}
