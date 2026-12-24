# 疫苗及流感藥劑地圖（vaxmap-next）

**語言／Language：** 繁體中文 ・ [English](README.en.md) ・ [日本語](README.ja.md) ・ [한국어](README.ko.md) ・ [Bahasa Indonesia](README.id.md) ・ [Tiếng Việt](README.vi.md) ・ [ไทย](README.th.md) ・ [Filipino](README.tl.md)

這是衛生福利部疾病管制署「疫苗及流感抗病毒藥劑地圖」（vaxmap.cdc.gov.tw）的**概念原型（Proof of Concept）**，
用來示範一套較現行網站更快、更好用的前端體驗。**這不是官方網站**，未部署在任何政府網域，資料
**不是即時資料**，而是每天兩次從現站擷取的快照（首次快照 2026-09-21；更新機制見「資料如何更新」與「部署到 GitHub Pages」）。若接手本專案，
建議先讀 `docs/DATA_SCHEMA.md`（前端資料契約）、`docs/HARVEST.md`（快照怎麼來的、有什麼限制）與 `docs/PIPELINE.md`（正式資料管線：健保署開放資料＋署內匯出，資訊室接手用）。
要把地圖嵌入其他網站（例如新官網的疫苗頁）請看 `docs/EMBEDDING.md`（嵌入模式 `embed=1`、iframe 寫法、postMessage 協定、正式網域的白名單與標頭）。

## 這是什麼、不是什麼

- 是：一個純靜態網站原型，讀取單一 JSON 檔即可運作，展示新的篩選、清單、地圖互動與可分享網址設計。
- 不是：正式上線系統、即時資料來源、或現站的替代品。距離、庫存、看診時段皆為快照當下資料，
  **實際接種前務必先電洽院所**。

## 資料夾結構

