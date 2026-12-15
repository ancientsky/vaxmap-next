# 嵌入疫苗地圖（iframe）與宿主訊息協定

本文件寫給要把「疫苗及流感藥劑地圖」嵌入其他網站（目前是新官網的疫苗頁）的資訊人員。
每個設定都附上「為什麼」，方便日後評估要不要改。程式在 `public/js/embed.js`、`public/js/config.js`、
`public/js/embed-boot.js`，測試在 `tests/embed.test.mjs`（單元）與 `tests/e2e-embed.spec.mjs`（瀏覽器）。

## 1. 用途

新官網（`ancientsky/new_cdc_prototype`，`src/client/map-sheet.js`）在疫苗頁點「查附近接種點」時，
不換頁，而是在站內滑出全螢幕面板、以 iframe 載入本站。若載入的是一般版，本站的標題列、導覽、公告橫幅會與新官網的標題重複，
手機上地圖只剩一半高度。網址加上 `embed=1` 就切換成**嵌入模式**：只留搜尋、篩選、地圖、清單，底部固定一列「開完整版」。

## 2. 建議的 iframe 寫法

```html
<iframe
  src="https://ancientsky.github.io/vaxmap-next/#g=flu&city=%E8%87%BA%E5%8C%97%E5%B8%82&lang=en&embed=1"
  title="疫苗及流感藥劑地圖"
  sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
  allow="geolocation"
  referrerpolicy="strict-origin-when-cross-origin"
  loading="lazy"
  style="display:block;width:100%;height:100%;border:0"></iframe>
```

| 屬性 | 值 | 為什麼 |
|---|---|---|
| `src` | 本站網址＋ hash 參數（見第 3 節）＋ `embed=1` | 與分享連結同一套參數，宿主不必另學一種格式 |
| `title` | 「疫苗及流感藥劑地圖」（或對應語言） | 螢幕閱讀器用它說明這個框架是什麼（WCAG 4.1.2） |
| `sandbox` 的 `allow-scripts` | 必要 | 地圖、篩選、清單全靠 JavaScript |
| `sandbox` 的 `allow-same-origin` | 必要 | 沒有它，iframe 會變成「不明來源」：讀不到本站的 `data/hospitals.json`（CSP `connect-src 'self'`）、postMessage 的來源變成 `null` 而無法驗證 |
| `sandbox` 的 `allow-popups` | 必要 | 「開完整版 ↗」、導航（Google 地圖）、預約網址、新官網連結都以新分頁開啟 |
| `sandbox` 的 `allow-popups-to-escape-sandbox` | 必要 | 新分頁要是正常的網頁；否則開出去的完整版或預約網站也會被套上 sandbox 而無法正常運作 |
| `sandbox` 的 `allow-downloads` | 建議 | 與新官網對登革熱地圖的設定一致；日後若提供下載（例如院所清單）不必再改宿主 |
| `sandbox` **不給** `allow-top-navigation` | — | 本站不需要、也不應該把宿主整頁導走；所有站外連結都開新分頁 |
| `allow="geolocation"` | 必要（要用「定位我的位置」時） | 跨來源 iframe 預設不能取得定位；沒給時按鈕會顯示「無法取得位置」，其他功能不受影響 |
| `referrerpolicy` | `strict-origin-when-cross-origin`（瀏覽器預設值） | 本站以 `document.referrer` 的 origin 判斷要不要回報狀態（第 6 節）；設成 `no-referrer` 會讓回報停止 |
| `loading="lazy"` | 選用 | 面板打開才載入時不需要；若直接放在頁面中段可減少首屏負擔 |

新官網目前的做法（面板開啟才建立 iframe、關閉就移除）已符合上表；sandbox 五項與 `allow="geolocation"` 已由
`map-sheet.js` 設定。

## 3. 參數

參數放在 **hash**（`#` 之後，`&` 分隔），與一般分享連結相同。hash 不會送到伺服器，也就不會出現在伺服器或 CDN 的存取紀錄裡。

