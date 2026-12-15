#!/usr/bin/env node
// 合併各來源 → hospitals.json（前端契約不變，見 docs/DATA_SCHEMA.md）＋ 欄位來源側檔 ＋ 異動紀錄 ＋ 品質閘門。
// 整體說明、每一步怎麼單獨重跑、失敗怎麼處理：docs/PIPELINE.md。
//
// 用法：node scripts/merge.mjs [--dry-run]
//   --dry-run  只產生報告（gates.json、changes.*、geocode-pending.json），不寫 hospitals.json 與狀態檔
//
// 結束碼：0 成功（或閘門通過的 dry-run）；1 程式或來源檔錯誤；2 品質閘門未通過（不發布、沿用上一版）
//
// 為什麼以醫事機構代碼合併、而不是現站內部 Id：內部 Id 是現站資料庫的流水號，換系統就變；
// 醫事機構代碼是健保署核發、全國唯一、各系統（健保、接種、庫存）都認得的鍵。
// 前端契約仍需要整數 id（深連結 ?id= 用），所以另存一份「代碼 → id」對照（state/ids.json）：
// 既有院所沿用現站 Id（舊連結不失效），新院所從最大值往上編，之後永遠不變。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sanitizeDataset } from './sanitize.mjs';
import { romanizeHospital } from './romanize.mjs';
import { cityDist, readJson, logSafe, normForCompare, telDigits } from './sources/util.mjs';
import { addrKey } from './sources/geocode.mjs';
import { runGates, gateConfig, gateMessage, notify } from './sources/gates.mjs';
import * as nhiInstitutions from './sources/nhi-institutions.mjs';
import * as nhiHours from './sources/nhi-hours.mjs';
import * as nhiHoliday from './sources/nhi-holiday-hours.mjs';
import * as harvest from './sources/harvest.mjs';
import * as niisContract from './sources/niis-contract.mjs';
import * as stock from './sources/stock.mjs';
import * as geocode from './sources/geocode.mjs';
import * as overrides from './sources/overrides.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_PRIORITY = readJson(path.join(HERE, 'sources/priority.json'));
const ADAPTERS = { 'nhi-institutions': nhiInstitutions, 'nhi-hours': nhiHours, 'nhi-holiday-hours': nhiHoliday, harvest, 'niis-contract': niisContract, stock, geocode, overrides };

const available = (s) => !!s && !s.unavailable && Array.isArray(s.records);
const nonEmpty = (v) => typeof v === 'string' ? v.trim() !== '' : v !== undefined && v !== null;

/**
 * 讀所有來源。adapter 丟出例外（檔案在但格式不對）視為致命錯誤：寧可停下來讓人看，
 * 也不要默默退回舊來源——那樣異動紀錄會出現大量「改名」「改地址」，反而更難判斷。
 * @param {object} [opts] 各 adapter 的參數，鍵為來源名稱
 */
export function loadSources(opts = {}) {
  const out = {};
  for (const [name, mod] of Object.entries(ADAPTERS)) {
    try {
      out[name] = mod.load(opts[name] || {}) ?? { source: name, unavailable: '沒有來源檔' };
    } catch (e) {
      throw new Error(`來源 ${name} 讀取失敗：${e?.message || e}`);
    }
  }
  return out;
}

/**
 * 合併（純函式，不讀寫檔案；測試直接呼叫）。
 * @param {{ sources: object, priority?: object, idMap?: object, today?: string }} args
 * @returns {{ draft, provenance, closed, pendingGeocode, idMap, holiday, warnings, sourceStatus }}
 */