```
public/                 網站本體（唯一需要部署的目錄）
  index.html
  css/app.css
  js/
    app.js              主流程／狀態管理／畫面組裝
    ui.js               DOM 產生器（純函式，不含商業邏輯）
    map.js              Leaflet 地圖封裝
    logic.js            純函式（時間、篩選、排序、URL 狀態）— 無 DOM 相依，可單元測試
    i18n.js             多語系：語系偵測、字串查詢、切換語系（見 docs/I18N.md）
    data-source.js       資料來源 adapter（目前讀本地 JSON；換即時 API 只改這個檔）
    config.js           站外介接設定：嵌入白名單、新官網網址、錯誤回報表單路徑（正式上線只改這個檔，見 docs/EMBEDDING.md）
    embed.js            嵌入模式（embed=1）與 postMessage 協定的純函式；embed-boot.js 在 <head> 先標記版面避免跳動
    links.js            連回新官網的網址（疫苗專區、公費對象與接種時程、資訊有誤回報）
  info.html, js/info*.js, js/nav.js, css/info.css   接種資訊頁（見下方「接種資訊頁」）
  data/hospitals.json   正規化後的院所資料（地圖頁唯一讀取的資料檔）
  data/info/<lang>.json 接種資訊專區（8 種語言各一檔；格式見 docs/INFO_SCHEMA.md）
  i18n/<lang>.json      介面字串（zh-Hant 原文、en、ja、ko、id、vi、th、tl）
  vendor/leaflet, vendor/markercluster   第三方地圖函式庫（打包好的靜態檔，隨 public/ 一起部署）

data/raw/               原始擷取檔（.json.gz），僅用於產生 public/data/hospitals.json，不隨網站部署
data/districts-en.json  22 縣市與 369 個行政區的官方英文名稱（romanize.mjs 使用，不以拼音產生）
data/info/              接種資訊專區的繁中原文（source.json）與翻譯快取（translations.json）
scripts/
  dev-server.mjs        本地開發用零相依靜態伺服器
  harvest.mjs           從現站（名單、庫存）與健保署（時段）擷取 → data/raw/*.json.gz（過渡作法，見 docs/HARVEST.md）
  normalize.mjs         data/raw/*.json.gz → public/data/hospitals.json 的轉換腳本
  romanize.mjs          院所名稱／地址／行政區的英文（拉丁字母）轉寫，normalize.mjs 呼叫
  harvest-info.mjs      擷取疾管署「疫苗接種專區」頁面並結構化 → data/info/source.json（見 docs/INFO_PIPELINE.md）
  translate-info.mjs    以 Google Gemini API（可改 Anthropic）翻譯內容有變動的區塊 → public/data/info/<lang>.json
  sanitize-info.mjs     接種資訊檔的白名單清理與驗證（寫檔前、部署前都會執行）
  keep-live-data.mjs    部署時採用 data 分支（或線上）較新的資料，先清理再使用（供 GitHub Actions 使用）
  info-update.sh        接種資訊每日更新的各階段（取回上一版 → 擷取 → 翻譯 → 檢查 → 推到 data 分支），由 info-update.yml 呼叫
  push-data-branch.sh   更新 data 分支的共用程序：只覆蓋指定檔案、維持單一提交、以 --force-with-lease 防止兩個寫入者互相覆蓋
  publish-data.sh       在國內機器執行：擷取院所資料 → 檢查 → 推到 data 分支 → 觸發部署
  install-updater.sh    在國內的 Linux 機器安裝每日排程（systemd 使用者計時器）
  merge.mjs             資料管線：依醫事機構代碼合併各來源 → hospitals.json＋欄位來源＋異動紀錄＋品質閘門（見 docs/PIPELINE.md）
  compare-nhi.mjs       比對報告：健保署特約名冊 vs 目前擷取的 hospitals.json
  sources/              資料管線的來源 adapter（健保署名冊／時段／連假、harvest、署內匯出預留介面、TGOS 座標、衛生局修正）、
                        欄位優先順序 priority.json、品質閘門 gates.mjs
.github/workflows/
  deploy.yml            部署到 GitHub Pages（網站取自 main，資料取自 data 分支）
  info-update.yml       每天臺北時間 06:00 更新接種資訊專區（擷取 → Gemini 翻譯 → 檢查 → data 分支 → 觸發部署）
  freshness.yml         每天檢查資料是否超過 36 小時未更新，太舊就寄信通知（接種資訊太久未抓取只發警告）
  nhi-check.yml         手動執行：下載健保署開放資料實檔，跑比對報告與合併試跑（不發布），報告上傳為 artifact
docs/
  DATA_SCHEMA.md        public/data/hospitals.json 的格式契約
  INFO_SCHEMA.md        public/data/info/<lang>.json（接種資訊專區）的格式契約
  INFO_PIPELINE.md      接種資訊的擷取、翻譯、費用估算、失敗處理與強制重新翻譯
  HARVEST.md            2026-09-21 快照的擷取方式與已知限制
  PIPELINE.md           正式資料管線（來源、合併、品質閘門、每步重跑指令、排程、失敗處理、待確認事項），給資訊室接手
  I18N.md               多語系規則、醫療用語對照、完整 key 清單（給翻譯者）
  BASEMAP.md            底圖地名語言的評估、實測證據與決策
  EMBEDDING.md          嵌入模式與 iframe 寫法、postMessage 協定、frame-ancestors 標頭、正式網域變更程序
tests/
  logic.test.mjs        logic.js 單元測試（node:test）
  i18n.test.mjs         語系檔一致性（key、參數、佔位檔）
  data.test.mjs         hospitals.json 資料品質測試，並對照 data/raw 交叉驗證
  e2e.spec.mjs          Playwright 端對端煙霧測試（桌面＋手機）
  a11y.spec.mjs         無障礙檢查（僅回報，不修正）
  harvest.test.mjs      以模擬來源伺服器（mock-source.mjs）驗證 harvest.mjs
  romanize.test.mjs     英文轉寫的人工核對範例（名稱、地址、邊界情況）
  e2e-info.spec.mjs     接種資訊頁的 Playwright 測試（桌面＋手機、語言切換、深連結、惡意資料）
  info-ui.test.mjs      接種資訊頁純函式（連結白名單、健康幣解析、表格儲存格）單元測試
  info.test.mjs         接種資訊：解析範例頁（fixtures/info-mpage.html）、惡意頁面、以模擬 API（mock-translate.mjs，Gemini 與 Anthropic）測翻譯與快取
  embed.test.mjs        嵌入模式：embed 參數、origin 白名單、訊息驗證、新官網連結組裝
  e2e-embed.spec.mjs    嵌入模式的 Playwright 測試（版面、底部列、手勢、375px、白名單內外宿主的 postMessage）
  data-branch.test.mjs  data 分支共用推送程序（本機 bare repo，模擬另一個寫入者插隊）、info-update.sh 全流程、workflow 安全規則
```

## 本地執行

開發伺服器預設只綁定本機（127.0.0.1）；要讓同網路的手機連進來測試，請以 `HOST=0.0.0.0 npm run dev` 啟動。

需求：Node.js 18 以上（`"type": "module"`，使用 ES modules 與 `node:test`）。本專案**沒有建置流程**——
`public/` 底下就是可直接部署的成品，`leaflet`／`leaflet.markercluster` 僅列於 `devDependencies`，
是給日後要重新產生 `public/vendor/` 底下打包檔時用的，正式運行不需要 `npm install`。
唯一例外是**產生資料**：`scripts/normalize.mjs` 以 `pinyin-pro`（devDependency，本機字典、不連網）產生英文轉寫，
執行 `npm run normalize`／`update-data` 前需先 `npm install`（`publish-data.sh` 缺套件時會自動 `npm ci`）。