| 參數 | 例 | 說明 |
|---|---|---|
| `embed` | `embed=1` | 嵌入模式。**只認 `1`**（`true`、`yes`、空值都不算），只在載入時判斷一次。也接受 query 形式 `?embed=1`（與 denguemap、issue #14 的寫法相同），兩者擇一即可 |
| `lang` | `lang=en` | 介面語言：`zh-Hant`（預設）、`en`、`ja`、`ko`、`id`、`vi`、`th`、`tl`。嵌入模式**只看這個參數**，沒帶就是繁體中文 |
| `g` | `g=flu,covid` | 品項群組（`flu` 流感疫苗、`covid` COVID-19 疫苗、`pcv` 肺炎鏈球菌疫苗、`antiviral` 流感抗病毒藥劑），可複選 |
| `p` | `p=mod_adult` | 細項（品項 id，見 `public/data/hospitals.json` 的 `vaccines`），必須屬於已選的群組 |
| `today` | `today=1` | 只看今日有看診 |
| `stock` | `stock=1` | 只看有庫存 |
| `city` | `city=臺北市` | 縣市（正式名稱，「臺」不是「台」；網址中請 URL 編碼） |
| `dist` | `dist=中山區` | 行政區（需同時有 `city`） |
| `q` | `q=仁愛` | 搜尋字串（最多 60 字） |
| `id` | `id=1234` | 直接開啟某院所的詳細資料（本站內部 id，非醫事機構代碼） |
| `map` | `map=25.04,121.53,14` | 地圖中心與縮放（緯度,經度,縮放） |

不認得或不合格的值一律忽略（不會出錯，只是沒有作用）。

## 4. 嵌入模式做了什麼

| 行為 | 為什麼 |
|---|---|
| 隱藏網站標題列、頁首導覽（地圖／接種資訊、語言選單）、公告橫幅 | 宿主已有標題與導覽；手機上把高度留給地圖與清單 |
| 保留搜尋、篩選、地圖、清單、院所詳細資料 | 這些是民眾來找的東西 |
| 底部固定一列「疫苗及流感藥劑地圖 ↗」＋資料時間 | 想要更大畫面或要分享時，一鍵在新分頁開完整版；**同樣的篩選與視野、不含 `embed`**。資料時間讓人知道庫存是幾點的快照 |
| 清單最後保留免責說明與「1922 防疫專線」，不顯示「疫苗與預防接種（新官網）」 | 公告列被隱藏，免責說明必須留在畫面上；宿主本身就是新官網，不再連回去 |
| 不讀也不寫 localStorage 的語言偏好與底圖偏好；語言只看網址 `lang` | 宿主決定的語言不該變成民眾的個人偏好，民眾過去的偏好也不該蓋過宿主指定的語言（英文頁裡跳出日文地圖）。公告的「已關閉」記錄也不讀 |
| 電腦：要按住 Ctrl（Mac 為 ⌘）＋滾輪才縮放地圖；沒按時顯示提示，滾輪照常捲動頁面 | 避免游標經過地圖時「卡住」宿主頁面的捲動。觸控板的雙指縮放（瀏覽器會帶 Ctrl）照常可用 |
| 觸控裝置：單指交給頁面捲動，兩指才移動、縮放地圖；單指拖曳時顯示「請用兩指移動地圖」 | 同上；這是 Google 地圖嵌入版的慣例，使用者較熟悉 |
| 所有站外連結 `target="_blank" rel="noopener noreferrer"`，另有一道全頁防線補上漏設的連結 | iframe 內換頁會讓宿主面板變成別的網站；`noopener` 防止新分頁回頭操作本頁，`noreferrer` 不把本站網址（含篩選）帶給第三方 |
| 不讀寫 `window.top`／`window.parent` 的任何屬性，只用 `postMessage` | 跨來源本來就不允許；即使同來源也不依賴宿主的內部結構，雙方只靠第 6 節的協定溝通 |
| 寫回網址時保留 `embed=1` | 使用者在 iframe 內重新整理時仍是嵌入版面 |

