# 院所資料管線（給資訊室接手用）

疫苗地圖子系統納入新官網契約、由廠商維運，資訊室要能接手（2026-12-14 決定）。這份文件寫到「照著做就能跑、
壞了知道看哪裡」。設計理由的完整版在新官網原型 `docs/map-integration.md` §4 與本 repo issue #16。

## 一句話

**每個欄位都從「最該負責的單位」拿資料，以醫事機構代碼合併，過品質閘門才發布，並記下每個欄位的來源。**

目前 `hospitals.json` 全部來自爬現站（`scripts/harvest.mjs`，見 `docs/HARVEST.md`）：約 280 次請求、近 100 MB、
只能在國內機器跑；資料錯了也不知道該找誰改。這條管線把來源拆開，爬取只留作過渡。

## 為什麼這樣設計

| 原則 | 為什麼 |
| --- | --- |
| 院所基本資料與庫存分開來源、分開頻率 | 名稱、地址、時段一天變一次就很多；庫存一天變好幾次。綁在一起，就得用庫存的頻率重抓全部，或用名冊的頻率更新庫存，兩邊都不對 |
| 以醫事機構代碼為唯一鍵 | 現站內部 Id 是它資料庫的流水號，換系統就變；醫事機構代碼由健保署核發，健保、接種、庫存系統都認得。分院區另加 1 碼英文字母（`0101090517a`、`0433050018B`），大小寫代表不同院區，一律保留原樣 |
| 每個欄位記來源與時間（provenance） | 民眾回報「地址錯了」，要知道該找健保署、衛生局還是接種系統改；也能看出某個來源是不是很久沒更新 |
| 品質閘門不過就不發布 | 來源出錯時（檔案只下載一半、欄位改名），合併程式仍會「成功」產生一份看似正常的檔案；直接發布，民眾會看到大量院所消失。院所同時大量停止接種幾乎不會發生，所以「比上一版突然少很多」幾乎都是來源出錯 |
| 前端契約不變 | 輸出仍是 `docs/DATA_SCHEMA.md` 的 `hospitals.json`，並經過同一個 `scripts/sanitize.mjs`；前端、新官網的接種點快照、`keep-live-data.mjs` 都不用改 |
| 不爬網頁 | 爬取依賴現站未公開的內部介面，改版就斷，也對現站造成負擔 |

## 流程圖

```
                         ┌───────────────── 每日 ─────────────────┐
健保署開放資料 ──下載──→ 特約名冊（39280–39284）  名稱、地址、電話、歇業
（data.gov.tw）          固定服務時段（39291）    每週看診時段 → hours
                         特定假期服務時段（39334） 連假逐日時段 → holiday-hours.json（側檔）
                                                         │
署內合約院所匯出（待確認）─→ niis-contract  合約院所名單、提供品項 │
署內庫存匯出（待確認）   ─→ stock          有／無庫存            ├─→ merge.mjs ─→ 品質閘門 ─┬→ hospitals.json（前端契約）
現站爬取（過渡）         ─→ harvest        上述兩者的過渡來源＋座標  │   （依代碼合併、       │  ├→ provenance.json（每欄來源）
衛生局修正（後台／PR）   ─→ overrides      預約電話、網址、備註    │    priority.json      │  ├→ changes.json／.md（異動紀錄）
TGOS 門牌定位（地址變更時）→ geocode 快取  座標                   ┘    決定欄位優先順序）  │  └→ holiday-hours.json
                                                                                         └→ 不過：不發布、沿用上一版、
                                                                                            結束碼 2、（選用）Google Chat 通知
```

## 來源一覽