```bash
npm run dev        # 啟動 http://localhost:5173/（PORT 環境變數可覆寫）
```

## 執行測試

```bash
npm test           # 單元測試 + 資料品質測試（node --test）
npm run test:e2e   # Playwright 端對端煙霧測試（桌面 1440x900、手機 390x844）
npm run test:a11y  # 無障礙檢查（僅回報問題，不會修改任何檔案）
```

`test:e2e` 與 `test:a11y` 需要環境已全域安裝 `playwright`（本專案假設版本 1.56）且瀏覽器已預先安裝
（`PLAYWRIGHT_BROWSERS_PATH` 指向已安裝好 Chromium 的目錄）；這兩支腳本會自行啟動
`scripts/dev-server.mjs` 在一個隨機可用連接埠上，測試結束後自動關閉，**不需要另外手動啟動伺服器**。

## 部署

`public/` 是唯一需要上線的目錄，複製到任何靜態主機（Nginx、IIS、S3+CDN、GitHub Pages 等）即可，
不需要任何伺服器端程式或資料庫。

### IIS 部署注意事項

- **MIME 類型**：確認 `.json` 對應到 `application/json`（IIS 預設通常已內建；若無則於
  `web.config` 新增 `<staticContent><mimeMap fileExtension=".json" mimeType="application/json" /></staticContent>`）。
- **靜態壓縮**：啟用 IIS 的 Static Compression（`httpCompression`／`urlCompression`），
  `hospitals.json` 未壓縮約 1.9 MB，啟用 gzip 後可降至約 330 KB，對行動網路使用者體驗影響很大。
- **建議 HTTP 標頭**：
  | 標頭 | 建議值 | 原因 |
  |---|---|---|
  | `Content-Security-Policy` | `frame-ancestors 'self' <新官網正式網域>`（只列允許嵌入本站的網站，絕不可用 `*`；細節見 `docs/EMBEDDING.md`）。`<meta>` 標籤無法宣告 `frame-ancestors`，必須由伺服器送出 | 只讓新官網嵌入地圖、其他網站一律不能框住本站（clickjacking） |
  | `X-Content-Type-Options` | `nosniff` | 避免瀏覽器猜測 MIME 類型造成的風險 |
  | `Referrer-Policy` | `strict-origin-when-cross-origin` | 已於 `<meta name="referrer">` 設定，伺服器層可再加一道 |
  | `X-Frame-Options` | **不要設定**（`DENY` 會連新官網的嵌入一起擋掉；`ALLOW-FROM` 已被瀏覽器淘汰） | 以 CSP `frame-ancestors` 為準 |
- **快取策略**：
  | 路徑 | 建議快取 | 原因 |
  |---|---|---|
  | `data/hospitals.json` | 短快取（例如 `Cache-Control: no-cache` 或 `max-age=60~300`） | 資料會定期更新，太長的快取會讓使用者看到過期庫存 |
  | `vendor/**`、`css/**`、`js/**` | 長快取＋版本化（例如 `max-age=31536000, immutable`，搭配檔名或查詢字串加版本號） | 內容變動時才需要失效，可大幅減少重複下載 |
  | `index.html` | 短快取或不快取 | 確保使用者能拿到最新的資源參照 |

  目前 `scripts/dev-server.mjs`（僅供本地開發）對所有檔案都回傳 `Cache-Control: no-cache`；正式環境
  請依上表在 IIS／CDN 層另行設定，不需要修改 `public/` 內容本身。

## 資料如何更新（目前作法）

`npm run update-data` 會依序執行三件事：`scripts/harvest.mjs` 從現站擷取全國院所資料，存成
`data/raw/vaxmap_raw_YYYYMMDD-HHmm.json.gz`；`scripts/normalize.mjs` 把最新的原始檔轉成
`public/data/hospitals.json`（格式契約見 `docs/DATA_SCHEMA.md`）；最後跑資料檢查。任何一步失敗就會中止，
不會留下半套資料上線。擷取的細節與限制見 `docs/HARVEST.md`。

一次完整擷取約對現站發出 90 次請求（2026-12-24 現站改版前約 280 次、近 100 MB）；看診時段另從健保署開放資料下載。來源資料本身是院所每日回報，
**一天更新 1–2 次就足夠，請勿調高頻率或調低請求間隔**。現站不接受境外連線，擷取必須在國內的機器上執行；搭配 GitHub Pages 的自動更新作法見下一節。

這仍是**過渡作法**；正式作法是由伺服器端直接匯出資料（見「建議的正式資料串接方式」）。
正式資料管線已經有第一版：名稱、地址、電話、看診時段改取健保署開放資料，合約院所與庫存預留署內匯出的介面（過渡期仍取爬取結果），
依醫事機構代碼合併、過品質閘門才發布，並記錄每個欄位的來源（`npm run pipeline`；完整說明見 `docs/PIPELINE.md`）。

