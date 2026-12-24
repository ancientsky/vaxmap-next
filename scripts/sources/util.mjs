// 各資料來源 adapter 共用的小工具：讀 CSV／JSON、醫事機構代碼、縣市行政區、電話、21 碼看診星期。
//
// 為什麼自己寫 CSV 解析而不加套件：健保署的檔案是標準 CSV（RFC 4180：雙引號包欄位、"" 代表引號），
// 幾十行就能正確處理；少一個相依套件，資訊室接手時少一個要追蹤更新與弱點的東西。
import fs from 'node:fs';

// 錯誤與警告可能夾帶來源資料：去除控制字元再印，避免換行後偽造 GitHub Actions 的 ::workflow-command::
export const logSafe = (s) => String(s).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 300);

const MAX_FILE_BYTES = 200 * 1024 * 1024; // 健保署最大的檔（診所、藥局）約數十 MB，留餘裕；超過視為異常

/**
 * 位元組 → 字串。健保署檔案多為 UTF-8（可能帶 BOM），但政府開放資料偶有 Big5；
 * UTF-8 解出替代字元（U+FFFD）時改用 Big5 再解一次。「待以實際檔驗證」實際編碼。
 */
export function decodeText(buf) {
  let s = new TextDecoder('utf-8').decode(buf);
  if (s.includes('�')) {
    try {
      const b = new TextDecoder('big5').decode(buf);
      if (!b.includes('�')) s = b;
    } catch { /* 沒有完整 ICU 的 Node 不支援 big5，保留 UTF-8 結果 */ }
  }
  return s.replace(/^﻿/, '');
}

/** RFC 4180 CSV → 二維陣列（支援雙引號欄位內的逗號、換行與 "" 跳脫；CRLF／LF 皆可） */
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else q = false;
      } else field += c;
    } else if (c === '"' && field === '') q = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.length > 1 || row[0] !== '') rows.push(row);
      row = [];
    } else field += c;
  }
  if (field !== '' || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
  return rows;
}

/**
 * 讀表格檔（.csv 或 .json）→ { header: string[], rows: object[] }。
 * JSON 接受「物件陣列」或 { data|records|result: 物件陣列 }（開放資料 API 常見包法）。
 * 欄位名稱去前後空白，值一律轉成去前後空白的字串（來源型別不可信）。
 */