export function mergeSources({ sources, priority = DEFAULT_PRIORITY, idMap = {} }) {
  const warnings = [];
  const idx = {};
  for (const [name, s] of Object.entries(sources)) {
    if (!available(s) || name === 'geocode') continue;
    idx[name] = new Map(s.records.map((r) => [r.code, r]));
  }
  const timeOf = (name, rec) => (sources[name]?.perRecordFetchedAt && rec?.fetchedAt) || sources[name]?.fetchedAt || null;
  const prov = (name, rec) => ({ source: name, fetchedAt: timeOf(name, rec) });

  // 合約院所名單：依序取第一個可用來源的完整名單
  const memberSource = priority.membership.find((n) => idx[n]);
  if (!memberSource) throw new Error(`沒有可用的合約院所名單來源（依序找過：${priority.membership.join('、')}）`);
  const catalog = sources.harvest;
  if (!available(catalog) || !catalog.vaccines) throw new Error('品項目錄（vaccines／groups）目前取自 harvest 來源，但 harvest 不可用');

  // id 對照：既有對照 → harvest 的現站 Id → 新編號
  const ids = { ...idMap };
  let maxId = Math.max(0, ...Object.values(ids), ...(idx.harvest ? [...idx.harvest.values()].map((r) => r.id || 0) : []));
  const usedIds = new Set(Object.values(ids));

  const hospitals = [];
  const provenance = {};
  const closed = [];
  const pendingGeocode = [];
  const holiday = {};
  const pick = (field, code) => {
    for (const name of priority.fields[field] || []) {
      const rec = idx[name]?.get(code);
      if (rec && nonEmpty(rec[field])) return { value: rec[field], name, rec };
    }
    return null;
  };

  for (const member of sources[memberSource].records) {
    const { code } = member;
    const nhiI = idx['nhi-institutions']?.get(code);
    const nhiH = idx['nhi-hours']?.get(code);
    if (priority.excludeClosed && (nhiI?.closed || nhiH?.closed)) {
      const reason = nhiI?.closed ? `健保署名冊：終止合約或歇業日期 ${nhiI.endDate}` : `健保署固定服務時段：開業狀況代碼 ${nhiH.status}`;
      closed.push({ code, name: nhiI?.name || idx.harvest?.get(code)?.name || '', reason });
      continue;
    }
    const p = { membership: prov(memberSource, member) };
    const h = { code };

    for (const f of ['name', 'tel', 'apptTel', 'apptUrl', 'note']) {
      const r = pick(f, code);
      if (r) { h[f] = r.value; p[f] = prov(r.name, r.rec); }
    }

    // 地址與縣市行政區：地址從哪個來源來，縣市行政區就跟著它（有 city 欄位的來源直接用，否則由地址判斷）；
    // 判斷不出縣市（例如舊制「臺北縣板橋市」）就退回下一個來源的地址，避免英文轉寫與縣市篩選失準
    let addrPicked = null;
    for (const name of priority.fields.addr || []) {
      const rec = idx[name]?.get(code);
      if (!rec || !nonEmpty(rec.addr)) continue;
      const cd = rec.city && rec.dist ? { city: rec.city, dist: rec.dist } : cityDist(rec.addr);
      if (!cd.city || !cd.dist) { warnings.push(`${code} 地址判斷不出縣市行政區（${name}：${logSafe(rec.addr).slice(0, 60)}），改用下一個來源`); continue; }
      addrPicked = { name, rec, ...cd };
      break;
    }
    if (!addrPicked) { warnings.push(`${code} 沒有可用的地址，捨棄`); continue; }
    h.addr = addrPicked.rec.addr; h.city = addrPicked.city; h.dist = addrPicked.dist;
    p.addr = p.city = p.dist = prov(addrPicked.name, addrPicked.rec);

    // 看診時段
    const hr = pick('hours', code);
    h.hours = hr ? hr.value : [0, 0, 0, 0, 0, 0, 0];
    if (hr) p.hours = prov(hr.name, hr.rec);

    // 座標：geocode 以地址查快取；其他來源的座標只有在「它的地址與採用的地址相同」時才算數。
    // 都沒有時暫用任一來源的舊座標並列入待定位清單（異動紀錄會標示），而不是丟掉這家院所。
    let coord = null;
    for (const name of priority.fields.coords || []) {
      if (name === 'geocode') {
        const g = available(sources.geocode) && sources.geocode.lookup?.(h.addr);
        if (g) { coord = { lat: g.lat, lng: g.lng, p: { source: 'geocode', fetchedAt: g.fetchedAt } }; break; }
        continue;
      }
      const rec = idx[name]?.get(code);
      if (rec && typeof rec.lat === 'number' && typeof rec.lng === 'number' && addrKey(rec.addr) === addrKey(h.addr)) {
        coord = { lat: rec.lat, lng: rec.lng, p: prov(name, rec) };
        break;
      }
    }
    if (!coord) {
      for (const name of priority.fields.coords || []) {
        const rec = idx[name]?.get(code);
        if (rec && typeof rec.lat === 'number' && typeof rec.lng === 'number') {
          coord = { lat: rec.lat, lng: rec.lng, p: { ...prov(name, rec), stale: true } };
          break;
        }
      }
      pendingGeocode.push({ code, addr: h.addr });
    }
    if (!coord) { warnings.push(`${code} 沒有座標，捨棄（待定位後下次發布）`); continue; }
    h.lat = coord.lat; h.lng = coord.lng; p.coords = coord.p;

    // 品項與庫存：提供品項取 products 來源；每個品項的有／無依 stock 優先順序找，找不到視為無庫存
    // （寧可顯示「無庫存、請先電洽」，也不要在不知道的情況下顯示有貨）
    const pr = pick('products', code);
    const products = pr ? pr.value : [];
    if (pr) p.products = prov(pr.name, pr.rec);
    h.stock = {};
    p.stock = {};
    for (const v of products) {
      let got = null;
      for (const name of priority.fields.stock || []) {
        const rec = idx[name]?.get(code);
        if (rec?.stock && typeof rec.stock[v] === 'number') { got = { value: rec.stock[v] > 0 ? 1 : 0, p: prov(name, rec) }; break; }
      }
      h.stock[v] = got ? got.value : 0;
      p.stock[v] = got ? got.p : { source: 'default', fetchedAt: null, note: '沒有來源提供此品項庫存，視為無庫存' };
    }

    // id：對照表 → harvest 現站 Id → 新編號（並寫回對照表，之後固定）
    let id = ids[code];
    const hid = idx.harvest?.get(code)?.id;
    if (!id && hid && !usedIds.has(hid)) id = hid;
    if (!id) id = ++maxId;
    ids[code] = id; usedIds.add(id);
    h.id = id;

    Object.assign(h, romanizeHospital(h));
    hospitals.push(h);
    provenance[code] = p;
    const hol = idx['nhi-holiday-hours']?.get(code);
    if (hol) holiday[code] = hol.holidays;
  }
  hospitals.sort((a, b) => a.id - b.id);

  // 快照時間＝庫存來源的時間（取最舊者）：畫面上的「資料時間」是民眾判斷庫存可信度的依據，
  // 不能因為健保署名冊是今天的，就讓昨天的庫存看起來像今天的
  const stockTimes = new Set();
  for (const p of Object.values(provenance)) for (const s of Object.values(p.stock)) if (s.fetchedAt) stockTimes.add(s.fetchedAt);
  const generatedAt = [...stockTimes].sort()[0] || sources[memberSource].fetchedAt;

  const sourceStatus = {};
  for (const [name, s] of Object.entries(sources)) {
    sourceStatus[name] = available(s)
      ? { available: true, fetchedAt: s.fetchedAt, records: s.records.length, files: s.files || [], warnings: (s.warnings || []).length }
      : { available: false, reason: s?.unavailable || '不可用' };
  }

  const draft = {
    meta: { generatedAt, source: catalog.meta?.source || 'https://vaxmap.cdc.gov.tw/', count: hospitals.length },
    vaccines: catalog.vaccines,
    groups: catalog.groups,
    hospitals,
  };
  return { draft, provenance, closed, pendingGeocode, idMap: ids, holiday, warnings, sourceStatus };
}