**接種資訊專區**（`public/data/info/<lang>.json`）另有一條管線：`npm run update-info` 依序執行
`scripts/harvest-info.mjs`（抓取疾管署「疫苗接種專區」頁面，把每張卡片解析成段落、清單、表格、連結與附件，
以白名單清理後寫入 `data/info/source.json`）、`scripts/translate-info.mjs`（只把內容有變動的區塊送 Google Gemini API
〔`gemini-3.5-flash-lite`〕翻成 7 種語言，結果快取在 `data/info/translations.json`，沒變的區塊不會重送；沒有設定 `GEMINI_API_KEY` 時不翻譯，
外語檔以繁中原文輸出並標示尚未翻譯），最後驗證 8 個輸出檔。頁面連不上或改版時不會寫入任何檔案，網站沿用上一版。
疾管署官網（`www.cdc.gov.tw`）境外連得到，所以這條管線每天在 GitHub Actions 上自動執行（`.github/workflows/info-update.yml`，
臺北時間 06:00），不需要國內機器。一次只抓一頁，典型的單一區塊變動翻譯費用約 US$0.01；細節、費用估算、手動觸發與強制重新翻譯的方法見
`docs/INFO_PIPELINE.md`。

## 接種資訊頁（info.html）

除了地圖，網站另有「接種資訊」頁（`public/info.html`，頁首導覽可切換），內容同步自疾管署官網
「115年度左流右新護肺顧心 疫苗接種專區」，重新排版成易讀的卡片：健康幣（三種疫苗各多少幣）、公費接種對象
（第一／第二階段表格，手機改為卡片）、哪裡可以接種（含「開啟地圖」按鈕與各縣市衛生局連結）、注意事項與衛教資料
（PDF／影片）、疫苗廠牌、常見問答與新聞稿連結。每個區塊都顯示來源的最後更新日期與回到官網該段落的連結。
八種語言都有：繁中為原文，其餘為機器翻譯（首批由人工校過的初稿匯入，之後每天自動只翻譯有變動的區塊）；
尚未翻譯的區塊會標示並顯示原文。前端只讀 `public/data/info/<lang>.json`，所有文字以純文字寫入、連結限於
`*.gov.tw`／`*.gov.taipei`／YouTube（見 `docs/INFO_SCHEMA.md`）。更新機制見「資料如何更新」，程式在
`public/js/info*.js`，測試為 `tests/e2e-info.spec.mjs` 與 `tests/info-ui.test.mjs`。

## 多語系

介面支援繁體中文（預設）、English、日本語、한국어、Bahasa Indonesia、Tiếng Việt、ไทย、Filipino，
由頁首的地球圖示選單切換（不重新載入頁面）。語系依序取自網址 `#lang=en`、上次的選擇（localStorage）、
瀏覽器語言，否則為繁中；非預設語系會寫進可分享的網址。縣市名稱會翻譯，且可用外文縣市名搜尋（例如 “Taipei”）。

**院所名稱與地址的英文轉寫**：`hospitals.json` 每筆院所另有 `nameEn`、`addrEn`、`cityEn`、`distEn`
（`scripts/romanize.mjs` 以規則產生：醫療用語查詞彙表翻成英文、專有名詞用漢語拼音、縣市與行政區用官方英文、
地址依郵局英文順序，例如「林文正耳鼻喉科診所」→ “Linwenzheng ENT Clinic”、「臺北市北投區明德路92號1樓」→
“1F, No. 92, Mingde Rd., Beitou District, Taipei City”）。語系檔的 `meta.script` 決定顯示方式：`latin`（en、ko、id、vi、th、tl）
以英文為主、中文原文放第二行（方便出示給計程車司機或櫃檯）；`han`（繁中、日文）以中文為主，日文另附英文名稱。
搜尋在任何語系都同時比對中文與英文欄位（“Beitou”、“Mingde”、“ENT”、“Lin Wen Zheng” 都找得到）。轉寫為機器規則產生，
不是官方譯名，少數名稱或地址可能不完全正確。

- **字串位置**：`public/i18n/<lang>.json`，扁平的 key → 字串，`zh-Hant.json` 為原文。
- **key 規則**：以功能分命名空間（`filters.today`、`detail.call`、`status.ok.text`）；`{n}` 等參數必須保留；
  數量剛好為 1 時使用 `<key>.one`；不可含 HTML。每個語系檔必須與繁中有完全相同的 key（`npm test` 會檢查）。
- **新增語系**：`logic.js` 的 `SUPPORTED_LANGS` 加代碼 → 複製 `en.json`、改 `meta.*`、設 `"_status": "placeholder"`
  → `index.html` 的 `#lang-select` 加選項 → `npm test`。詳細步驟與醫療用語對照見 `docs/I18N.md`。