| 來源（adapter） | 檔案 | 提供 | 狀態 |
| --- | --- | --- | --- |
| `nhi-institutions` | `scripts/sources/nhi-institutions.mjs` | 名稱、地址、電話、特約類別、終止合約或歇業日期 | 可用；欄名待以實際檔驗證 |
| `nhi-hours` | `scripts/sources/nhi-hours.mjs` | 「看診星期」21 碼 → `hours`；開業狀況 | 可用；欄名待以實際檔驗證 |
| `nhi-holiday-hours` | `scripts/sources/nhi-holiday-hours.mjs` | 連假逐日時段（只進側檔，前端契約沒有這個欄位） | 可用；日期格式待以實際檔驗證 |
| `harvest` | `scripts/sources/harvest.mjs` | 包裝現行爬取的 `hospitals.json`：合約名單、品項、庫存、座標、預約資訊；品項目錄 | 過渡用 |
| `niis-contract` | `scripts/sources/niis-contract.mjs` | 合約院所名單、提供品項、預約資訊 | **預留介面**：系統待資訊室確認 |
| `stock` | `scripts/sources/stock.mjs` | 庫存有／無 | **預留介面**：系統待資訊室確認 |
| `geocode` | `scripts/sources/geocode.mjs` | 以地址為鍵的座標快取；TGOS 補定位 | 可用；需 TGOS 金鑰才會連網 |
| `overrides` | `scripts/sources/overrides.mjs` | 衛生局修正：只收 `apptTel`、`apptUrl`（限 https）、`note` | 可用 |

每個 adapter 輸出同一種中介格式：`{ source, fetchedAt, records: [{ code, ...欄位 }] }`；來源不可用時回傳
`{ source, unavailable: '原因' }`（或 `null`＝沒有檔案），合併程式就依 `priority.json` 退回下一個來源。
`geocode` 例外：它以地址（而非代碼）為鍵，另提供 `lookup(地址)`。

`niis-contract` 與 `stock` 的檔案格式（介面契約）寫在各自檔案開頭的註解。資訊室確認系統後，只要讓該系統排程輸出那個格式、
把路徑設在環境變數，合併程式就會自動改用，不需改程式。

### 欄位優先順序（`scripts/sources/priority.json`）

過渡期（現在）的設定：

| 欄位 | 依序找 | 說明 |
| --- | --- | --- |
| 合約院所名單 | niis-contract → harvest | 名單上沒有就不出現在地圖上 |
| 名稱、地址、電話 | nhi-institutions → harvest | 健保署名冊沒有這家時退回 harvest |
| 看診時段 | nhi-hours → harvest | 見「待確認事項」：門診時段與接種時段的差異 |
| 座標 | geocode → harvest | harvest 的座標只有在它的地址與採用的地址相同時才算數；地址變了又沒定位，暫用舊座標並列入待定位清單 |
| 提供品項 | niis-contract → harvest | |
| 庫存 | stock → harvest | 每個品項分開找；都找不到視為「無庫存」（寧可請民眾先電洽，也不在不知道時顯示有貨） |
| 預約電話、網址、備註 | overrides → niis-contract → harvest | |

`excludeClosed: true`：健保署標示終止合約或歇業（日期已到）、或固定服務時段的開業狀況不是 0 的院所不發布，寫進異動紀錄的「歇業」。

要換正本只改 `priority.json`，不改程式。例如業務單位決定時段以接種系統為準，把 `hours` 改成 `["harvest", "nhi-hours"]`。

### 其他規則

- **id**：前端深連結（`?id=`）需要整數 id。合併程式維護 `state/ids.json`（代碼 → id）：既有院所沿用現站 Id（舊連結不失效），
  新院所從最大值往上編，之後永遠不變。**這個檔要保存**（見「狀態檔」）。
- **快照時間**（`meta.generatedAt`，畫面上的「資料時間」）＝提供庫存的來源中最舊的時間。民眾用它判斷庫存可不可信，
  不能因為健保署名冊是今天的，就讓昨天的庫存看起來像今天的。
- **縣市、行政區**：地址從哪個來源來，縣市行政區就跟著它；健保署地址以官方鄉鎮市區名稱表（`data/districts-en.json`）判斷，
  判斷不出（例如舊制「臺北縣板橋市」）就退回 harvest 的地址。
