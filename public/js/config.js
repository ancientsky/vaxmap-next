// 站外介接設定：嵌入白名單、新官網網址、錯誤回報表單。正式上線時只需改這一個檔（步驟見 docs/EMBEDDING.md）。
// 刻意集中成常數、不從網址或資料檔讀：這些值決定「跟誰交換訊息、把民眾帶到哪裡」，不能讓外部輸入改動。

/**
 * 可以嵌入本站並與本站交換 postMessage 的宿主 origin（scheme + host + port，結尾不加斜線）。
 * - 只用完全相等比對，不支援萬用字元：`*.gov.tw` 之類的寫法會讓任何子網域（包含被入侵的舊站）都能下指令。
 * - 原型階段只有新官網原型所在的 GitHub Pages；正式上線改成官方網域，例如 'https://www.cdc.gov.tw'。
 * - 這裡管的是「訊息」；「能不能被框住」由 HTTP 標頭 frame-ancestors 決定（meta CSP 無法設定），兩邊要一起改。
 */
export const EMBED_ALLOWED_ORIGINS = Object.freeze(['https://ancientsky.github.io']);

/**
 * 新官網的根網址（含 basePath，結尾不加斜線）。反向連結（疫苗與預防接種、公費對象與接種時程）、
 * 「資訊有誤？」回報表單都由此組出。正式上線改成 'https://www.cdc.gov.tw'。
 */
export const NEW_SITE_BASE = 'https://ancientsky.github.io/new_cdc_prototype';

/**
 * 新官網各語言的路徑前綴（與新官網 site.config.mjs 的 langs[].path 相同）。
 * 本站有、新官網沒有的語言（目前是韓文）一律連英文版，比連到中文版更可能看得懂。
 */
export const NEW_SITE_LANG_PATHS = Object.freeze({
  'zh-Hant': '', en: '/en', ja: '/ja', tl: '/tl', vi: '/vi', id: '/id', th: '/th',
});
export const NEW_SITE_FALLBACK_LANG_PATH = '/en';

/**
 * 本站品項群組 → 新官網疫苗頁 slug（新官網 content/vaccines/*.json 的 slug）。
 * 抗病毒藥劑不是疫苗、新官網沒有對應的疫苗頁，故不列（改連疫苗專區的公費疫苗一覽）。
 */
export const NEW_SITE_VACCINE_SLUGS = Object.freeze({ flu: 'influenza', covid: 'covid-19', pcv: 'pneumococcal' });

/**
 * 院所資訊錯誤回報表單（新官網）。只帶醫事機構代碼（?code=），不帶任何個資或使用者位置；
 * 錯誤類型與說明由民眾在表單上填；收件單位先由資訊室收（Yulun 2026-12-15 決定），改收件單位只要改新官網的表單設定，這裡不用動。
 * 新官網頁面：new_cdc_prototype PR #178（7 種語言都有，ko 連 /en/）。設為 null 即可隱藏連結（例如表單停用時）。
 * @type {string|null}
 */
export const REPORT_FORM_PATH = '/vaccines/sites/report/';