- **審閱狀態**（檔案內 `_status`）：`zh-Hant` 原文、`en` 已完成；`ja`、`ko`、`id`、`vi`、`th`、`tl` 為
  `placeholder`（暫以英文顯示，待翻譯）。

## 部署到 GitHub Pages（含每日自動更新資料）

**重要前提：疾管署現站（地圖）不接受境外連線。** 2026-09-21 實測，GitHub Actions 的執行機器（位於國外）連到
`vaxmap.cdc.gov.tw` 時連線逾時（`UND_ERR_CONNECT_TIMEOUT`）。因此院所資料的擷取無法在 GitHub 上執行，
改成「國內機器擷取院所資料」；接種資訊專區的來源是疾管署官網 `www.cdc.gov.tw`，境外連得到（2026-09-29 實測 HTTP 200），
所以整條接種資訊管線在 GitHub Actions 上執行，翻譯金鑰也只放在 GitHub：

```
國內的 Linux 機器（每天 05:30、12:30）            GitHub
  scripts/publish-data.sh
    ├─ harvest.mjs 擷取 → normalize.mjs → 資料檢查
    ├─ push-data-branch.sh：hospitals.json ────────►  data 分支（永遠只有一個提交，repo 不會變大）
    └─ gh workflow run deploy.yml ─────────────────►  deploy.yml：取 main 的網站＋data 分支較新的資料
                                                       → 再過一次清理與檢查 → 部署到 Pages
                                                    info-update.yml（每天 06:00，GitHub 上執行）
                                                      ├─ 取回 data 分支上一版（翻譯快取）
                                                      ├─ harvest-info → translate-info（Gemini）→ 檢查
                                                      ├─ push-data-branch.sh：info/*.json ──► data 分支
                                                      └─ 畫面有變動才觸發 deploy.yml
```

`.github/workflows/deploy.yml` 在推送到 `main`、或被手動／被 `publish-data.sh`／`info-update.yml` 觸發時執行：取出 `data` 分支的
`hospitals.json`，經 `scripts/keep-live-data.mjs --file` 清理並確認比 `main` 裡的快照新，才採用；沒有 `data`
分支時沿用 `main` 裡的快照。`.github/workflows/freshness.yml` 每天臺北時間 09:00 檢查 `data` 分支的資料，
超過 36 小時沒更新就讓該次執行失敗，GitHub 會寄信通知 repo 擁有者（代表擷取機器沒在跑或一直失敗）；
網站畫面上的「資料快照」也會顯示「已 N 天未更新」。

接種資訊專區由 `.github/workflows/info-update.yml` 更新：每天臺北時間 06:00 執行 `harvest-info.mjs`、`translate-info.mjs`，把
`info/<lang>.json` 連同原文 `info/source.json` 與翻譯快取 `info/translations.json` 一起寫入 `data` 分支（快取因此能跨次保留，
沒變的區塊不會重複付費翻譯；來源沒變且各語言都已翻譯時完全不呼叫翻譯 API）；網站畫面沒有變動時不觸發部署。
`data` 分支因此有兩個寫入者，兩者都只經由 `scripts/push-data-branch.sh` 寫入：只覆蓋自己負責的檔案（國內機器只動 `hospitals.json`，
workflow 只動 `info/*`），並以 `--force-with-lease` 推送，另一方剛好同時推送時會重新取回再試，不會互相覆蓋（見 `docs/INFO_PIPELINE.md`）。
任一方失敗時，另一方的資料照常更新，失敗的那項沿用上一版。`deploy.yml` 會取出 `data` 分支的 `info/<lang>.json`，逐檔以
`scripts/keep-live-data.mjs --info-dir` 驗證（`sanitize-info.mjs` 嚴格檢查）並確認比 `main` 裡的新才採用；`data` 分支沒有這些檔案時
沿用 `main` 裡的版本。`freshness.yml` 另外檢查 `info/source.json` 的上次抓取時間，超過 36 小時只發出警告（不寄信）；
它看的是抓取時間而不是來源內容，所以疾管署頁面幾天沒改不會誤報。

**翻譯金鑰**：Google Gemini API 金鑰存放在 repo 的 Actions secret `GEMINI_API_KEY`（設定方式見下方第 5 步），只在 `info-update.yml`
的「翻譯」這一步提供給程式，不進 git、不在國內機器上。未設定時一切照常，只是外語頁面顯示繁中原文；設定後下一次執行（或手動 Run workflow）
就會補翻。手動觸發與強制重翻：Actions →「接種資訊更新」→ Run workflow，`force` 留白＝一般執行、`deploy`＝來源沒變也部署、
`all`／`title`／區塊 id＝重翻該部分，`langs` 可限定語言（例如 `en,ja`）；詳見 `docs/INFO_PIPELINE.md`「手動觸發／強制重翻」。
（舊版在國內機器上的 `~/.config/vaxmap-updater/env` 已不再使用，裡面若有 `ANTHROPIC_API_KEY` 請刪除該檔。）

