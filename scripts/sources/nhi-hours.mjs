// 來源 adapter：健保署「全民健康保險特約院所固定服務時段」（data.gov.tw 39291）。每日更新。
// 提供：每週固定看診時段 → 本站 hours（週一..週日位元遮罩，1=上午 2=下午 4=晚上，見 docs/DATA_SCHEMA.md）。
//
// 欄位依 data.gov.tw 主要欄位說明：醫事機構代碼、醫事機構名稱、業務組別、特約類別、看診年度、看診星期、
// 看診備註、開業狀況、資料集更新時間。「看診星期」21 碼：1–7 碼週一至週日上午、8–14 碼下午、15–21 碼晚上，
// N＝開診、Y＝休診（已由資料集說明確認）。實際欄名「待以實際檔驗證」。
//
// 注意語意差異（列為待確認事項，見 docs/PIPELINE.md）：這是院所的「門診」時段；現站的時段欄位
// （FluOperationTimeData）可能是「接種」時段。兩者多數相同，但有院所只在部分門診時段接種。
// 若業務單位認為應以接種時段為準，把 scripts/sources/priority.json 的 hours 順序改為 harvest 優先即可。
import { readTable, mapColumns, normCode, hours21ToMask, toIso, logSafe } from './util.mjs';
import { findFiles, fetchedAtFor, DEFAULT_NHI_DIR } from './nhi-common.mjs';

export const SOURCE = 'nhi-hours';

const COLUMNS = {
  code: ['醫事機構代碼', '醫事機構代號'],
  name: ['醫事機構名稱'],
  year: ['看診年度'],
  week: ['看診星期'],
  remark: ['看診備註'],
  status: ['開業狀況', '機構開業狀況'],
  updatedAt: ['資料集更新時間'],
};

// 開業狀況代碼（data.gov.tw 39291 說明）：0 開業、2 歇業、3 公告註銷，另有 6、7、9、A、B、C 等停業／停約類代碼。
// 只有 0 視為營業中。
export const OPEN_STATUS = '0';

export function load({ dir = process.env.NHI_DIR || DEFAULT_NHI_DIR } = {}) {
  const [f] = findFiles(dir, 'hours');
  if (!f) return null;
  const { header, rows } = readTable(f.file);
  const col = mapColumns(header, COLUMNS, { file: f.file, required: ['code', 'week'] });
  const warnings = [];
  const byCode = new Map();
  for (const r of rows) {
    const code = normCode(r[col.code]);
    if (!code) { warnings.push(`醫事機構代碼不合格：${logSafe(r[col.code]).slice(0, 20)}`); continue; }
    const hours = hours21ToMask(r[col.week]);
    if (!hours) { warnings.push(`${code} 看診星期格式不合格（應為 21 碼 Y/N）：${logSafe(r[col.week]).slice(0, 30)}`); continue; }
    const year = col.year ? Number(r[col.year]) || 0 : 0;
    const prev = byCode.get(code);
    // 同一院所可能有多個看診年度（跨年時新舊並存）：取年度較新者
    if (prev && prev.year > year) continue;
    byCode.set(code, {
      code,
      hours,
      year,
      status: col.status ? r[col.status] : OPEN_STATUS,
      closed: col.status ? r[col.status] !== '' && r[col.status] !== OPEN_STATUS : false,
      remark: col.remark ? r[col.remark] : '',
      sourceUpdatedAt: col.updatedAt ? toIso(r[col.updatedAt]) : null,
    });
  }
  return { source: SOURCE, fetchedAt: fetchedAtFor(dir, f.id, f.file), files: [f.file], records: [...byCode.values()], warnings };
}