/* ------------------------------------------------------------------ *
 * 異動紀錄
 * ------------------------------------------------------------------ */

const DAYS = ['一', '二', '三', '四', '五', '六', '日'];
export const fmtHours = (hrs) => hrs.map((m, i) => `${DAYS[i]}:${m ? `${m & 1 ? '早' : ''}${m & 2 ? '午' : ''}${m & 4 ? '晚' : ''}` : '休'}`).join(' ');

/**
 * 前一版 vs 本版 → 新增／歇業（名單消失）／改時段／改地址／改名／改電話。
 * @param {object|null} prev
 * @param {object} next
 * @param {{ closed?: Array<{code, reason}>, provenance?: object }} [extra]
 */
export function computeChanges(prev, next, { closed = [], provenance = {} } = {}) {
  const P = new Map((prev?.hospitals || []).map((h) => [h.code, h]));
  const N = new Map(next.hospitals.map((h) => [h.code, h]));
  const reasons = new Map(closed.map((c) => [c.code, c.reason]));
  const c = { added: [], closed: [], hoursChanged: [], addressChanged: [], nameChanged: [], telChanged: [] };
  for (const [code, h] of N) {
    const o = P.get(code);
    if (!o) { c.added.push({ code, name: h.name, city: h.city, dist: h.dist }); continue; }
    if (JSON.stringify(o.hours) !== JSON.stringify(h.hours)) c.hoursChanged.push({ code, name: h.name, city: h.city, before: o.hours, after: h.hours });
    // 地址、名稱、電話以正規化後比較：「台／臺」、全半形、電話寫法（02-… 與 (02)…）不同不算異動，免得衛生局核對時被雜訊淹沒
    if (normForCompare(o.addr) !== normForCompare(h.addr)) c.addressChanged.push({ code, name: h.name, city: h.city, before: o.addr, after: h.addr, coordsStale: !!provenance[code]?.coords?.stale });
    if (normForCompare(o.name) !== normForCompare(h.name)) c.nameChanged.push({ code, city: h.city, before: o.name, after: h.name });
    if (telDigits(o.tel) !== telDigits(h.tel)) c.telChanged.push({ code, name: h.name, city: h.city, before: o.tel, after: h.tel });
  }
  for (const [code, o] of P) {
    if (!N.has(code)) c.closed.push({ code, name: o.name, city: o.city, dist: o.dist, reason: reasons.get(code) || '不在本版合約院所名單' });
  }
  const summary = Object.fromEntries(Object.entries(c).map(([k, v]) => [k, v.length]));
  return { prevGeneratedAt: prev?.meta?.generatedAt || null, generatedAt: next.meta.generatedAt, summary, ...c };
}

