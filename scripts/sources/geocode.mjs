#!/usr/bin/env node
// 來源 adapter：座標（內政部 TGOS 門牌定位）＋以地址為鍵的快取檔。
//
// 為什麼要快取、而且只在地址變更時才定位：全國約 4,700 家院所，地址一年變動的很少；每天全部重新定位
// 既浪費 TGOS 配額，也可能因為定位服務的微小差異讓圖釘每天「跳動」。快取以「正規化後的地址」為鍵，
// 地址沒變就沿用，地址變了才需要重新定位。
//
// 這個 adapter 與其他不同：它以「地址」而非醫事機構代碼為鍵（同一地址的兩家院所共用座標）。
// 合併程式（scripts/merge.mjs）以 lookup(地址) 查詢，查不到的地址寫進 data/pipeline/out/geocode-pending.json，
// 由本程式的 CLI 模式補定位：
//
//   node scripts/sources/geocode.mjs [pending.json]
//
// 沒有設定 TGOS_KEY 時不連網，只列出待定位的地址（座標暫時沿用 harvest，並在異動紀錄標示「地址已變、座標未更新」）。
//
// 環境變數：
//   GEOCODE_CACHE   快取檔路徑（預設 data/pipeline/state/geocode-cache.json）
//   TGOS_APPID、TGOS_KEY   TGOS 門牌定位服務的 APPID 與 APIKey（向 TGOS 申請；放環境變數或 secret，不進 repo）
//   TGOS_URL        門牌定位服務網址（預設值與參數名稱「待以實際申請文件驗證」）
//   GEOCODE_MAX     單次最多定位幾筆（預設 300；避免一次用光配額）
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { prepAddr, readJson, logSafe } from './util.mjs';

export const SOURCE = 'geocode';
export const DEFAULT_CACHE = 'data/pipeline/state/geocode-cache.json';
// 待驗證：TGOS 門牌定位（QueryAddr）網址與參數名稱依公開說明整理，需以申請後取得的文件確認
const DEFAULT_TGOS_URL = 'https://addr.tgos.tw/addrws/v40/QueryAddr.asmx/QueryAddr';

/** 快取鍵：正規化地址（全半形、台→臺、去空白與郵遞區號；「樓」以後不影響座標，一併去掉） */
export const addrKey = (addr) => prepAddr(addr).replace(/(\d+號).*$/, '$1');

/**
 * 讀快取 → { source, fetchedAt, records, lookup(addr) }。
 * records：[{ code: 地址鍵, lat, lng, fetchedAt, via }]（code 欄位放地址鍵，維持中介格式形狀）。
 */
export function load({ file = process.env.GEOCODE_CACHE || DEFAULT_CACHE } = {}) {
  const j = readJson(file, { entries: {} });
  const entries = j && typeof j.entries === 'object' && j.entries ? j.entries : {};
  const records = [];
  let latest = null;
  for (const [k, v] of Object.entries(entries)) {
    if (!v || typeof v.lat !== 'number' || typeof v.lng !== 'number' || typeof v.fetchedAt !== 'string') continue;
    records.push({ code: k, lat: v.lat, lng: v.lng, fetchedAt: v.fetchedAt, via: v.via || 'tgos' });
    if (!latest || v.fetchedAt > latest) latest = v.fetchedAt;
  }
  const map = new Map(records.map((r) => [r.code, r]));
  return {
    source: SOURCE, fetchedAt: latest, perRecordFetchedAt: true, files: fs.existsSync(file) ? [file] : [], records, warnings: [],
    lookup: (addr) => map.get(addrKey(addr)) || null,
  };
}

/** 呼叫 TGOS 定位一個地址；回傳 { lat, lng } 或 null。回應格式「待以實際申請文件驗證」 */
export async function tgosLocate(addr, { appId, key, url = DEFAULT_TGOS_URL, fetchImpl = fetch } = {}) {
  const u = new URL(url);
  if (u.protocol !== 'https:') throw new Error('TGOS_URL 必須是 https');
  const body = new URLSearchParams({
    oAPPId: appId, oAPIKey: key, oAddress: addr, oSRS: 'EPSG:4326', oFuzzyType: '2', oResultDataType: 'JSON',
    oFuzzyBuffer: '0', oIsOnlyFullMatch: 'false', oIsLockCounty: 'true', oIsLockTown: 'false', oIsLockVillage: 'false',
    oIsLockRoadSection: 'false', oIsLockLane: 'false', oIsLockAlley: 'false', oIsLockArea: 'false', oIsSameNumber_SubNumber: 'false',
    oCanIgnoreVillage: 'true', oCanIgnoreNeighborhood: 'true', oReturnMaxCount: '1',
  });
  const res = await fetchImpl(u, { method: 'POST', body, signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`TGOS HTTP ${res.status}`);
  let text = await res.text();
  // 部分 .asmx 服務把 JSON 包在 XML <string> 裡
  const m = text.match(/<string[^>]*>([\s\S]*)<\/string>/);
  if (m) text = m[1];
  const j = JSON.parse(text);
  const a = j?.AddressList?.[0];
  const lng = Number(a?.X), lat = Number(a?.Y);
  return Number.isFinite(lat) && Number.isFinite(lng) && lat > 21 && lat < 27 && lng > 117 && lng < 123 ? { lat: +lat.toFixed(6), lng: +lng.toFixed(6) } : null;
}

async function main() {
  const pendingFile = process.argv[2] || 'data/pipeline/out/geocode-pending.json';
  const cacheFile = process.env.GEOCODE_CACHE || DEFAULT_CACHE;
  const pending = readJson(pendingFile, { addresses: [] }).addresses || [];
  if (!pending.length) { console.log('沒有待定位的地址'); return; }
  const { TGOS_APPID: appId, TGOS_KEY: key } = process.env;
  if (!appId || !key) {
    console.log(`待定位地址 ${pending.length} 筆；未設定 TGOS_APPID／TGOS_KEY，不連網。座標暫沿用 harvest。前 10 筆：`);
    pending.slice(0, 10).forEach((p) => console.log('  - ' + logSafe(`${p.code} ${p.addr}`)));
    return;
  }
  const cache = readJson(cacheFile, { entries: {} });
  cache._doc ??= '以正規化地址為鍵的座標快取（scripts/sources/geocode.mjs）。via：tgos＝TGOS 門牌定位；manual＝人工校正（不會被覆蓋）。';
  cache.entries ??= {};
  const max = Number(process.env.GEOCODE_MAX || 300);
  let ok = 0, miss = 0;
  for (const p of pending.slice(0, max)) {
    const k = addrKey(p.addr);
    if (cache.entries[k]?.via === 'manual') continue;
    try {
      const r = await tgosLocate(p.addr, { appId, key, url: process.env.TGOS_URL || DEFAULT_TGOS_URL });
      if (r) { cache.entries[k] = { ...r, via: 'tgos', addr: p.addr, fetchedAt: new Date().toISOString() }; ok++; } else miss++;
    } catch (e) {
      console.error(`定位失敗（${logSafe(p.code)}）：${logSafe(e.message)}`);
      miss++;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  fs.mkdirSync(path.dirname(cacheFile), { recursive: true });
  fs.writeFileSync(cacheFile, JSON.stringify(cache, null, 1) + '\n');
  console.log(`定位完成：成功 ${ok}、失敗 ${miss}、未處理 ${Math.max(0, pending.length - max)} → ${cacheFile}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error('定位程式失敗：' + logSafe(e?.message || e)); process.exit(1); });
}