- **英文轉寫**：沿用 `scripts/romanize.mjs`。

## 每一步怎麼單獨重跑

全部指令在 repo 根目錄執行（需要 Node.js 26 與 `npm ci`）。每一步只讀上一步的檔案，可以單獨重跑。

| 步驟 | 指令 | 讀 | 寫 |
| --- | --- | --- | --- |
| 1. 下載健保署資料 | `npm run pipeline:fetch` | 網路（data.gov.tw、info.nhi.gov.tw） | `data/pipeline/sources/nhi/<資料集 id>.csv`、`manifest.json` |
| 2.（過渡）爬現站 | `npm run harvest && npm run normalize` | 現站（只能國內） | `public/data/hospitals.json` |
| 3. 合併＋閘門 | `npm run pipeline`（只出報告不發布：`node scripts/merge.mjs --dry-run`） | 1、2 的輸出、署內匯出檔、修正檔、座標快取、上一版 | `data/pipeline/out/*`、`data/pipeline/state/ids.json` |
| 4. 補定位 | `npm run pipeline:geocode` | `out/geocode-pending.json` | `state/geocode-cache.json`（需 TGOS 金鑰；沒有就只列清單） |
| 5. 比對報告 | `npm run pipeline:compare` | 1 的名冊、2 的 `hospitals.json` | `out/compare.md`、`compare.json` |

補完定位（步驟 4）後重跑步驟 3，新地址就會用新座標。

### 輸出（`data/pipeline/out/`）

| 檔案 | 內容 |
| --- | --- |
| `hospitals.json` | 前端契約，閘門通過才寫入；不通過時維持上一版 |
| `provenance.json` | `hospitals[代碼][欄位] = { source, fetchedAt }`（庫存為每個品項各一筆；`coords.stale: true`＝地址已變、座標未更新）。一家一行，方便 diff |
| `changes.json`、`changes.md` | 與上一版相比的新增、歇業／移出名單（附原因）、看診時段、地址、名稱、電話變更。地址、名稱以正規化比較（台／臺、全半形不算變更），電話只比號碼數字。給衛生局核對 |
| `holiday-hours.json` | 連假逐日看診時段（`sites[代碼] = [{ start, days: [{ date, hours }] }]`），供日後前端或新官網使用 |
| `gates.json` | 各來源狀態與每一項閘門的結果 |
| `geocode-pending.json` | 地址變更、需要重新定位的院所 |
| `rejected/` | 閘門未通過時被擋下的版本，供檢查；下次通過時清除 |
| `compare.md`、`compare.json` | 比對報告（步驟 5） |

### 狀態檔（`data/pipeline/state/`，要保存、不能每次重建）

- `ids.json`：代碼 → id 對照。遺失會讓新院所的 id 重編，已分享出去的深連結會指錯院所。
- `geocode-cache.json`：座標快取。遺失只是要重新定位（耗 TGOS 配額），不會錯。人工校正的座標標 `"via": "manual"`，定位程式不會覆蓋。

建議與 `hospitals.json` 一起推到 data 分支（或署內 GitLab 的資料 repo）保存。

## 排程建議

| 工作 | 頻率 | 說明 |
| --- | --- | --- |
| 下載健保署資料（步驟 1） | 每日 1 次，例如 05:00 | 健保署資料集每日更新；特定假期資料在連假前更新 |
| 過渡期爬取（步驟 2） | 維持現行每日 2 次 | 署內庫存匯出就緒後停用 |
| 合併＋閘門（步驟 3） | 每次任一來源更新後 | 署內庫存匯出就緒後，隨庫存匯出頻率執行（其他文件假設 15 分鐘，**未經確認**） |
| 補定位（步驟 4） | 每日 1 次，在步驟 3 之後 | 一般每天只有個位數地址變更 |
| 比對報告（步驟 5） | 切換來源前跑一次；之後每週 | |

