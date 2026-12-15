// 嵌入模式（embed=1）與宿主之間的 postMessage 協定。規格與理由見 docs/EMBEDDING.md。
// 本檔只放純函式（不在 import 時碰 window／document），讓 node --test 可以直接測。
import { EMBED_ALLOWED_ORIGINS } from './config.js';

export const MSG_STATE = 'vaxmap:state';
export const MSG_SET = 'vaxmap:set';

/**
 * 是否為嵌入模式：網址 hash 的 embed=1（主要；與其他深連結參數同一處）或 query 的 ?embed=1（issue 與 denguemap 的寫法）。
 * 只認字串 '1'：'true'、'yes'、空值一律不算，避免日後擴充值時意外開啟。只在載入時讀一次（見 app.js），
 * 之後 hash 改變不會切換模式——嵌入與否是宿主決定的版面，不是使用者可以中途切換的狀態。
 */
export function parseEmbed(search, hash) {
  const get = (s) => {
    try { return new URLSearchParams(String(s ?? '').replace(/^[?#]/, '')).getAll('embed'); } catch { return []; }
  };
  return get(hash).includes('1') || get(search).includes('1');
}

/** 從 query 或 hash 字串移除 embed 參數（保留其餘參數的原始順序與編碼） */
export function stripEmbedParam(s) {
  const raw = String(s ?? '').replace(/^[?#]/, '');
  if (!raw) return '';
  return raw.split('&').filter((kv) => kv && kv.split('=')[0] !== 'embed').join('&');
}

/**
 * 「開完整版」的網址：同一頁、同樣的篩選與視野，但不含 embed。
 * hashState 為 encodeState() 的結果（不含 '#'）；loc 只需 origin、pathname、search。
 */
export function fullVersionUrl(loc, hashState) {
  const search = stripEmbedParam(loc.search);
  const hash = stripEmbedParam(hashState);
  return `${loc.origin}${loc.pathname}${search ? `?${search}` : ''}${hash ? `#${hash}` : ''}`;
}

/** 嵌入時寫回網址的 hash：保留 embed=1，重新整理 iframe 後仍是嵌入版面 */
export function embedHash(hashState) {
  return hashState ? `${hashState}&embed=1` : 'embed=1';
}

/** origin 是否在白名單內（完全相等；'null'、空字串、萬用字元一律不接受） */
export function isAllowedOrigin(origin, allow = EMBED_ALLOWED_ORIGINS) {
  return typeof origin === 'string' && origin !== 'null' && allow.includes(origin);
}

/**
 * 要把狀態送給誰：document.referrer 的 origin 在白名單內才回傳，否則 null（不送）。
 * 不用 '*'：被不明網站框住時，篩選狀態雖不含座標，也沒有理由告訴它。
 */
export function parentTargetOrigin(referrer, allow = EMBED_ALLOWED_ORIGINS) {
  let origin;
  try { origin = new URL(String(referrer ?? '')).origin; } catch { return null; }
  return isAllowedOrigin(origin, allow) ? origin : null;
}

/**
 * 回報給宿主的訊息：只有篩選狀態，刻意不含地圖視野、搜尋字串與使用者座標
 * （定位後的視野中心近似住處；搜尋字串可能含個人輸入）。
 */
export function buildStateMessage(s) {
  return {
    type: MSG_STATE,
    city: s.city || '',
    dist: s.dist || '',
    groups: [...(s.groups || [])],
    products: [...(s.products || [])],
    today: !!s.openToday,
    stock: !!s.inStock,
    id: Number.isSafeInteger(s.id) ? s.id : null,
  };
}

/**
 * 驗證宿主送來的 vaxmap:set。合格回傳 { city }，否則 null。
 * city 必須是已知縣市（cities：Set 或陣列）；空字串代表「全部縣市」。其他欄位一律忽略。
 */
export function parseSetMessage(data, cities) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  if (data.type !== MSG_SET || typeof data.city !== 'string') return null;
  const city = data.city.trim();
  if (city === '') return { city: '' };
  const known = cities instanceof Set ? cities.has(city) : Array.isArray(cities) && cities.includes(city);
  return known ? { city } : null;
}