const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
export function changesMarkdown(ch, { limit = 200 } = {}) {
  const L = [`# 院所異動紀錄`, '', `- 前一版：${ch.prevGeneratedAt || '（無）'}`, `- 本版：${ch.generatedAt}`, '',
    '| 類別 | 筆數 |', '| --- | ---: |',
    `| 新增 | ${ch.summary.added} |`, `| 歇業／移出名單 | ${ch.summary.closed} |`, `| 看診時段變更 | ${ch.summary.hoursChanged} |`,
    `| 地址變更 | ${ch.summary.addressChanged} |`, `| 名稱變更 | ${ch.summary.nameChanged} |`, `| 電話變更 | ${ch.summary.telChanged} |`, ''];
  const section = (title, rows, head, fn) => {
    if (!rows.length) return;
    L.push(`## ${title}（${rows.length}）`, '', head, head.replace(/[^|]+/g, ' --- '));
    rows.slice(0, limit).forEach((r) => L.push(fn(r)));
    if (rows.length > limit) L.push('', `……另有 ${rows.length - limit} 筆，見 changes.json`);
    L.push('');
  };
  section('新增', ch.added, '| 代碼 | 名稱 | 縣市 | 行政區 |', (r) => `| ${r.code} | ${md(r.name)} | ${r.city} | ${r.dist} |`);
  section('歇業／移出名單', ch.closed, '| 代碼 | 名稱 | 縣市 | 原因 |', (r) => `| ${r.code} | ${md(r.name)} | ${r.city} | ${md(r.reason)} |`);
  section('看診時段變更', ch.hoursChanged, '| 代碼 | 名稱 | 縣市 | 原 | 新 |', (r) => `| ${r.code} | ${md(r.name)} | ${r.city} | ${fmtHours(r.before)} | ${fmtHours(r.after)} |`);
  section('地址變更', ch.addressChanged, '| 代碼 | 名稱 | 原地址 | 新地址 | 座標 |', (r) => `| ${r.code} | ${md(r.name)} | ${md(r.before)} | ${md(r.after)} | ${r.coordsStale ? '⚠ 尚未重新定位' : '已更新'} |`);
  section('名稱變更', ch.nameChanged, '| 代碼 | 縣市 | 原名稱 | 新名稱 |', (r) => `| ${r.code} | ${r.city} | ${md(r.before)} | ${md(r.after)} |`);
  section('電話變更', ch.telChanged, '| 代碼 | 名稱 | 原電話 | 新電話 |', (r) => `| ${r.code} | ${md(r.name)} | ${md(r.before)} | ${md(r.after)} |`);
  return L.join('\n') + '\n';
}

/* ------------------------------------------------------------------ *
 * CLI
 * ------------------------------------------------------------------ */