## 環境變數與金鑰（只列名稱，值放排程主機的環境變數或 CI secret，不進 repo）

| 名稱 | 用途 | 必要 |
| --- | --- | --- |
| `NHI_DIR` | 健保署檔案目錄（預設 `data/pipeline/sources/nhi`） | 否 |
| `NHI_URL_<資料集 id>` | 指定某資料集的下載網址（自動找不到時） | 否 |
| `HARVEST_FILE` | 過渡期爬取結果（預設 `public/data/hospitals.json`） | 否 |
| `NIIS_CONTRACT_EXPORT` | 署內合約院所匯出檔路徑 | 否（沒有就用 harvest） |
| `STOCK_EXPORT` | 署內庫存匯出檔路徑 | 否（沒有就用 harvest） |
| `OVERRIDES_FILE` | 衛生局修正檔（預設 `data/pipeline/overrides.json`） | 否 |
| `GEOCODE_CACHE` | 座標快取（預設 `data/pipeline/state/geocode-cache.json`） | 否 |
| `TGOS_APPID`、`TGOS_KEY` | TGOS 門牌定位金鑰 | 否（沒有就不定位） |
| `TGOS_URL`、`GEOCODE_MAX` | TGOS 服務網址、單次最多定位筆數 | 否 |
| `PIPELINE_OUT_DIR`、`PIPELINE_OUT`、`PIPELINE_STATE_DIR` | 輸出目錄、`hospitals.json` 輸出路徑、狀態目錄 | 否 |
| `PREV_FILE` | 指定「上一版」（閘門與異動紀錄比較用；預設依序為上次輸出、`HARVEST_FILE`） | 否 |
| `GATE_*` | 閘門門檻（見下節） | 否 |
| `GCHAT_WEBHOOK_URL` | 失敗時送 Google Chat 通知（只接受 `https://chat.googleapis.com/…`） | 否 |

## 品質閘門

任何一項不過：**不寫入 `hospitals.json`（線上沿用上一版）**、被擋版本放 `out/rejected/`、結束碼 2、印出處理方式；
有設 `GCHAT_WEBHOOK_URL` 就送通知（通知失敗不影響結果）。

| 閘門 | 預設門檻 | 環境變數 |
| --- | --- | --- |
| 醫事機構代碼、id 不重複 | 0 筆 | — |
| 院所總數下限 | 4,000 家（與 `keep-live-data.mjs` 相同） | `GATE_MIN_COUNT` |
| 總院所數較上一版減少 | ≤ 5% | `GATE_MAX_TOTAL_DROP` |
| 單一品項院所數較上一版減少 | ≤ 20%（上一版少於 20 家的品項不檢查） | `GATE_MAX_PRODUCT_DROP`、`GATE_PRODUCT_MIN_BASE` |
| 座標在所屬縣市外框內 | 新出現的越界 0 筆 | `GATE_MAX_NEW_BBOX` |
| 電話格式（主號碼 0 開頭 9–10 碼） | 新出現的錯誤 0 筆 | `GATE_MAX_NEW_BAD_TEL` |
| 每家都有英文欄位 | 0 筆缺漏 | — |

**為什麼座標和電話只擋「新出現的」**：現有資料本來就有少數錯誤（2026-09-21 快照有 4 家院所的座標落在別的縣市，其中 3 家是同一個臺北的點）。
任何一筆錯誤就擋，每天都發布不了，最後閘門會被關掉。所以既有問題列在 `gates.json` 請衛生局修正，只有這一版新出現的才擋——那代表這次來源或合併出了錯。

**座標檢查的精度限制**：`scripts/sources/county-bbox.json` 是各縣市的矩形外框（概略範圍＋約 2 公里緩衝），相鄰縣市的外框互相重疊，
只抓得到「明顯放錯縣市」的座標（例如高雄的院所落在臺北），抓不到落在隔壁縣市但仍在本縣市外框內的錯誤。
要更精確須改用國土測繪中心的縣市界線圖資做「點是否在多邊形內」判斷（待辦）。

