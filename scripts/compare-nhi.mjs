#!/usr/bin/env node
// 比對報告：健保署特約名冊（＋固定服務時段）vs 目前擷取的 hospitals.json。
// 回答 issue #16 的待確認問題「健保署資料與現站名單的差異比例」，作為是否、何時把名稱／地址／電話／時段
// 切換到健保署正本的依據。
//
// 用法：node scripts/compare-nhi.mjs [--nhi-dir 目錄] [--harvest hospitals.json] [--out 目錄]
//   預設：NHI_DIR 或 data/pipeline/sources/nhi；HARVEST_FILE 或 public/data/hospitals.json；data/pipeline/out
// 輸出：compare.md（給人看）、compare.json（完整清單）
//
// 比對前的正規化（避免把寫法差異當成資料差異）：全半形、台／臺、空白、郵遞區號、括號；電話只比主號碼數字
// （去分機、括號區碼補 0）。正規化後仍不同才算不一致。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as nhiInstitutions from './sources/nhi-institutions.mjs';
import * as nhiHours from './sources/nhi-hours.mjs';
import * as harvest from './sources/harvest.mjs';
import { normForCompare, telDigits, logSafe } from './sources/util.mjs';
import { fmtHours } from './merge.mjs';

const pct = (a, b) => (b ? `${((a / b) * 100).toFixed(1)}%` : '—');

/**
 * @param {{ nhi: object, harvest: object, hours?: object|null }} args 各為 adapter 的輸出
 */
export function compareRoster({ nhi, harvest: hv, hours = null }) {
  const N = new Map(nhi.records.map((r) => [r.code, r]));
  const Hh = hours ? new Map(hours.records.map((r) => [r.code, r])) : null;
  const H = hv.records;
  const out = {
    nhiFetchedAt: nhi.fetchedAt, harvestFetchedAt: hv.fetchedAt, hoursFetchedAt: hours?.fetchedAt || null,
    counts: { harvest: H.length, nhi: N.size, matched: 0, onlyInHarvest: 0, onlyInNhi: 0 },
    onlyInNhiByDataset: {},
    matched: [], onlyInHarvest: [], closedInNhi: [], nameMismatch: [], addrMismatch: [], telMismatch: [],
    hours: hours ? { compared: 0, same: 0, differ: 0, missing: 0, examples: [] } : null,
  };
  const hvCodes = new Set();
  for (const h of H) {
    hvCodes.add(h.code);
    const n = N.get(h.code);
    if (!n) { out.onlyInHarvest.push({ code: h.code, name: h.name, city: h.city, addr: h.addr }); continue; }
    out.matched.push(h.code);
    if (n.closed) out.closedInNhi.push({ code: h.code, name: h.name, city: h.city, endDate: n.endDate });
    if (normForCompare(n.name) !== normForCompare(h.name)) out.nameMismatch.push({ code: h.code, city: h.city, harvest: h.name, nhi: n.name });
    if (normForCompare(n.addr) !== normForCompare(h.addr)) out.addrMismatch.push({ code: h.code, name: h.name, harvest: h.addr, nhi: n.addr });
    if (telDigits(n.tel) !== telDigits(h.tel)) out.telMismatch.push({ code: h.code, name: h.name, harvest: h.tel, nhi: n.tel });
    if (Hh) {
      const x = Hh.get(h.code);
      if (!x) { out.hours.missing++; continue; }
      out.hours.compared++;
      if (JSON.stringify(x.hours) === JSON.stringify(h.hours)) out.hours.same++;
      else { out.hours.differ++; if (out.hours.examples.length < 50) out.hours.examples.push({ code: h.code, name: h.name, harvest: h.hours, nhi: x.hours }); }
    }
  }
  for (const n of N.values()) {
    if (hvCodes.has(n.code)) continue;
    out.counts.onlyInNhi++;
    const k = `${n.dataset} ${n.datasetTitle}`;
    out.onlyInNhiByDataset[k] = (out.onlyInNhiByDataset[k] || 0) + 1;
  }
  out.counts.matched = out.matched.length;
  out.counts.onlyInHarvest = out.onlyInHarvest.length;
  return out;
}

