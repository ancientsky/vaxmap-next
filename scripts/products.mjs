// 現站品項代碼 → 本站穩定品項 id（normalize.mjs 與測試共用）。
//
// 為什麼不只用固定對照表：現站每一季換疫苗株時會換品項代碼（VaccineId）。2026 年 10 月新冠疫苗從 LP.8.1／JN.1 換成 XFG 株，
// 舊對照表只認得 Moderna_Adult_LP81 等舊代碼，新代碼全部落到「未知品項」被丟掉，結果整個新冠群組變成 0 家，而且沒有任何檢查擋下來
// （12/14 的快照仍照常發布）。所以改成兩段：
//   1. 先查固定對照表（已知代碼，最準）；
//   2. 查不到時，用現站品項目錄（catalog，harvest.mjs 存下的 DefaultVacc）的類別 VaccKindType 加上名稱關鍵字，對應到本站穩定 id。
//      本站 id 不帶疫苗株（mod_adult、mod_child、novavax），換季不必改前端、分享連結也不會失效。
// 仍對應不到、但類別是本站認得的（CoV／PCV／Antiflu）⇒ 回傳 null，由 normalize.mjs 擋下不發布（見 unmappedKnownKinds）。
// 類別本站不認得（例如日後新增 RSV 疫苗）⇒ 只警告：那是要新增群組的產品決策，不該擋住流感與庫存更新。

export const VACCINES = [
  { id: 'flu', srcId: '流感疫苗', group: 'flu', name: '流感疫苗', short: '流感疫苗' },
  { id: 'mod_adult', srcId: 'Moderna_Adult_LP81', group: 'covid', name: 'Moderna(滿12歲以上)', short: '莫德納 12歲以上' },
  { id: 'mod_child', srcId: 'Moderna_Child_LP81', group: 'covid', name: 'Moderna(滿6個月未滿12歲)', short: '莫德納 6個月–11歲' },
  { id: 'novavax', srcId: 'COVID-19疫苗(Novavax)', group: 'covid', name: 'Novavax(≧12歲)', short: 'Novavax 12歲以上' },
  { id: 'pcv20', srcId: '20價結合型肺炎鏈球菌疫苗', group: 'pcv', name: '20價結合型肺炎鏈球菌疫苗', short: '肺鏈 PCV20' },
  { id: 'pcv21', srcId: '21價結合型肺炎鏈球菌疫苗', group: 'pcv', name: '21價結合型肺炎鏈球菌疫苗', short: '肺鏈 PCV21' },
  { id: 'antiviral', srcId: '抗病毒藥劑', group: 'antiviral', name: '抗病毒藥劑', short: '流感抗病毒藥劑' },
];

/** 本站認得的現站類別；這些類別的品項對應不到 ⇒ 擋下發布 */
export const KNOWN_KINDS = new Set(['CoV', 'PCV', 'Antiflu']);

const str = (s) => (typeof s === 'string' ? s : '');

/**
 * 依類別與名稱推斷本站 id；推不出回 null。
 * @param {{VaccineId?:string, VaccineName?:string, AbbrVaccName?:string, VaccKindType?:string}} c 現站品項目錄的一筆
 */
export function inferProduct(c) {
  const kind = str(c?.VaccKindType);
  const text = [c?.VaccineId, c?.VaccineName, c?.AbbrVaccName].map(str).join(' ');
  const covid = kind === 'CoV' || /COVID|新冠|Moderna|莫德納|Novavax|Nuvaxovid/i.test(text);
  if (covid) {
    if (/Novavax|Nuvaxovid/i.test(text)) return 'novavax';
    if (/Moderna|莫德納|Spikevax|mNEXSPIKE/i.test(text)) {
      // 兒童劑型：代碼含 Child、名稱寫 6 個月／未滿 12 歲、或多劑型（現站 115 年度兒童用多劑型）
      if (/Child|6個月|六個月|未滿\s*12|多劑/i.test(text)) return 'mod_child';
      return 'mod_adult';
    }
    return null;
  }
  if (kind === 'PCV' || /肺炎鏈球菌|PCV/i.test(text)) {
    if (/20\s*價|PCV\s*20/i.test(text)) return 'pcv20';
    if (/21\s*價|PCV\s*21/i.test(text)) return 'pcv21';
    return null;
  }
  if (/抗病毒/.test(text)) return 'antiviral';
  if (/流感疫苗|Influenza/i.test(text)) return 'flu'; // 含 115 年度的「加強型流感疫苗」等新品項
  return null;
}

/**
 * 建立「現站代碼 → 本站 id」對照：固定表優先，其餘由品項目錄推斷。
 * @param {object[]} catalog 現站品項目錄（raw.catalog），可為空
 * @returns {{ map: Map<string,string>, inferred: {srcId:string,id:string,name:string}[], unmapped: {srcId:string,kind:string,name:string}[] }}
 */
export function buildProductMap(catalog = []) {
  const map = new Map(VACCINES.map((v) => [v.srcId, v.id]));
  const inferred = [];
  const unmapped = [];
  for (const c of Array.isArray(catalog) ? catalog : []) {
    const srcId = str(c?.VaccineId);
    if (!srcId || map.has(srcId)) continue;
    const id = inferProduct(c);
    const name = str(c?.AbbrVaccName) || str(c?.VaccineName);
    if (id) {
      map.set(srcId, id);
      inferred.push({ srcId, id, name });
    } else unmapped.push({ srcId, kind: str(c?.VaccKindType), name });
  }
  return { map, inferred, unmapped };
}

/** 對應不到、且類別是本站認得的品項（應擋下發布） */
export const unmappedKnownKinds = (unmapped) => unmapped.filter((u) => KNOWN_KINDS.has(u.kind));