手勢限制是自己實作（`public/js/map.js` 的 `bindEmbedGestures`，約 60 行），沒有引入 Leaflet.GestureHandling：
少一個要釘雜湊、追安全更新的相依套件，提示文字也能直接用本站的 8 種語言。

為了避免版面跳動（CLS），`index.html` 的 `<head>` 先同步載入 `js/embed-boot.js`（不到 1 KB），
在第一次繪製前就替 `<html>` 加上 `is-embed`，CSS 據此隱藏頁首、顯示底部列；它的判斷規則與 `embed.js` 的
`parseEmbed()` 完全相同（`tests/embed.test.mjs` 會比對）。

## 5. 高度與版面

- **建議給 iframe 一個明確的高度**，本站內部是「固定高度的應用程式」版面（地圖＋清單），不會隨內容長高。
  新官網的全螢幕面板直接 `height: 100%` 即可。若放在頁面中段，建議 `height: min(80vh, 720px)`，最少 480px。
- iframe **寬度 ≥ 900px** 時是電腦版（左側清單、右側地圖）；**小於 900px** 是手機版（地圖在上、清單是可拖曳的底部面板）。
  判斷依據是 iframe 自己的寬度，不是整個螢幕。
- 375px 寬（iPhone SE／mini）已測試沒有橫向捲動（`tests/e2e-embed.spec.mjs`）。
- 不需要、也不建議設定 `scrolling="no"` 或讓宿主替 iframe 加捲軸：本站內部的清單自己捲動。

## 6. 訊息協定（postMessage，宿主可選擇使用）

只有在**被框住**（`window.parent !== window`）時才會交換訊息；不使用的宿主不必做任何事。

### 6.1 本站 → 宿主：`vaxmap:state`

載入完成後送一次，之後每當篩選或選取的院所改變就再送（內容相同不重送）。

```js
{ type: 'vaxmap:state', city: '臺北市', dist: '', groups: ['flu'], products: [], today: false, stock: true, id: null }
```

| 欄位 | 型別 | 說明 |
|---|---|---|
| `city`、`dist` | 字串 | 目前的縣市、行政區；空字串＝未限定 |
| `groups`、`products` | 字串陣列 | 已選群組、細項（同第 3 節 `g`、`p`） |
| `today`、`stock` | 布林 | 今日有看診、只看有庫存 |
| `id` | 整數或 `null` | 正在看的院所（本站 id） |

**刻意不含**：使用者座標、地圖視野、搜尋字串。定位後的地圖中心近似住處，搜尋字串可能含個人輸入，宿主不需要這些。

**送給誰**：只送給 `document.referrer` 的 origin，而且該 origin 必須在白名單內（第 7 節）；不在白名單就完全不送，
**絕不使用 `'*'`**。因此宿主的 `Referrer-Policy` 不能是 `no-referrer`（瀏覽器預設值即可）。

### 6.2 宿主 → 本站：`vaxmap:set`

```js
const frame = document.querySelector('iframe');
frame.contentWindow.postMessage({ type: 'vaxmap:set', city: '新北市' }, 'https://ancientsky.github.io');
```

- 切換縣市**不重新載入**，地圖移到該縣市，行政區清空；`city: ''` 代表「全部縣市」。
- 只接受：來自父視窗（`event.source === window.parent`）、origin 在白名單內、`type` 完全相同、`city` 是 22 縣市正式名稱之一
  （「臺北市」可以、「台北市」不行）。其他欄位一律忽略，不合格的訊息靜默丟棄、不回應。
- 宿主送訊息時，第二個參數請寫本站的 origin（如上例），不要寫 `'*'`，避免 iframe 被換成別的網站時訊息外流。

### 6.3 宿主接收範例