function writeJson(file, obj, { lines = false } = {}) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (lines && obj.hospitals) {
    // 一家院所一行：git diff 與人工檢視都看得懂，又不會像縮排格式那樣膨脹好幾倍
    const { hospitals, ...rest } = obj;
    const body = Object.entries(hospitals).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`).join(',\n');
    fs.writeFileSync(file, `${JSON.stringify(rest, null, 1).replace(/\n}$/, '')},\n "hospitals": {\n${body}\n }\n}\n`);
  } else fs.writeFileSync(file, JSON.stringify(obj, null, 1) + '\n');
}

async function main() {
  const dry = process.argv.includes('--dry-run');
  const outDir = process.env.PIPELINE_OUT_DIR || 'data/pipeline/out';
  const outFile = process.env.PIPELINE_OUT || path.join(outDir, 'hospitals.json');
  const stateDir = process.env.PIPELINE_STATE_DIR || 'data/pipeline/state';
  const idFile = path.join(stateDir, 'ids.json');
  const harvestFile = process.env.HARVEST_FILE || harvest.DEFAULT_HARVEST_FILE;
  // 前一版：明確指定 → 上次合併輸出 → harvest 檔（第一次執行時，等同目前線上的資料）
  const prevFile = [process.env.PREV_FILE, outFile, harvestFile].find((f) => f && fs.existsSync(f));

  const sources = loadSources();
  const prev = prevFile ? sanitizeDataset(JSON.parse(fs.readFileSync(prevFile, 'utf8'))) : null;
  const idMap = readJson(idFile, { ids: {} }).ids || {};
  const m = mergeSources({ sources, idMap });
  const warn = [...m.warnings];
  const final = sanitizeDataset(m.draft, { warn: (s) => warn.push(s) });
  const gates = runGates({ prev, next: final, config: gateConfig() });
  const changes = computeChanges(prev, final, { closed: m.closed, provenance: m.provenance });
  const now = new Date().toISOString();

  writeJson(path.join(outDir, 'gates.json'), { checkedAt: now, prevFile, ok: gates.ok, sources: m.sourceStatus, results: gates.results });
  writeJson(path.join(outDir, 'changes.json'), changes);
  fs.writeFileSync(path.join(outDir, 'changes.md'), changesMarkdown(changes));
  writeJson(path.join(outDir, 'geocode-pending.json'), { generatedAt: now, addresses: m.pendingGeocode });

  console.log('來源：');
  for (const [k, s] of Object.entries(m.sourceStatus)) console.log(`  ${k.padEnd(18)} ${s.available ? `${s.records} 筆，${s.fetchedAt}` : `不可用：${logSafe(s.reason)}`}`);
  console.log(`合併：${final.hospitals.length} 家（排除歇業 ${m.closed.length}、待定位 ${m.pendingGeocode.length}）`);
  console.log(`異動：${Object.entries(changes.summary).map(([k, v]) => `${k} ${v}`).join('、')}`);
  if (warn.length) { console.log(`警告 ${warn.length} 則（前 10 則）：`); [...new Set(warn)].slice(0, 10).forEach((w) => console.log('  - ' + logSafe(w))); }
  const msg = gateMessage(gates, { context: `本版 ${final.hospitals.length} 家，前版 ${prev?.hospitals?.length ?? '—'} 家` });
  console.log(msg);

  if (!gates.ok) {
    // 不發布：把被擋下的版本放在 rejected/ 供檢查，正式輸出檔維持上一版
    writeJson(path.join(outDir, 'rejected', 'hospitals.json'), final);
    writeJson(path.join(outDir, 'rejected', 'provenance.json'), { generatedAt: final.meta.generatedAt, sources: m.sourceStatus, hospitals: m.provenance }, { lines: true });
    const r = await notify(`[疫苗地圖資料管線] ${msg}`);
    if (!r.sent && process.env.GCHAT_WEBHOOK_URL) console.log(`通知未送出：${logSafe(r.reason)}`);
    process.exitCode = 2;
    return;
  }
  if (dry) { console.log('--dry-run：不寫入 hospitals.json 與狀態檔'); return; }
  fs.mkdirSync(path.dirname(outFile), { recursive: true });
  fs.writeFileSync(outFile, JSON.stringify(final));
  writeJson(path.join(outDir, 'provenance.json'), { generatedAt: final.meta.generatedAt, sources: m.sourceStatus, hospitals: m.provenance }, { lines: true });
  writeJson(path.join(outDir, 'holiday-hours.json'), { generatedAt: now, source: 'nhi-holiday-hours', fetchedAt: sources['nhi-holiday-hours']?.fetchedAt || null, sites: m.holiday });
  writeJson(idFile, { _doc: '醫事機構代碼 → hospitals.json 的整數 id（深連結 ?id= 用）。只增不改，見 scripts/merge.mjs', ids: m.idMap });
  fs.rmSync(path.join(outDir, 'rejected'), { recursive: true, force: true });
  console.log(`已寫入 ${outFile}（${final.hospitals.length} 家，資料時間 ${final.meta.generatedAt}）`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error('合併失敗（未發布，線上沿用上一版）：' + logSafe(e?.message || e));
    notify(`[疫苗地圖資料管線] 合併失敗（未發布）：${logSafe(e?.message || e)}`).finally(() => { process.exitCode = 1; });
  });
}