第一次設定：

1. 在 GitHub 建立公開的 repo，把本專案推上去（預設分支需為 `main`）。
2. 到 repo 的 Settings → Pages，把 Source 設為 **GitHub Actions**，然後重新執行一次「部署」流程。
3. 在一台**位於國內、連得到現站**的 Linux 機器上（需要 git、Node.js 20 以上、已執行 `gh auth login` 的 GitHub CLI），
   進到專案資料夾先手動試一次：`npm run publish-data`。成功的話 10–15 分鐘後網站上的快照時間會更新。
4. 執行 `scripts/install-updater.sh` 安裝每日排程。它會另外建立一個專用資料夾
   （`~/.local/share/vaxmap-updater`，與您修改程式的資料夾分開，每次執行前自動同步 `main`），
   並設定 systemd 使用者計時器；關機錯過的排程會在開機後補跑。移除用 `scripts/install-updater.sh --uninstall`。
5. 要翻譯接種資訊專區：在 Google AI Studio（https://aistudio.google.com/apikey）建立 Gemini API 金鑰，然後
   在 repo Settings → Secrets and variables → Actions → New repository secret，名稱 `GEMINI_API_KEY`，值貼上金鑰。
   接著到 Actions →「接種資訊更新」→ Run workflow 先手動跑一次（約 2–5 分鐘），之後每天臺北時間 06:00 自動執行。
   免費層級不收費，但 Google 會將送出的內容用於改進產品（本站送出的只有官網公開文字）；若機關規定不允許，請為該專案啟用帳單。

不建議改用 GitHub 的自架執行機器（self-hosted runner）：在**公開** repo 上，任何人送出的 pull request
都可能讓程式碼在那台機器上執行，GitHub 官方也不建議這樣用。上面的作法只需要那台機器「往外推送」，不接受任何外來指令。

使用 GitHub Pages 需注意：免費方案的 Pages 需要公開的 repo；Pages 無法自訂 HTTP 標頭，
因此上方 IIS 一節建議的標頭中，只有 `index.html` 內 `<meta>` 能表達的部分會生效（`frame-ancestors` 不會）；
Pages 對所有檔案固定快取約 10 分鐘，資料更新後最多 10 分鐘才會被使用者看到。

## 建議的正式資料串接方式

現站的 `POST /Home/GetHospitalData` API 有以下限制，使其不適合前端直接呼叫：

- 屬於未公開文件化的內部介面，**隨時會改版**：2026-12-24 起單頁由 20 筆改為 500 筆，回應不再包含看診時段與庫存，
  `ids` 參數格式也變了（見 `docs/HARVEST.md`）；
- 取得全部約 5,100 家需要多次分頁，有無庫存還要逐品項再查一輪；
- 需要帶 `X-Requested-With: XMLHttpRequest` 標頭才會被接受；
- **沒有開放 CORS**，瀏覽器端無法跨網域直接呼叫。

**建議做法**：在後端（現站所在的伺服器或有權限存取來源資料庫的環境）建立一個**排程工作**，
每隔 N 分鐘（例如 5–15 分鐘，依資料更新頻率決定）直接從資料庫匯出並輸出符合
`docs/DATA_SCHEMA.md` 格式的 `hospitals.json`（正規化後約 1.9 MB，gzip 壓縮後約 330 KB；英文轉寫可沿用 `scripts/romanize.mjs`），
發布到靜態檔案主機或 CDN。

另一個可行方案是由現站團隊新增一支**回傳全量資料的 JSON 端點**（分頁或不分頁皆可，但需開放
CORS 或部署在同網域），效果等同於上述排程匯出。

無論採用哪一種，前端只需要更換 `public/js/data-source.js` 這一個檔案（把 `fetch('./data/hospitals.json')`
換成呼叫新端點，並確保回傳的物件仍符合 `{ meta, vaccines, groups, hospitals }` 結構），
其餘程式碼完全不需異動。

## 資安

**第三方函式庫**（2026-12-06 檢查）：Leaflet 1.9.4 與 leaflet.markercluster 2.0.0 都是 npm 上最新的穩定版
（markercluster 2.0 同時支援 Leaflet 1.9 與 2.0；Leaflet 2.0 仍在 beta，改為 ES module 並移除工廠函式，待正式版再升級）。
`public/vendor/` 內的檔案與 npm 套件逐位元組相同，`npm run verify-vendor` 會以 sha256 驗證，`npm test` 也包含這項檢查。
`npm audit` 為 0 項。Leaflet 有一則尚無修補版本的通報 CVE-2025-69993（`bindPopup()` 會把傳入字串當 HTML 渲染，
維護者認定為文件記載的既有行為）；本站**沒有使用** popup／tooltip，所有資料字串都以 `textContent` 或屬性寫入，不受影響。