## 失敗處理

| 現象 | 結束碼 | 怎麼辦 |
| --- | --- | --- |
| `品質閘門未通過` | 2 | 看 `out/gates.json` 哪一項不過、`out/changes.md` 少了哪些院所。**來源出錯**（例如健保署檔只下載一半）→ 重跑步驟 1 再跑步驟 3。**確認是真實變動**（例如年度合約調整、大量院所解約）→ 以環境變數暫時放寬該項重跑一次：`GATE_MAX_TOTAL_DROP=0.15 npm run pipeline`。不要改預設值 |
| `來源 xxx 讀取失敗：…缺少必要欄位` | 1 | 來源檔案格式變了（例如健保署欄位改名）。訊息會列出實際欄名；對照官方欄位說明，更新該 adapter 開頭的欄位對照表（`COLUMNS`）。在修好前可暫時把該檔移出目錄，合併程式會退回下一個來源 |
| `沒有可用的合約院所名單來源` | 1 | `NIIS_CONTRACT_EXPORT` 與 `HARVEST_FILE` 都不可用；先確認過渡期爬取是否成功 |
| 下載失敗 | 1 | `manifest.json` 的 `failedAttempts` 記錄每種下載方式的錯誤；舊檔仍在目錄，合併會用舊檔（`fetchedAt` 以檔案時間記錄，`provenance.json` 看得出來） |
| 地址變更但座標未更新 | 0 | 正常；`changes.md` 會標示「尚未重新定位」。設好 TGOS 金鑰後跑步驟 4 再跑步驟 3 |

任何失敗都不會讓線上資料變成半套：`hospitals.json` 只有在閘門全部通過時才整檔寫入，部署流程（`deploy.yml`）還會再經 `keep-live-data.mjs` 清理與新舊比較。

## 健保署實檔驗證（`.github/workflows/nhi-check.yml`）

開發環境連不到 data.gov.tw／info.nhi.gov.tw，健保署 adapter 是依公開欄位說明、以手工小檔（`tests/fixtures/pipeline/`）寫成的。
實際檔案的欄名、編碼（UTF-8／Big5）、日期格式要用真實檔案確認：到 GitHub「Actions → 健保署資料實檔驗證 → Run workflow」手動執行。
它會下載健保署檔案、與 data 分支目前的 `hospitals.json` 比對、以 `--dry-run` 試跑合併與閘門（**不發布任何東西**），
報告（下載紀錄與表頭、每檔前 30 行、`compare.md`、合併報告）上傳為 artifact `nhi-report`（解開其中的 `artifact.tar`），摘要直接顯示在執行頁面。

### 已確認與待確認的健保署資料規格（2026-12）

| 資料集 | data.gov.tw id | 資源編號 | 已確認（公開頁面） | 待以實際檔驗證 |
| --- | --- | --- | --- | --- |
| 健保特約醫事機構-醫學中心 | 39280 | A21030000I-D21001-003 | 標題、資源編號、主要欄位說明 | 實際欄名、編碼 |
| 健保特約醫事機構-區域醫院 | 39281 | A21030000I-D21002-005 | 同上 | 同上 |
| 健保特約醫事機構-地區醫院 | 39282 | A21030000I-D21003-003 | 同上 | 同上 |
| 健保特約醫事機構-診所 | 39283 | A21030000I-D21004-009 | 同上；特約類別代碼 1 醫學中心…4 診所、5 藥局 | 同上 |
| 健保特約醫事機構-藥局 | 39284 | A21030000I-D21005-001 | 同上 | 同上 |
| 特約院所固定服務時段 | 39291 | A21030000I-D21006（尾碼未確認） | 「看診星期」21 碼：1–7 週一至週日上午、8–14 下午、15–21 晚上；**N＝開診、Y＝休診**；開業狀況 0＝開業、2＝歇業、3＝公告註銷 | 資源編號尾碼、實際欄名、「看診年度」的寫法 |
| 特約院所特定假期服務時段 | 39334 | A21030000I-D21007-003 | 「特定節日」為假期起日；三個時段欄逐日一碼、最多 15 天，N＝開診、Y＝休診；院所自行登錄、不具強制性 | 起日的格式（西元或民國）。欄名已確認（2026-12-24）：三個時段欄用全形「－」，比對時不分全形半形 |