export function readTable(file) {
  const st = fs.statSync(file);
  if (st.size > MAX_FILE_BYTES) throw new Error(`${file} 過大（${st.size} bytes）`);
  const text = decodeText(fs.readFileSync(file));
  const str = (v) => (v === null || v === undefined ? '' : String(v).trim());
  if (/\.json$/i.test(file) || /^\s*[[{]/.test(text.slice(0, 50))) {
    let j = JSON.parse(text);
    if (!Array.isArray(j)) j = j?.data ?? j?.records ?? j?.result ?? [];
    if (!Array.isArray(j)) throw new Error(`${file} 不是物件陣列`);
    const header = [...new Set(j.flatMap((o) => (o && typeof o === 'object' ? Object.keys(o) : [])))].map((k) => k.trim());
    const rows = j.filter((o) => o && typeof o === 'object').map((o) => {
      const r = Object.create(null);
      for (const k of Object.keys(o)) r[k.trim()] = str(o[k]);
      return r;
    });
    return { header, rows };
  }
  const [head = [], ...body] = parseCsv(text);
  const header = head.map((h) => h.trim());
  const rows = body.map((cells) => {
    const r = Object.create(null); // 欄名來自外部檔案：不用一般物件，避免 __proto__ 這類欄名改寫原型
    header.forEach((h, i) => { r[h] = str(cells[i]); });
    return r;
  });
  return { header, rows };
}

/**
 * 找欄位：每個邏輯欄位給幾個候選名稱（健保署不同檔案對同一欄位用字不同，例如「醫事機構代碼」與「醫事機構代號」），
 * 回傳 { 邏輯名: 實際欄名 }。比對時忽略全形／半形與空白的差異（39334 的實際欄名用全形「－」，官方說明寫半形「-」）。必要欄位找不到 → 丟出例外，訊息列出實際欄名，方便對照官方欄位說明修正。
 */
const colKey = (s) => s.normalize('NFKC').replace(/[‐‑–—−]/g, '-').replace(/\s+/g, '');
export function mapColumns(header, spec, { file = '', required = [] } = {}) {
  const out = {};
  const actual = new Map(header.map((h) => [colKey(h), h]));
  for (const [key, candidates] of Object.entries(spec)) {
    out[key] = candidates.map((c) => actual.get(colKey(c))).find((h) => h !== undefined);
  }
  const missing = required.filter((k) => !out[k]);
  if (missing.length) {
    throw new Error(`${file} 缺少必要欄位：${missing.map((k) => `${k}（${spec[k].join('／')}）`).join('、')}；` +
      `實際欄位：${logSafe(header.join(','))}。請對照健保署欄位說明更新 adapter 的欄位對照表。`);
  }
  return out;
}

/**
 * 醫事機構代碼：10 碼數字；分院區另加 1 個英文字母（0101090517a、0433050018B），大小寫有意義（不同院區），
 * 一律保留原樣。現站資料另有 350102A107 這類衛生所／接種站代碼（10 碼含字母），也接受。
 * 不合格回傳 null。
 */
const CODE_RE = /^(?:\d{10}[A-Za-z]?|[0-9A-Za-z]{10,11})$/;
export function normCode(v) {
  const s = String(v ?? '').trim().replace(/^'/, ''); // Excel 匯出常在前面加 ' 保留前導 0
  return CODE_RE.test(s) ? s : null;
}

export const CITIES = ['臺北市', '新北市', '基隆市', '桃園市', '新竹市', '新竹縣', '苗栗縣', '臺中市', '彰化縣', '南投縣', '雲林縣', '嘉義市', '嘉義縣', '臺南市', '高雄市', '屏東縣', '宜蘭縣', '花蓮縣', '臺東縣', '澎湖縣', '金門縣', '連江縣'];

/** 地址前處理：全半形統一、台→臺、去郵遞區號；用於判斷縣市行政區與比對（不改寫要發布的地址文字） */
export function prepAddr(s) {
  return String(s ?? '').normalize('NFKC').replace(/台/g, '臺').replace(/巿/g, '市').replace(/\s+/g, '').replace(/^\d{3,6}/, '');
}

// 官方鄉鎮市區名（與 romanize.mjs 共用 data/districts-en.json 的鍵「縣市|行政區」）
const DISTRICTS = (() => {
  const t = JSON.parse(fs.readFileSync(new URL('../../data/districts-en.json', import.meta.url), 'utf8')).districts;
  const m = new Map();
  for (const k of Object.keys(t)) {
    const [c, d] = k.split('|');
    if (!m.has(c)) m.set(c, []);
    m.get(c).push(d);
  }
  for (const list of m.values()) list.sort((a, b) => b.length - a.length); // 長的先比（「前鎮區」不會被當成「前鎮」）
  return m;
})();

/**
 * 由地址判斷縣市、行政區：縣市取地址開頭，行政區以官方鄉鎮市區名稱表比對（不用「到第一個區鄉鎮市字為止」
 * 的猜法——「前鎮區」「平鎮區」「新市區」會被切成「前鎮」「平鎮」「新市」）。
 * 用途是健保署地址（沒有獨立的行政區欄位）；舊制地址（例如「臺北縣板橋市」）判斷不出時回傳空字串，
 * 由合併程式退回 harvest 的值。
 */
export function cityDist(addr) {
  const a = prepAddr(addr);
  const city = CITIES.find((c) => a.startsWith(c)) || '';
  let dist = '';
  if (city) {
    const rest = a.slice(city.length);
    dist = (DISTRICTS.get(city) || []).find((d) => rest.startsWith(d)) || '';
  }
  return { city, dist };
}

/** 比對用的正規化：去空白、全半形、台→臺、去郵遞區號、「之」前後一致 */
export const normForCompare = (s) => prepAddr(s).replace(/[()（）]/g, '').replace(/[-－‐]/g, '-');

/** 電話主號碼的數字（去掉分機與「或」之後的號碼）；括號內不含 0 的區碼補 0：(2)22573198 → 0222573198 */
export function telDigits(tel) {
  let s = String(tel ?? '').normalize('NFKC').split(/#|轉|分機|ext\.?|或|、|,|\//i)[0];
  s = s.replace(/^\(\s*([1-9]\d{0,2})\s*\)/, '0$1');
  return s.replace(/\D/g, '');
}

/**
 * 臺灣電話格式：主號碼數字為 0 開頭、共 9–10 碼（市話含區碼 9–10 碼、手機 10 碼）。
 * 只檢查「打得通的形狀」，不檢查號碼是否存在。
 */
export const isValidTel = (tel) => /^0[2-9]\d{7,8}$/.test(telDigits(tel));

/**
 * 健保署「看診星期」21 碼 → 本站 hours（週一..週日 位元遮罩：1=上午 2=下午 4=晚上）。
 * 依健保署欄位說明（data.gov.tw 39291）：第 1–7 碼為週一至週日上午、8–14 碼下午、15–21 碼晚上；
 * 「N」＝開診、「Y」＝休診（注意：與直覺相反，Y 是休診）。格式不符回傳 null。
 */
export function hours21ToMask(s) {
  const v = String(s ?? '').trim().toUpperCase();
  if (!/^[YN]{21}$/.test(v)) return null;
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (let d = 0; d < 7; d++) {
    if (v[d] === 'N') out[d] |= 1;
    if (v[7 + d] === 'N') out[d] |= 2;
    if (v[14 + d] === 'N') out[d] |= 4;
  }
  return out;
}

/**
 * 日期字串 → YYYY-MM-DD。接受 2026-12-14、2026/12/14、20261214、民國 1151214、115/12/14。
 * 健保署檔案實際用哪一種「待以實際檔驗證」，所以都收。不合格回傳 null。
 */
export function parseDate(v) {
  const s = String(v ?? '').trim();
  let m;
  let y;
  if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/)) || (m = s.match(/^(\d{4})(\d{2})(\d{2})$/))) y = +m[1];
  else if ((m = s.match(/^(\d{2,3})[-/.](\d{1,2})[-/.](\d{1,2})/)) || (m = s.match(/^(\d{2,3})(\d{2})(\d{2})$/))) y = +m[1] + 1911;
  else return null;
  const mo = +m[2], d = +m[3];
  if (y < 1990 || y > 2200 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

/** 時間字串 → ISO 8601（無時區者視為臺北時間）；不合格回傳 null */
export function toIso(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}T/.test(s) && Number.isFinite(Date.parse(s))) return new Date(Date.parse(s)).toISOString();
  const d = parseDate(s);
  if (!d) return null;
  const t = s.match(/(\d{1,2}):(\d{2})(?::(\d{2}))?\s*$/);
  const iso = `${d}T${t ? `${t[1].padStart(2, '0')}:${t[2]}:${t[3] || '00'}` : '00:00:00'}+08:00`;
  return Number.isFinite(Date.parse(iso)) ? new Date(Date.parse(iso)).toISOString() : null;
}

/** 檔案修改時間（ISO），作為沒有更好來源時的 fetchedAt */
export const mtimeIso = (file) => fs.statSync(file).mtime.toISOString();

/** 讀 JSON 檔；不存在回傳 fallback */
export function readJson(file, fallback = undefined) {
  if (!file || !fs.existsSync(file)) return fallback;
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