**前端防護**：`index.html` 的 CSP 不允許行內指令碼與樣式，只開放兩個底圖網域的圖片；另外啟用 Trusted Types
（`public/js/trusted-types.js`），只放行 Leaflet 與 `map.js` 的固定 HTML 字串——日後若修改圖釘的 HTML 或底圖的
版權字串，必須同步更新該檔的允許清單，否則 e2e 測試會因主控台錯誤而失敗。外部連結一律 `rel="noopener noreferrer"`，
預約網址只接受 https。使用者的定位只存在記憶體，不會寫入網址、儲存空間或任何請求（但放大地圖時，底圖伺服器可由圖磚請求推知大略區域）。

**資料管線**：來源網站的回應一律視為不可信。`scripts/sanitize.mjs` 以白名單重建每個要發布的欄位
（去除控制字元與雙向文字控制字元、限制長度、數值範圍與座標範圍檢查、電話與網址格式檢查），
`normalize.mjs` 與 `keep-live-data.mjs` 都以它作為最後一關；`harvest.mjs` 對單次回應、總傳輸量、單頁筆數與總筆數都設有上限。
相關測試在 `tests/security.test.mjs`。
接種資訊專區同樣處理：`harvest-info.mjs` 以不引入套件的白名單解析器只取段落、清單、表格與連結（script、事件屬性、iframe 等整段丟棄），
連結只保留 https 且主機在允許清單（`*.gov.tw`、`*.gov.taipei`、YouTube；見 `docs/INFO_SCHEMA.md`）；機器翻譯的輸出必須與原文結構完全相同才採用，網址一律取自原文，
所有檔案寫入前、部署前都經 `scripts/sanitize-info.mjs` 驗證（相關測試在 `tests/info.test.mjs`）。

**GitHub Actions**：各工作採最小權限（預設 `permissions: {}`；只有 deploy 有 `pages: write`；只有 `info-update.yml` 能寫入 repo——
`contents: write` 推送 data 分支、`actions: write` 觸發部署），所有 action 釘選到完整 commit SHA，`${{ }}` 一律經由 `env:` 傳入而不直接寫進指令，
checkout 不保留憑證。升級 action 版本時請重新查證並更新 SHA（`tests/data-branch.test.mjs` 會檢查這些規則）。
建議到 repo 的 Settings → Environments → github-pages，確認只允許 `main` 分支部署。

**翻譯金鑰與寫入權限**：`GEMINI_API_KEY` 只存在 GitHub 的加密 secret，不離開 GitHub、不在國內機器上；`info-update.yml` 只在「翻譯」這一步
以環境變數提供給 `translate-info.mjs`（擷取、驗證、推送等步驟都拿不到），程式只把它放在 `x-goog-api-key` 標頭、絕不放進網址，
記錄中的錯誤訊息也會先遮蔽金鑰。來源沒變且各語言都已翻譯時，連這一步也不把金鑰交給翻譯程式。推送用的 `GITHUB_TOKEN` 同樣只給「寫入 data 分支」這一步，
並以 http 標頭交給 git，不寫進網址或設定檔。請注意：**`contents: write` 無法被 GitHub 限定在單一分支**（分支保護規則也無法把這個權杖限制成
「只能推 data」），「只寫 data 分支」是由程序（`scripts/push-data-branch.sh`）保證的；建議為 `main` 設定分支保護（要求 pull request），
讓這個權杖至少不能直接改 `main`。外部 pull request 觸發不了這個 workflow（只有排程與手動觸發），也就拿不到金鑰。

**GitHub Pages 的限制**：無法設定 HTTP 標頭，因此沒有 `frame-ancestors`（限制誰能嵌入本站）。
本站沒有登入狀態或可被誘導點擊的敏感操作，風險低；嵌入時的訊息交換另有 origin 白名單（`public/js/config.js`），
不明網站框住本站也拿不到狀態、指揮不了本站。改部署到可設定標頭的主機時，請依 `docs/EMBEDDING.md` 補上 `frame-ancestors`。

## 底圖

底圖依介面語系選擇，地名才看得懂（評估過程與實測證據見 `docs/BASEMAP.md`）：

- **繁體中文**：國土測繪中心（NLSC）「通用版電子地圖」`EMAP`（中文地名，臺灣使用者載入較快），失敗時改用 OpenStreetMap 官方圖磚。
- **日文**：與繁中相同（日文使用者看得懂漢字路名，且與路牌一致）。
- **其他語系**（en、ko、id、vi、th、tl）：NLSC「臺灣通用電子地圖EN」`EMAP8`（全臺英文地名），失敗時改用 OpenStreetMap，並提示「地名可能以中文顯示」。目前沒有免金鑰的來源提供韓文街道名稱，因此 ko 也用英文。

