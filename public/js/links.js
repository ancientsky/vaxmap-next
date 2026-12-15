// 連回新官網的網址（反向連結、公費對象與接種時程、資訊有誤回報）。純函式，網址根與路徑都在 config.js。
import {
  NEW_SITE_BASE, NEW_SITE_LANG_PATHS, NEW_SITE_FALLBACK_LANG_PATH, NEW_SITE_VACCINE_SLUGS, REPORT_FORM_PATH,
} from './config.js';

/** 新官網的語言路徑前綴；新官網沒有的語言（ko 等）連英文版 */
export function newSiteLangPath(lang) {
  return Object.prototype.hasOwnProperty.call(NEW_SITE_LANG_PATHS, lang) ? NEW_SITE_LANG_PATHS[lang] : NEW_SITE_FALLBACK_LANG_PATH;
}

/** 新官網網址：path 以 '/' 開頭 */
export function newSiteUrl(path, lang) {
  return `${NEW_SITE_BASE}${newSiteLangPath(lang)}${path}`;
}

/** 頁尾「疫苗與預防接種（新官網）」→ 疫苗專區 */
export function vaccinesHubUrl(lang) {
  return newSiteUrl('/vaccines/', lang);
}

/**
 * 查無結果時的「公費對象與接種時程」連結：回傳 [{ group, href }]。
 * - 有選疫苗群組（flu／covid／pcv）：每個群組一個連結，連到該疫苗頁的「公費」段落（#funded）。
 * - 沒選、或只選抗病毒藥劑：一個連結，連到疫苗專區的公費疫苗一覽（#vx-funded），group 為 null。
 * 新官網的疫苗頁是「一級內容」，外文版要人工審閱過才會產生頁面（新官網 scripts/lib/pages.mjs 的 langAvailable），
 * 各疫苗審閱進度不同、會隨時間改變；為了不把人帶到 404，繁中連疫苗頁，外文一律連該語言的疫苗專區（每種語言都有）。
 */
export function fundedInfoLinks(groups, lang) {
  const slugs = [...new Set(groups || [])].filter((g) => NEW_SITE_VACCINE_SLUGS[g]);
  if (!slugs.length || lang !== 'zh-Hant') return [{ group: null, href: newSiteUrl('/vaccines/#vx-funded', lang) }];
  return slugs.map((g) => ({ group: g, href: newSiteUrl(`/vaccines/${NEW_SITE_VACCINE_SLUGS[g]}/#funded`, lang) }));
}

// 醫事機構代碼：10 碼英數，分院區再加 1 個英文字母（例：0101090517a）
const CODE_RE = /^[0-9A-Za-z]{10}[A-Za-z]?$/;

/** 「資訊有誤？」→ 新官網回報表單，只帶院所代碼；代碼不合格（或沒有）、或表單路徑未設定（config.js）時回傳 null，不顯示連結 */
export function reportUrl(code, lang, formPath = REPORT_FORM_PATH) {
  if (!formPath || typeof code !== 'string' || !CODE_RE.test(code)) return null;
  return `${newSiteUrl(formPath, lang)}?code=${encodeURIComponent(code)}`;
}