const md = (s) => String(s ?? '').replace(/\|/g, '\\|').replace(/[\r\n]+/g, ' ');
export function compareMarkdown(r, { limit = 100 } = {}) {
  const c = r.counts;
  const L = ['# 健保署特約名冊 vs 目前擷取資料 比對報告', '',
    `- 健保署名冊資料時間：${r.nhiFetchedAt}`, `- 擷取資料（hospitals.json）時間：${r.harvestFetchedAt}`,
    ...(r.hoursFetchedAt ? [`- 健保署固定服務時段資料時間：${r.hoursFetchedAt}`] : []), '',
    '## 摘要', '', '| 項目 | 筆數 | 佔擷取資料 |', '| --- | ---: | ---: |',
    `| 擷取資料院所數 | ${c.harvest} | 100% |`,
    `| 健保署名冊有、代碼相符 | ${c.matched} | ${pct(c.matched, c.harvest)} |`,
    `| 只在擷取資料（健保署名冊找不到代碼） | ${c.onlyInHarvest} | ${pct(c.onlyInHarvest, c.harvest)} |`,
    `| 相符者中，健保署標示已歇業／終止合約 | ${r.closedInNhi.length} | ${pct(r.closedInNhi.length, c.harvest)} |`,
    `| 相符者中，名稱不一致 | ${r.nameMismatch.length} | ${pct(r.nameMismatch.length, c.matched)}（佔相符） |`,
    `| 相符者中，地址不一致 | ${r.addrMismatch.length} | ${pct(r.addrMismatch.length, c.matched)}（佔相符） |`,
    `| 相符者中，電話不一致 | ${r.telMismatch.length} | ${pct(r.telMismatch.length, c.matched)}（佔相符） |`,
    '', `健保署名冊共 ${c.nhi} 筆，其中 ${c.onlyInNhi} 筆不在擷取資料——多數是非疫苗合約院所，屬正常；依資料集：`, '',
    ...Object.entries(r.onlyInNhiByDataset).map(([k, v]) => `- ${k}：${v}`), ''];
  if (r.hours) {
    L.push('## 看診時段', '', `相符院所中有健保署固定時段者 ${r.hours.compared} 家：相同 ${r.hours.same}（${pct(r.hours.same, r.hours.compared)}）、` +
      `不同 ${r.hours.differ}（${pct(r.hours.differ, r.hours.compared)}）；健保署無時段資料 ${r.hours.missing} 家。`, '',
      '注意：現站時段可能是「接種」時段，健保署是「門診」時段，不同不一定代表錯誤（見 docs/PIPELINE.md 待確認事項）。', '');
    if (r.hours.examples.length) {
      L.push('| 代碼 | 名稱 | 擷取 | 健保署 |', '| --- | --- | --- | --- |');
      r.hours.examples.slice(0, 30).forEach((x) => L.push(`| ${x.code} | ${md(x.name)} | ${fmtHours(x.harvest)} | ${fmtHours(x.nhi)} |`));
      L.push('');
    }
  }
  const section = (title, rows, head, fn) => {
    L.push(`## ${title}（${rows.length}）`, '');
    if (!rows.length) { L.push('無', ''); return; }
    L.push(head, head.replace(/[^|]+/g, ' --- '));
    rows.slice(0, limit).forEach((x) => L.push(fn(x)));
    if (rows.length > limit) L.push('', `……另有 ${rows.length - limit} 筆，見 compare.json`);
    L.push('');
  };
  section('只在擷取資料', r.onlyInHarvest, '| 代碼 | 名稱 | 縣市 | 地址 |', (x) => `| ${x.code} | ${md(x.name)} | ${x.city} | ${md(x.addr)} |`);
  section('健保署標示已歇業／終止合約', r.closedInNhi, '| 代碼 | 名稱 | 縣市 | 日期 |', (x) => `| ${x.code} | ${md(x.name)} | ${x.city} | ${x.endDate} |`);
  section('名稱不一致', r.nameMismatch, '| 代碼 | 縣市 | 擷取 | 健保署 |', (x) => `| ${x.code} | ${x.city} | ${md(x.harvest)} | ${md(x.nhi)} |`);
  section('地址不一致', r.addrMismatch, '| 代碼 | 名稱 | 擷取 | 健保署 |', (x) => `| ${x.code} | ${md(x.name)} | ${md(x.harvest)} | ${md(x.nhi)} |`);
  section('電話不一致', r.telMismatch, '| 代碼 | 名稱 | 擷取 | 健保署 |', (x) => `| ${x.code} | ${md(x.name)} | ${md(x.harvest)} | ${md(x.nhi)} |`);
  return L.join('\n') + '\n';
}

function arg(name, fallback) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : fallback;
}

function main() {
  const dir = arg('--nhi-dir', process.env.NHI_DIR || 'data/pipeline/sources/nhi');
  const hvFile = arg('--harvest', process.env.HARVEST_FILE || harvest.DEFAULT_HARVEST_FILE);
  const outDir = arg('--out', process.env.PIPELINE_OUT_DIR || 'data/pipeline/out');
  const nhi = nhiInstitutions.load({ dir });
  if (!nhi) { console.error(`${dir} 沒有健保署特約名冊檔（39280–39284），請先執行 npm run pipeline:fetch`); process.exit(1); }
  const hv = harvest.load({ file: hvFile });
  if (!hv) { console.error(`找不到 ${hvFile}`); process.exit(1); }
  const hours = nhiHours.load({ dir });
  const r = compareRoster({ nhi, harvest: hv, hours });
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(path.join(outDir, 'compare.json'), JSON.stringify({ ...r, nhiWarnings: nhi.warnings.slice(0, 200), hoursWarnings: hours?.warnings.slice(0, 200) || [] }, null, 1) + '\n');
  const text = compareMarkdown(r);
  fs.writeFileSync(path.join(outDir, 'compare.md'), text);
  const c = r.counts;
  console.log(`比對完成：擷取 ${c.harvest} 家，代碼相符 ${c.matched}（${pct(c.matched, c.harvest)}），只在擷取 ${c.onlyInHarvest}；` +
    `名稱不一致 ${r.nameMismatch.length}、地址 ${r.addrMismatch.length}、電話 ${r.telMismatch.length} → ${path.join(outDir, 'compare.md')}`);
  if (nhi.warnings.length) console.log(`健保署名冊警告 ${nhi.warnings.length} 則，例如：${logSafe(nhi.warnings[0])}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