**使用者可自行切換**：圖例（桌面左下、預設展開；手機右上、預設收合）內有「底圖」單選按鈕——中文／日文介面可選
「通用版電子地圖」「OpenStreetMap」，外文介面可選 “NLSC (English)”、NLSC 中文版（地名與路牌一致）與 “OpenStreetMap”。
選了立即換圖、版權列跟著換；選擇記在瀏覽器的 localStorage `vaxmap.basemap`，**中文地名與外文地名兩類分開記**，
切換語系時各自套用。選的底圖載入失敗時仍會自動改用下一個並顯示提示，單選按鈕也會改勾實際顯示的底圖。

切換語系時底圖立即換掉，不重新載入頁面。順序由 `public/js/map.js` 的 `BASEMAP_CHAINS` 決定（每條鏈第一個是預設，
其後依序備援；同一主機的圖層視為一起失效）；`index.html` 的 CSP `img-src` 只開放這兩個網域（EMAP8 與 EMAP 同主機）。測試時可在網址加
`?tiles=nlsc`／`?tiles=osm`／`?tiles=nlscEn` 指定起始底圖（須在目前語系的鏈中），加 `?tiles=fail` 模擬預設底圖失效，
或加 `?tiles=fail:osm` 這類寫法只讓指定底圖失效。
**正式上線前**請務必：

- 確認 [OSM 圖磚使用政策](https://operations.osmfoundation.org/policies/tiles/)。OSM 官方圖磚伺服器
  由捐款維運、不保證可用性，政策明訂大流量用途不得依賴它，違反時可能被無預警封鎖。
  原型與低流量展示沒有問題；若要作為正式對外服務的預設底圖，建議改用自建圖磚或商業圖磚供應商
  （MapTiler、Stadia、Mapbox 等，多數仍以 OSM 資料製圖）。目前各語系預設都是 NLSC，OSM 只在備援或使用者自選時使用；
- NLSC 的 WMTS 官方說明為「使用者無需申請」即可介接，但沒有公開的流量上限或服務水準；各語系的預設底圖都在 NLSC（EMAP／EMAP8），
  正式上線、流量變大前建議以疾管署名義向國土測繪中心確認（見 `docs/BASEMAP.md`）。

## 瀏覽器支援

採用現代瀏覽器 API（`fetch`、ES modules、CSS Grid、`<details>`、`prefers-color-scheme`），
目標為近兩年內的 Chrome、Edge、Firefox、Safari（含 iOS Safari）。不支援 IE11，也未做相關 polyfill。

## 已知限制

- 資料為快照（每天更新兩次），非即時；接種前請務必先電洽院所確認。
- 看診時段以中央健保署資料換算的位元遮罩表示上午／下午／晚上，僅為近似時段，非精確門診表。
- 院所名稱與地址保留來源原文（例如「台北長庚紀念醫院」是正式名稱），只有縣市與行政區欄位統一為「臺」。
- 英文院所名稱為機器轉寫（人名以拼音連寫、僅約 25 家知名醫院使用官方英文名），非官方譯名；
  英文地址依郵局格式產生，只保留第一個門牌。
- 六種外語（ja、ko、id、vi、th、tl）介面文字為 AI 初稿，正式對外前應請母語者校閱。
- 定位、地圖範圍等狀態不會寫入可分享的網址（URL hash）中，僅篩選條件與所選院所會分享。
- 尚未實測 IE／舊版 Android WebView；地圖圖磚在網路不穩定環境下可能載入失敗（有自動備援與手動切換底圖）。

## 與現站的差異

| 現站問題 | 本原型的作法 |
|---|---|
| 進站需先關閉阻擋式公告視窗 | 公告改為可關閉的頁首橫幅（banner），不阻擋操作 |
| 資料以「每 20 筆」同步 XHR 分批索取 | 一次載入單一 JSON（約 330 KB gzip，含英文轉寫），前端在本地端篩選／排序 |
| 地圖圖釘只顯示「有看診／休診」 | 圖釘以形狀＋顏色同時表達「今日有看診」與「所選品項是否有庫存」三種狀態 |
| 沒有清單，只能點地圖上的圖釘 | 提供依距離排序的院所清單，與地圖同步互動 |
| 篩選為單選式彈出視窗 | 篩選改為可複選的 chips（品項、群組、地區、只看有庫存、今日有看診等） |
| 庫存僅顯示「有／無」 | 同樣只顯示「有／無庫存」（原始數量不發布，避免民眾誤解數字的意義） |
| 沒有導航功能 | 詳細頁提供撥打電話（`tel:`）與 Google 地圖路線連結 |
| 篩選狀態無法分享 | 篩選條件與選取院所會編碼進網址（URL hash），可直接分享、書籤、上一頁/下一頁還原 |
