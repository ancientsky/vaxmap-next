// 來源 adapter：健保署「健保特約醫事機構」（醫學中心／區域醫院／地區醫院／診所／藥局，data.gov.tw 39280–39284）。
// 提供：名稱、地址、電話、特約類別、終止合約或歇業日期。每日更新。
//
// 為什麼用它當名稱／地址／電話的正本：這是健保署依法維護的特約名冊，院所變更名稱、搬家都必須向健保署申報；
// 現站爬下來的資料則不知道誰負責、何時更新（見 docs/PIPELINE.md）。
//
// 欄位名稱依 data.gov.tw 資料集頁面的「主要欄位說明」：醫事機構代碼、醫事機構名稱、醫事機構種類、電話、地址、
// 分區業務組、特約類別、服務項目、診療科別、終止合約或歇業日期、固定看診時段、備註、縣市別代碼、合約起日。
// 實際檔案的欄名「待以實際檔驗證」（nhi-check.yml）；下方每個欄位都列了候選名稱，對不上時錯誤訊息會列出實際欄名。
import { readTable, mapColumns, normCode, parseDate, logSafe } from './util.mjs';
import { findFiles, fetchedAtFor, DEFAULT_NHI_DIR } from './nhi-common.mjs';

export const SOURCE = 'nhi-institutions';

const COLUMNS = {
  code: ['醫事機構代碼', '醫事機構代號'],
  name: ['醫事機構名稱'],
  kind: ['醫事機構種類'],
  tel: ['電話', '醫事機構電話'],
  addr: ['地址', '醫事機構地址'],
  branch: ['分區業務組', '業務組別'],
  contractType: ['特約類別'],
  services: ['服務項目'],
  departments: ['診療科別'],
  endDate: ['終止合約或歇業日期'],
  fixedHours: ['固定看診時段'],
  remark: ['備註'],
  countyCode: ['縣市別代碼'],
  contractStart: ['合約起日'],
};

/**
 * @param {{ dir?: string, today?: string }} [opts] today：YYYY-MM-DD（臺北），用來判斷終止日期是否已到
 * @returns {{ source, fetchedAt, files, records, warnings } | null}
 */
export function load({ dir = process.env.NHI_DIR || DEFAULT_NHI_DIR, today } = {}) {
  const files = findFiles(dir, 'institutions');
  if (!files.length) return null;
  const warnings = [];
  const byCode = new Map();
  let fetchedAt = null;
  const day = today || new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date());
  for (const { id, title, file } of files) {
    const { header, rows } = readTable(file);
    const col = mapColumns(header, COLUMNS, { file, required: ['code', 'name', 'addr', 'tel'] });
    const t = fetchedAtFor(dir, id, file);
    if (!fetchedAt || t < fetchedAt) fetchedAt = t; // 多個檔取最舊的時間：代表「整份名冊至少新到這時候」
    for (const r of rows) {
      const code = normCode(r[col.code]);
      if (!code) { warnings.push(`${id} 醫事機構代碼不合格：${logSafe(r[col.code]).slice(0, 20)}`); continue; }
      const endDate = col.endDate ? parseDate(r[col.endDate]) : null;
      const rec = {
        code,
        name: r[col.name],
        addr: r[col.addr],
        tel: r[col.tel],
        kind: col.kind ? r[col.kind] : '',
        contractType: col.contractType ? r[col.contractType] : '',
        countyCode: col.countyCode ? r[col.countyCode] : '',
        endDate,
        // 終止合約或歇業日期已到 → 視為歇業；合併程式依 priority.json 的 excludeClosed 決定是否排除
        closed: !!(endDate && endDate <= day),
        dataset: id,
        datasetTitle: title,
      };
      if (byCode.has(code)) warnings.push(`醫事機構代碼 ${code} 在健保署檔案中重複（${byCode.get(code).dataset}、${id}），保留後者`);
      byCode.set(code, rec);
    }
  }
  return { source: SOURCE, fetchedAt, files: files.map((f) => f.file), records: [...byCode.values()], warnings };
}