```js
const VAXMAP_ORIGIN = 'https://ancientsky.github.io'; // 正式上線改為本站正式網域
window.addEventListener('message', (e) => {
  if (e.origin !== VAXMAP_ORIGIN || e.source !== frame.contentWindow) return;
  const d = e.data;
  if (!d || d.type !== 'vaxmap:state' || typeof d.city !== 'string') return;
  // 例：同步「我的縣市」
  rememberMyCounty(d.city);
});
```

宿主同樣應驗證來源與內容，不要把收到的字串直接放進 innerHTML。

## 7. 白名單與正式上線的變更程序

白名單有兩層，**兩層都要改**：

| 層 | 管什麼 | 在哪裡 |
|---|---|---|
| HTTP 標頭 `Content-Security-Policy: frame-ancestors …` | 誰**能把本站框起來**（瀏覽器直接拒絕顯示） | 本站的網頁伺服器／CDN 設定 |
| `EMBED_ALLOWED_ORIGINS` | 本站**跟誰交換訊息** | `public/js/config.js` |

### 7.1 為什麼 `frame-ancestors` 一定要用 HTTP 標頭

`index.html` 的 CSP 寫在 `<meta http-equiv>`，但規範明定 **`frame-ancestors` 在 meta 裡無效**（瀏覽器會忽略並在主控台警告），
只能由伺服器送 HTTP 標頭。GitHub Pages 不能自訂標頭，所以**原型站目前任何網站都能框住本站**；
這時 `EMBED_ALLOWED_ORIGINS` 是唯一的防線（不明網站框住本站時，拿不到狀態、也指揮不了本站）。正式環境必須補上標頭。

### 7.2 正式環境的標頭

只加在 HTML 回應上即可（JSON、圖片不需要）。**絕不可寫 `*`**，也不要用 `https:` 這類整個協定的寫法。

```
Content-Security-Policy: frame-ancestors 'self' https://www.cdc.gov.tw
```

（以新官網正式網域為例；若新官網有預覽站或後台預覽，逐一列出完整 origin。）

- **Nginx**：`location ~ \.html$ { add_header Content-Security-Policy "frame-ancestors 'self' https://www.cdc.gov.tw" always; }`
  （`location /` 指向 `index.html` 時也要加）
- **IIS**（`web.config`）：
  ```xml
  <system.webServer>
    <httpProtocol>
      <customHeaders>
        <add name="Content-Security-Policy" value="frame-ancestors 'self' https://www.cdc.gov.tw" />
      </customHeaders>
    </httpProtocol>
  </system.webServer>
  ```
- **Azure Front Door／Application Gateway**：以規則引擎（Rule set）對 `*.html` 與 `/` 的回應加上同一個標頭。

注意：

- 這個標頭只有 `frame-ancestors` 一項，會與 `index.html` 的 meta CSP **疊加**（兩者同時生效），不會放寬 meta 的任何限制。
  若伺服器層也想送完整 CSP，請把 meta 的內容一併搬過去，再加上 `frame-ancestors`。
- **不要再送 `X-Frame-Options: DENY`**（README 的 IIS 建議表原本有這項）：它會擋掉所有嵌入，包括新官網。
  `X-Frame-Options: ALLOW-FROM` 已被各大瀏覽器淘汰，不要用；支援 CSP 的瀏覽器會以 `frame-ancestors` 為準。
- `scripts/dev-server.mjs` 在本機開發時已送出 `frame-ancestors 'self' https://ancientsky.github.io http://localhost:* http://127.0.0.1:*`
  （本機兩個值只為了在自己電腦上同時跑新官網測試面板；正式環境不要照抄）。

### 7.3 換成正式網域的步驟

1. `public/js/config.js`：
   - `EMBED_ALLOWED_ORIGINS` 改成新官網正式 origin，例如 `['https://www.cdc.gov.tw']`
     （只寫 scheme＋主機＋連接埠，結尾不加斜線；只做完全相等比對，不支援 `*.gov.tw` 這類萬用字元——
     那會讓任何子網域，包括被入侵的舊站，都能下指令）。
   - `NEW_SITE_BASE` 改成新官網根網址（例如 `https://www.cdc.gov.tw`），反向連結與「資訊有誤？」都由它組出。
   - 確認 `NEW_SITE_LANG_PATHS`、`NEW_SITE_VACCINE_SLUGS`、`REPORT_FORM_PATH` 與新官網一致。
