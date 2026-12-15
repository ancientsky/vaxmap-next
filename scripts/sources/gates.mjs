// 品質閘門：新產生的 hospitals.json 與上一版比較，任何一項不過就「不發布、沿用上一版、以非零結束碼結束」。
//
// 為什麼要閘門：來源出錯時（健保署檔案只下載一半、署內匯出少了一個縣市、欄位改名），合併程式仍會「成功」產出一份
// 看似正常的檔案；如果直接發布，民眾會看到大量院所消失或庫存全無。多數來源錯誤的特徵是「數量突然大跌」，
// 院所真的同時大量停止接種幾乎不會發生，所以用相對前一版的變化量判斷最可靠（比照 denguemap 的 allow_shrink）。
//
// 為什麼座標與電話只擋「新增的問題」：現有資料本來就有少數錯誤（例如數家院所座標是同一個臺北的預設點），
// 若任何一筆錯誤就擋，每天都發布不了，閘門會被關掉而失去作用。所以既有問題列在報告裡請衛生局修正，
// 只有「這一版新出現的」問題才擋下——代表是這次來源或合併出了錯。
//
// 門檻可用環境變數調整（例如年度換季、確認大量院所解約時，暫時放寬一次）：
//   GATE_MAX_TOTAL_DROP   總院所數最多可減少的比例（預設 0.05＝5%）
//   GATE_MAX_PRODUCT_DROP 單一品項院所數最多可減少的比例（預設 0.2＝20%）
//   GATE_PRODUCT_MIN_BASE 品項在前一版少於此家數時不檢查（預設 20；家數太少時一兩家變動就超過 20%）
//   GATE_MAX_NEW_BBOX     新出現的「座標不在所屬縣市外框內」最多幾筆（預設 0）
//   GATE_MAX_NEW_BAD_TEL  新出現的電話格式錯誤最多幾筆（預設 0）
//   GATE_MIN_COUNT        院所總數下限（預設 4000，與 keep-live-data.mjs 相同）
import { readJson, isValidTel } from './util.mjs';
import { fileURLToPath } from 'node:url';

const BBOX = readJson(fileURLToPath(new URL('./county-bbox.json', import.meta.url))).bbox;

export function gateConfig(env = process.env) {
  const num = (k, d) => (env[k] !== undefined && env[k] !== '' && Number.isFinite(Number(env[k])) ? Number(env[k]) : d);
  return {
    maxTotalDrop: num('GATE_MAX_TOTAL_DROP', 0.05),
    maxProductDrop: num('GATE_MAX_PRODUCT_DROP', 0.2),
    productMinBase: num('GATE_PRODUCT_MIN_BASE', 20),
    maxNewBbox: num('GATE_MAX_NEW_BBOX', 0),
    maxNewBadTel: num('GATE_MAX_NEW_BAD_TEL', 0),
    minCount: num('GATE_MIN_COUNT', 4000),
  };
}

/** 座標是否在所屬縣市外框內；縣市不在表內也算越界 */
export function inCountyBbox(h) {
  const b = BBOX[h.city];
  return !!b && h.lat >= b[0] && h.lat <= b[2] && h.lng >= b[1] && h.lng <= b[3];
}

const productCounts = (d) => {
  const c = {};
  for (const v of d?.vaccines || []) c[v.id] = 0;
  for (const h of d?.hospitals || []) for (const k of Object.keys(h.stock || {})) c[k] = (c[k] || 0) + 1;
  return c;
};
const pct = (x) => `${(x * 100).toFixed(1)}%`;
const sample = (arr, n = 10) => arr.slice(0, n);

/**
 * @param {{ prev: object|null, next: object, config?: object }} args prev／next 為 hospitals.json 結構
 * @returns {{ ok: boolean, results: Array<{ id, title, ok, detail, items? }> }}
 */