名冊的主要欄位說明：醫事機構代碼、醫事機構名稱、醫事機構種類、電話、地址、分區業務組、特約類別、服務項目、診療科別、終止合約或歇業日期、
固定看診時段、備註、縣市別代碼、合約起日。固定服務時段：醫事機構代碼、醫事機構名稱、業務組別、特約類別、看診年度、看診星期、看診備註、
開業狀況、資料集更新時間。特定假期：醫事機構代號（注意是「代號」）、醫事機構名稱、業務組別、特約類別、特定節日、節日看診時段-上午／-下午／-晚上、機構開業狀況。
注意：開業狀況代碼 C 在兩個時段資料集的定義不同（固定時段＝醫院自行暫停；特定假期＝不續約），合併程式一律只把 0 當營業中。

下載網址：`nhi-download.mjs` 先問 data.gov.tw 資料集 API（`/api/v2/rest/dataset/<id>`）取當下的 CSV 下載網址，失敗才用 `NHI_URL_<id>`，
最後試健保署端點 `info.nhi.gov.tw/api/iode0000s01/Dataset?rId=<資源編號>`；三者的實際回應格式都待驗證，`manifest.json` 會記錄實際用了哪一個。
健保署 OAS 文件：`info.nhi.gov.tw/IODE0000/openapi.json`。資料授權為政府資料開放授權條款第 1 版。

## 待確認事項（不能從 repo 決定）

1. **合約院所與提供品項在哪個署內系統**（預防接種資訊系統或其他）、能否排程匯出、欄位、頻率。確認後依 `niis-contract.mjs` 的介面契約輸出即可。
2. **庫存在哪個署內系統**（現站庫存從哪裡來）、匯出頻率。其他文件假設每 15 分鐘，**未經確認**。確認後依 `stock.mjs` 的介面契約輸出即可。
3. **看診時段的語意**：健保署是「門診」時段，現站可能是「接種」時段。比對報告會列出兩者不同的比例；若差異大且業務單位認為應以接種時段為準，改 `priority.json`。
4. **TGOS 金鑰**：向 TGOS 申請門牌定位服務的 APPID／APIKey；服務網址與參數依申請後的文件確認（`geocode.mjs` 已標「待驗證」）。
5. **健保署實際欄名與格式**：跑一次 `nhi-check.yml` 確認（見上節）。
6. **健保署名冊與現站名單的差異比例**：同一次 `nhi-check.yml` 的 `compare.md` 會回答。
7. **品項目錄**（`vaccines`／`groups`）目前取自 harvest（`normalize.mjs` 的 `VACCINES`）。停用 harvest 前，要把目錄移到設定檔或由合約院所檔提供。
8. **發布接線**：國內機器的 `publish-data.sh` 已可用 `DATA_SOURCE=pipeline scripts/publish-data.sh` 改走本管線（下載健保署資料 → 合併 → 品質閘門 → `build-summary.mjs` → 推 data 分支）；不設變數則維持舊的擷取流程。建議先跑 `nhi-check.yml` 確認欄位與差異比例，再在國內機器加上這個變數。`data/pipeline/state/` 被 .gitignore 忽略，`--sync` 不會清掉。
9. **縣市外框**改為國土測繪中心縣市界線的多邊形判斷（見「品質閘門」）。
10. **民眾「資訊有誤？」回報**（issue #16 第 4 項）屬前端與新官網表單，不在這條管線；回報處理結果寫回 `overrides`。