2. 本站伺服器加上 7.2 的標頭（列出同一組 origin）。
3. 新官網這一側：CSP 的 `frame-src` 要放行本站正式 origin（新官網 `scripts/lib/emit-headers.mjs`），疫苗頁的地圖連結改指向本站正式網址
   （新官網 `site.config.mjs` 的 `vaxmapUrl`），收訊息時比對的 origin 也改成本站正式 origin。
4. 更新 `tests/embed.test.mjs` 中「白名單預設值」與網址的期望值，執行 `npm test`、`npm run test:e2e`。
5. 上線後檢查：
   - 從新官網疫苗頁打開地圖面板：只有搜尋、篩選、地圖、清單，底部有「疫苗及流感藥劑地圖 ↗」。
   - 瀏覽器開發者工具的 Network：本站 HTML 回應帶有 `Content-Security-Policy: frame-ancestors …`。
   - 在任意非白名單網站用 iframe 載入本站：應顯示「拒絕連線」之類的瀏覽器錯誤頁。

## 8. 連回新官網的連結

網址都由 `public/js/links.js` 依 `config.js` 組出，語言路徑與新官網 `site.config.mjs` 的 `langs[].path` 相同
（繁中無前綴；`en`、`ja`、`tl`、`vi`、`id`、`th` 各有前綴；**新官網沒有韓文，`ko` 一律連 `/en/`**）。

| 位置 | 文字 | 連到 | 說明 |
|---|---|---|---|
| 清單最後、接種資訊頁頁尾 | 疫苗與預防接種（新官網） | `{NEW_SITE_BASE}{語言}/vaccines/` | 嵌入模式不顯示 |
| 清單最後、院所詳細資料 | 1922 防疫專線 | `tel:1922` | |
| 查無結果 | 公費對象與接種時程 | 繁中：`/vaccines/influenza/#funded`、`/vaccines/covid-19/#funded`、`/vaccines/pneumococcal/#funded`（依所選群組）；未選疫苗、只選抗病毒藥劑、或外文介面：`{語言}/vaccines/#vx-funded` | 新官網的疫苗頁屬「一級內容」，外文版要人工審閱後才產生頁面，各疫苗進度不同且會變動；為了不把人帶到 404，外文一律連該語言的疫苗專區 |
| 院所詳細資料 | 資訊有誤？ | `{NEW_SITE_BASE}{語言}/vaccines/sites/report/?code={醫事機構代碼}` | 只帶院所代碼（10 碼＋可能的分院區字母），不帶任何個資或位置；錯誤類型與說明由民眾在表單填寫。表單頁在新官網（new_cdc_prototype PR #178），先由資訊室收（Yulun 2026-12-15）；改收件單位只改新官網表單設定。要隱藏連結把 `public/js/config.js` 的 `REPORT_FORM_PATH` 設為 `null` |

## 9. 測試

```bash
node --test tests/embed.test.mjs   # embed 參數、白名單、訊息驗證、連結組裝、不碰 top／parent 的靜態檢查
node tests/e2e-embed.spec.mjs      # 嵌入版面、底部列、偏好不讀寫、滾輪手勢、375px、白名單內外宿主的 postMessage、frame-ancestors
```

`e2e-embed.spec.mjs` 以 Playwright 的 route 模擬三個網站：`https://vaxmap.test`（轉給本機 dev-server，保留它的標頭）、
`https://ancientsky.github.io`（白名單內宿主）、`https://evil.example`（白名單外宿主），所以不需要對外網路，也不受瀏覽器
「公開網站框住本機位址」的限制。白名單外宿主分兩種情況測：標頭正常時 iframe 直接被擋；模擬漏設標頭時 iframe 能載入，
但收不到狀態、送來的 `vaxmap:set` 也不會生效。