export function runGates({ prev, next, config = gateConfig() }) {
  const results = [];
  const add = (id, title, ok, detail, items) => results.push({ id, title, ok, detail, ...(items?.length ? { items } : {}) });
  const H = next.hospitals;

  // 1. 醫事機構代碼、id 重複
  const seen = new Map();
  const dup = [];
  const ids = new Set();
  const dupId = [];
  for (const h of H) {
    if (seen.has(h.code)) dup.push(h.code); else seen.set(h.code, h);
    if (ids.has(h.id)) dupId.push(h.id); else ids.add(h.id);
  }
  add('duplicate-code', '醫事機構代碼不重複', dup.length === 0 && dupId.length === 0,
    dup.length || dupId.length ? `重複代碼 ${dup.length} 個、重複 id ${dupId.length} 個` : '無重複', sample([...dup, ...dupId.map(String)]));

  // 2. 總數下限與跌幅
  add('min-count', `院所總數不少於 ${config.minCount}`, H.length >= config.minCount, `本版 ${H.length} 家`);
  if (prev?.hospitals?.length) {
    const n0 = prev.hospitals.length;
    const drop = (n0 - H.length) / n0;
    add('total-drop', `總院所數減少不超過 ${pct(config.maxTotalDrop)}`, drop <= config.maxTotalDrop,
      `前版 ${n0} → 本版 ${H.length}（${drop > 0 ? '減少' : '增加'} ${pct(Math.abs(drop))}）`);
  } else {
    add('total-drop', '總院所數減少不超過門檻', true, '沒有前一版可比較（第一次執行），略過');
  }

  // 3. 各品項院所數跌幅
  if (prev?.hospitals?.length) {
    const c0 = productCounts(prev), c1 = productCounts(next);
    const bad = [];
    const lines = [];
    for (const [k, n0] of Object.entries(c0)) {
      const n1 = c1[k] || 0;
      lines.push(`${k} ${n0}→${n1}`);
      if (n0 >= config.productMinBase && (n0 - n1) / n0 > config.maxProductDrop) bad.push(`${k}：${n0} → ${n1}（減少 ${pct((n0 - n1) / n0)}）`);
    }
    add('product-drop', `各品項院所數減少不超過 ${pct(config.maxProductDrop)}`, bad.length === 0, bad.length ? bad.join('；') : lines.join('、'), bad);
  } else {
    add('product-drop', '各品項院所數減少不超過門檻', true, '沒有前一版可比較，略過');
  }

  // 4. 座標在縣市外框內（只擋新出現的）
  const prevOut = new Set((prev?.hospitals || []).filter((h) => !inCountyBbox(h)).map((h) => h.code));
  const out = H.filter((h) => !inCountyBbox(h));
  const newOut = out.filter((h) => !prevOut.has(h.code));
  add('county-bbox', `座標在所屬縣市範圍內（新增越界最多 ${config.maxNewBbox} 筆）`, newOut.length <= config.maxNewBbox,
    `越界 ${out.length} 筆，其中本版新出現 ${newOut.length} 筆（既有越界只列報告、不擋發布）`,
    sample(newOut.length ? newOut : out).map((h) => `${h.code} ${h.name}（${h.city}，${h.lat}, ${h.lng}）`));

  // 5. 電話格式（只擋新出現的）
  const prevBad = new Set((prev?.hospitals || []).filter((h) => !isValidTel(h.tel)).map((h) => h.code));
  const badTel = H.filter((h) => !isValidTel(h.tel));
  const newBadTel = badTel.filter((h) => !prevBad.has(h.code));
  add('tel-format', `電話格式正確（新增錯誤最多 ${config.maxNewBadTel} 筆）`, newBadTel.length <= config.maxNewBadTel,
    `格式不符 ${badTel.length} 筆，其中本版新出現 ${newBadTel.length} 筆`,
    sample(newBadTel.length ? newBadTel : badTel).map((h) => `${h.code} ${h.name}：${h.tel}`));

  // 6. 英文欄位齊全（keep-live-data.mjs 不採用缺英文欄位的檔案；在這裡先擋，免得發布了也不會上線）
  const noEn = H.filter((h) => !h.nameEn || !h.addrEn || !h.cityEn || !h.distEn);
  add('english-fields', '每家都有英文欄位', noEn.length === 0, `缺少 ${noEn.length} 家`, sample(noEn).map((h) => h.code));

  return { ok: results.every((r) => r.ok), results };
}

/** 給維運人員看的訊息（終端機／通知用） */
export function gateMessage({ ok, results }, { context = '' } = {}) {
  const head = ok ? '品質閘門：全部通過' : '品質閘門未通過：本次不發布，線上沿用上一版資料';
  const lines = results.map((r) => `${r.ok ? '✓' : '✗'} ${r.title}：${r.detail}`);
  const tail = ok ? [] : [
    '',
    '處理方式（詳見 docs/PIPELINE.md「失敗處理」）：',
    '  1. 看 data/pipeline/out/gates.json 與 changes.md，判斷是來源出錯還是真實變動。',
    '  2. 來源出錯：修正或等待來源恢復後，重跑 npm run pipeline。',
    '  3. 確認是真實變動（例如大量院所解約）：以環境變數暫時放寬該項門檻重跑一次，例如 GATE_MAX_TOTAL_DROP=0.15 npm run pipeline。',
  ];
  return [context ? `${head}（${context}）` : head, ...lines, ...tail].join('\n');
}

/**
 * 選用：送 Google Chat 通知（署內用 Google Chat webhook）。未設定 GCHAT_WEBHOOK_URL 就什麼都不做。
 * 只接受 https://chat.googleapis.com/ 開頭的網址——webhook 網址本身含金鑰，限制主機可避免設定錯誤時把報告送到別處。
 * 通知失敗只印警告，不影響結束碼（通知是輔助，不是流程的一部分）。
 */
export async function notify(text, { url = process.env.GCHAT_WEBHOOK_URL, fetchImpl = fetch } = {}) {
  if (!url) return { sent: false, reason: '未設定 GCHAT_WEBHOOK_URL' };
  let u;
  try { u = new URL(url); } catch { return { sent: false, reason: 'GCHAT_WEBHOOK_URL 格式錯誤' }; }
  if (u.protocol !== 'https:' || u.hostname !== 'chat.googleapis.com') return { sent: false, reason: 'GCHAT_WEBHOOK_URL 必須是 https://chat.googleapis.com/…' };
  try {
    const res = await fetchImpl(u, {
      method: 'POST', headers: { 'Content-Type': 'application/json; charset=UTF-8' },
      body: JSON.stringify({ text: text.slice(0, 4000) }), signal: AbortSignal.timeout(15000),
    });
    return res.ok ? { sent: true } : { sent: false, reason: `HTTP ${res.status}` };
  } catch (e) {
    return { sent: false, reason: String(e?.message || e) };
  }
}
