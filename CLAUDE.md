# CLAUDE.md

婚禮收禮台：婚禮當天收禮金登記、賓客報到與座位查詢，婚後兩台機器合併成完整禮金簿。使用者以繁體中文溝通，介面全部使用繁體中文與台灣婚宴用語。需求與功能規劃見 `需求分析.md`。

架構沿用 `../台北房子比較系統`（Estate Insight）的做法；遇到沒寫到的慣例，先參考那邊的 CLAUDE.md。

## 硬性限制

- 只用 HTML5、CSS3、Vanilla JavaScript（ES Modules）。禁止前端框架、TypeScript、任何後端或伺服器資料庫、雲端同步（唯一例外：使用者按「發布到網站」時把座位查詢檔送到自己的 GitHub 專案）。
- Node.js 只用於 Vite 開發伺服器、`npm test` 與 `scripts/`，不可成為網站執行期的一部分。
- 資料一律經由 `js/data-service.js` 寫入 IndexedDB；設定經由 `js/settings.js` 存 localStorage。
- 禮金金額、關係、備註等資料絕不離開本機；QR 查詢檔（第 7 階段）只能有「姓名雜湊 → 桌號」。

## 指令

- `npm run dev`：開發伺服器 http://localhost:5174（`.claude/launch.json` 名稱 `wedding-desk`）。5173 是房子系統，不可換埠（IndexedDB 依網址＋連接埠區分）。
- `npm test`：`node --test "tests/**/*.test.js"`
- `npm run check`：lint＋測試＋打包。修改後一定要跑，並在瀏覽器實測。

## 架構慣例

- **分層**：`constants.js`／`utils.js`／`model.js`／`stats.js` 是純函式模組，不可在頂層觸碰 DOM（測試直接在 Node 載入）。`db.js` 只負責存取。畫面在各頁面模組。
- **寫入**：頁面一律透過 `data-service.js`（正規化＋驗證，失敗丟 `ValidationError`（含 `errors`）／`NotFoundError`）。每次新增／修改／刪除都在**同一個 transaction** 寫入 `audit`（before／after、裝置、經手人）與刪除紀錄 `tombstones`。寫入後發出 `data:changed` 事件。
- **transaction 內讀後寫**：用 `db.write(stores, (s, { step }) => …)`，在請求的 onsuccess 外面包 `step(fn)`，fn 拋錯會取消整個 transaction。紅包自動編號就是在 transaction 內算，連按也不會重複。
- **裝置**：每台機器有 `device.id`（UUID，自動產生）與 `device.code`（A–Z，略過 I、O）。紀錄存 `deviceId`／`deviceCode`／`operator`；別台編輯時保留原登記裝置，audit 記錄是誰改的。寫入時的 actor 用 `currentActor()`，測試要明確傳 `{ actor }`。
- **紅包編號**：`<代號>-<三位數以上>`（A-001），前綴必須等於紀錄的 `deviceCode`；全庫唯一；下一號＝max(該代號現有最大號, meta `envelopeHigh` 已發出最大號)＋1，不回補空號（刪掉最後一號、還原舊備份都不會重發；`withEnvelopeHigh` 在同一個 transaction 內讀寫；收禮台預覽用 `getEnvelopeHigh`）。只報到（沒有金額）不佔號。
- **收禮紀錄**：一筆＝一次登記。只報到＝`amount: null`；只包不到＝`headcount: 0`；兩者都 null 不合法。代包人填 `deliveredBy`。
- **刪除**：有收禮紀錄的賓客不能刪除；刪除桌次時賓客改為未安排（同一個 transaction，賓客 updatedAt 也要更新，合併才判斷得出新舊）。
- **欄位**：新增賓客欄位只改 `model.js` 的 `GUEST_FIELDS`（`aliases` 是 Excel 匯入時可辨識的標題）。
- **姓名**：儲存用 `cleanText`；比對（搜尋、重複、合併、QR 雜湊）一律用 `nameKey`（NFKC、臺→台、移除中文旁空白、小寫）。
- **缺值**：空值一律為 `null`，不可當作 0。統計回傳實際納入筆數（例如 `expectedHeadcountN`）。
- **金額顯示**：畫面上的禮金一律用 `ui.js` 的 `moneyHtml()`，才會套用隱藏金額模式。唯一例外：收禮表單輸入中的複誦（`#amountEcho`），那是經手人自己核對用，一律顯示。
- **男方／女方**：用 `sideBadge()`；顏色 `--color-groom`／`--color-bride`，一律搭配文字。
- **統計範圍**：當天預設「本機」（依 deviceId 篩選紀錄），合併後看「全部」。名單與桌次不篩選。
- **頁面**：匯出 `render(view, ctx)`，可回傳清除函式；在 `app.js` 的 `PAGES` 註冊。監聽器綁在每次重建的子元素，不要綁在 `#view`；綁在 window 的要在 cleanup 移除。
- **未完成功能**：若再有未完成頁面，用 `ui.js` 的 `pendingNotice()` 明確標示「尚未提供」與預計階段（`pending-pages.js` 已在第 7 階段移除）。首頁（`DEFAULT_PAGE`）是 `desk`。
- **對話框**：用 `confirmDialog()`，不要用 `window.confirm`。表單頁呼叫 `ctx.setLeaveGuard`。
- **輸出**：使用者或匯入檔的值插入 HTML 一律 `escapeHtml`。
- **樣式**：只用 `css/styles.css` 的 CSS 變數；婚禮專用元件放在第 9 節。文字對比 ≥ 4.5:1。
- **不可見字元**：全形空白等一律寫成 `　` 跳脫，不可直接貼上（ESLint 會擋）。
- **啟動系統.bat**：Big5（CP950）、CRLF、不用 `chcp 65001`。用 PowerShell 以 `[Text.Encoding]::GetEncoding(950)` 讀寫。
- **Excel**：SheetJS 0.20.x 從 `cdn.sheetjs.com` 安裝（npm 上的 0.18 已停止更新），由 `copy-vendor.mjs` 複製到 `public/vendor/`，全域 `XLSX`。讀寫只在 `excel.js`；CSV 與貼上不需要 SheetJS（`parseDelimited`，UTF-8／Big5 自動判斷）。寫出 xlsx 一律是文字儲存格，不會變成公式。
- **名單匯入**：純邏輯在 `guest-import.js`（`analyzeRows` → `finalizeItems` → `buildImportPlan`），畫面在 `guest-import-ui.js`，寫入用 `importGuests`（單一 transaction：自動備份→建立缺少的桌次→新增／更新）。`finalizeItems` 必須可以重複呼叫（跨列訊息由 `baseWarnings`／`baseInfos` 重新計算，不可累加）。狀態：`error` 不匯入、`warn` 需確認（同名、更新既有）、只是告知的放 `infos`（例如自動建立桌次、已有此人且沒變動）。重新匯入時檔案中的空白欄位不會清掉既有資料；匯入永不刪除賓客。
- **名單包**：`guest-package.js`（純函式）。`listVersion` 由內容（id＋updatedAt）計算，存在 meta 的 `listVersion`／`listSource`。合併規則同房子系統（較新者勝、本機刪除擋住復活、對方刪除且本機沒再改才刪、有收禮紀錄的賓客不刪）。同名不同 ID（兩台各自匯入 Excel）且本機沒有收禮紀錄時，預設「以名單包取代」。名單包絕不含收禮紀錄。
- **自動備份**：`snapshotInTx` 在寫入的同一個 transaction 內把寫入前的資料存到 meta `backup:last`（只保留一份）。transaction 有開 records／tombstones（合併、還原）就連收禮紀錄一起備份；名單匯入只備份名單。`restoreLastBackup` 還原前也先備份目前資料，所以按兩次＝復原；只有名單的備份不動收禮紀錄、保留有紀錄的賓客。
- **禮金包／完整備份**：同一種格式 `wedding-desk.data`（`data-package.js`，純函式）：名單、桌次、紀錄、刪除紀錄、異動紀錄、交班紀錄。`parseDataPackage` 每筆重新正規化＋驗證，有一筆不合格整個拒收；名單包要在名單包區塊匯入。
- **合併**：`analyzeDataPackage(pkg, local, decisions)` 每次選擇後重新計算整份計畫（不要增量修改）。規則：名單同名單包；桌次同名自動對應；賓客同名（含別名）不同 ID＝疑似同一人（必選：同一人→紀錄移過去並 bump `updatedAt`、對方 ID 留刪除紀錄）；同一賓客兩台都有金額＝待確認（兩筆都真／刪一筆，刪的留刪除紀錄）；兩台都報到只一台收禮＝預設合併（刪別台的只報到，人數取大）；只檢查「這次新加入的紀錄」造成的衝突，已在本機的不再問；**對方已經看過的不再問**（疑似同一人：本機那位也在對方名單裡；紀錄衝突：本機那筆對方也有）——雙向合併時第二台不需要再選，結果和第一台完全一致；「有紀錄的賓客不刪」依合併後的紀錄判斷（對方已把紀錄移走就可以刪）；本機刪除過的賓客若對方有他的紀錄，恢復該賓客（`updatedAt` 設為現在）並提示，禮金不可因合併消失；合併報到人數比的是各台報到總人數，只補不足；紅包編號重複＝不能合併。`applyDataPackage` 單一 transaction 再驗一次賓客存在與編號唯一，對方的 audit 以原 ID `put`（可重複匯入），合併紀錄存 meta `merges`。
- **還原備份檔**：`restoreFromPackage` 換掉名單、桌次、紀錄、刪除紀錄、交班；異動紀錄保留本機再加入檔案的。
- **禮金簿**：`ledger.js`（純函式，`ledgerByGuest`／`ledgerRecords`／`ledgerSummary`／`ledgerSheets`），統計看板的「列印禮金簿」「禮金簿 Excel」，範圍跟著本機／全部。隱藏金額模式下不提供。
- **QR 自助查座位**：`seat-lookup.js`（純函式，收禮系統與查詢頁共用）：`nameKey` 正規化 → PBKDF2-SHA256（每場婚禮隨機鹽值存 meta `lookup.salt`、20000 次）取 16 位十六進位 → 桌名陣列（依 `compareTables`）。別名也產生雜湊；沒排座位的不放；檔案依雜湊排序。查詢檔絕不可加入姓名原文、男女方、關係、人數、金額或同桌名單；查詢頁只做完整比對。`lookup.html`＋`lookup-page.js` 是獨立頁面（vite 第二個 input），不碰 IndexedDB、不載入外部字型、`noindex`；讀 `seats.json`（`public/`；不預先快取，SW 也不攔截）。下架＝`closedSeatFile()`（status closed）。管理頁 `lookup-admin.js`，設定用 `getLookupConfig`／`saveLookupConfig`（meta `lookup`：url、note、salt、last（含 `published`）、repo）。在 github.io 開啟時查詢頁網址自動帶入。
- **一鍵發布**：`github-publish.js`（純函式，fetch 可注入）用使用者自建的 fine-grained 權杖（只開該 repo 的 Contents: Read and write）經 GitHub API PUT `public/seats.json`（先 GET sha；409／422 重讀一次），推送觸發部署；`waitForLive` 輪詢網站上的 seats.json 直到 `generatedAt` 相同（換頁也繼續等，狀態在模組層 `pub`）。專案由查詢頁網址推出（`repoFromPagesUrl`），可用 `lookup.repo` 覆寫。鑰匙存 localStorage `wedding-desk:github-token`（`settings.js` 的 `loadGithubToken`／`saveGithubToken`），**不進設定物件、備份、禮金包、名單包**；畫面只顯示 `maskToken`。送出的只有查詢檔。沒有鑰匙時退回「下載檔案、自己到 GitHub 網頁上傳」。實測時攔截 `window.fetch` 模擬 GitHub，不可用真的鑰匙。注意：`lookup` 設定與 `wedding-desk:settings`（新人姓名、日期）都不在完整備份裡，換電腦要重填（github.io 上網址會自動帶入）。`last.listVersion` 和目前 `computeListVersion` 不同就提醒重新產生；婚禮日期過了仍是 open 就提醒下架。
- **QR code**：`qrcode.js` 自己實作（位元組模式、等級 M、版本 1–10，最多 213 位元組），不經外部服務、不另裝套件。Reed-Solomon 與格式資訊有官方範例測試；改動後請使用者用手機實際掃描確認。立牌列印用 `#printArea` 內的 `@page` 設 A4／A5。
- **部署**：同房子系統，`.github/workflows/deploy.yml`（`npm run check` 通過才部署到 GitHub Pages）。網址 https://sswayne.github.io/wedding-desk/（repo `SSWayne/wedding-desk`）。使用者**沒有 GitHub Desktop**，在 GitHub 網頁 Add file → Upload files 上傳（子資料夾的檔案要先點進該資料夾；不能上傳 `node_modules`、`dist`、`.claude`；`.github` 拖曳會漏掉，需在網頁上建立）；這台電腦沒有 git／gh。改完程式要列出改了哪些檔案（含路徑）給使用者上傳。
- **PWA**：同房子系統。`src-sw/sw.js` 是範本，`vite.config.js` 打包時寫入預先快取清單與版本雜湊產生 `dist/sw.js`；開發模式不註冊。圖示用 `node scripts/make-icons.mjs` 產生（酒紅底、金色雙戒指，同 favicon）。實測正式版：`.claude/launch.json` 的 `wedding-desk-preview`（4174），測完 unregister 並清快取。
- **注音首字**：`phonetic.js` 不用字典檔，用 `Intl.Collator('zh-TW-u-co-zhuyin')` 和 CLDR 的群組標記 `U+FDD0＋注音符號` 二分搜尋出注音第一個符號；拼音首字母由注音換算。多音字只拿得到排序讀音，姓氏的另一讀音補在 `EXTRA_READINGS`。不支援時 `phoneticSupported()` 為 false，介面要退回一般搜尋。不要為此另裝套件。
- **搜尋**：收禮台與賓客名單共用 `guest-search.js`（`scoreGuest`／`searchGuests`），不要各寫一套。
- **座位統計**：`seating.js` 的 `tableOccupancy`。預計人數沒填算 1 位（並回傳 `expectedMissing`）；已到人數＝紀錄 headcount 加總（null 不算）。`suggestTables` 不建議名稱含「主桌」的桌。
- **收禮台**：`desk.js` 管搜尋、座位卡、臨時新增（`source: 'walkin'`）、最近登記；收禮表單在 `desk-receive.js`（`createReceive` 控制器，事件由 desk.js 轉給 `onInput／onClick／onSubmit`，重繪前先 `read()` 保留輸入）；純邏輯在 `receive.js`（中文複誦、金額提醒、預設人數、重複資訊）。流程要能全鍵盤：搜尋 → Enter（游標到金額）→ 快速鍵或輸入 → Enter；登記完清空搜尋、焦點回搜尋框。頁面自己 focus 的欄位，`app.js` 不會搶走焦點。
- **收禮規則**：種類＝報到＋收禮／只報到（amount null，不佔號）／只收禮（headcount 0）。賓客已有紀錄時再登記要 `confirmDialog`；2 萬以上登記前再確認金額。預計的人都到了，預設改成「只收禮」。只報到的紀錄補上金額時，只有在**原登記機器**上自動補紅包號（`updateRecord`），別台不代編。
- **練習資料**：`clearPracticeRecords`（設定頁「清除練習紀錄」）刪除本機全部紀錄（留刪除紀錄）、交班，重設 `envelopeHigh`；名單、桌次、異動紀錄保留；先自動備份。
- **交班點錢**：純邏輯在 `handover.js`，畫面 `handover-page.js`，存檔 `saveHandover`（meta 的 `handovers`，只屬於本機、不進合併；同一個 transaction 寫 audit；存 `recordIds`，交接單照這份清單印）。範圍＝本機＋所屬方；已被之前交班涵蓋的紀錄逐筆排除（`isCovered`：有 `recordIds` 的交班依實際點過的紅包判斷——只報到後補金額、賓客改所屬方都不會漏算或重算；沒有 `recordIds` 的舊交班才用時間與所屬方），不要改回只用時間切。自動備份含交班紀錄；`restoreFromPackage` 的交班是「本機保留＋加入檔案的」。隱藏金額模式下整頁不顯示，要使用者自己按「顯示金額」。點鈔輸入存在模組層的 `state`，換頁不會消失。
- **列印**：頁面放 `<div class="print-only" id="printArea">`，填入內容後 `window.print()`；列印樣式只顯示它。實測時攔截 `window.print`、`XLSX.writeFile`。
- **瀏覽器實測檔案**：Excel 用 `XLSX.write` 在頁面內產生，以 drop 事件（`DataTransfer`）丟到 `#dropZone`；其他選檔用 `HTMLInputElement.prototype.click` 攔截餵檔；下載用 `URL.createObjectURL` 攔截取得內容。
- **瀏覽器實測**：測試資料以「【測試】」開頭；測完用 `db.clearAll()` 清掉（只在使用者尚未有真實資料時），並還原 `wedding-desk:settings`。使用者有真實資料後，只刪【測試】資料。

## 開發階段

1. ✅ 架構、Design System（酒紅＋香檳金）、版型、資料模型（賓客、桌次、收禮紀錄、異動紀錄、刪除紀錄、裝置代號）、統計看板、裝置設定
2. ✅ 賓客名單管理（搜尋、篩選、批次、異動紀錄）＋上傳 Excel／CSV／貼上匯入＋範本＋匯出 Excel＋名單包匯出／匯入
3. ✅ 座位查詢（注音／拼音首字、螢幕注音鍵盤、臨時新增賓客）＋桌次總覽（新增／批次／修改／刪除、列印、匯出）
4. ✅ 收禮台：報到＋收禮、紅包編號、金額快速鍵與中文複誦、重複報到提醒、最近登記、修改／刪除紀錄
5. ✅ 統計看板加強（平均、種類、金額分布、依關係、還沒報到）、交班點錢核對（點鈔、差額提示、交接單）
6. ✅ 兩台合併（禮金包、待確認項目、合併報表）、完整備份／還原、自動備份還原、禮金簿 Excel 與列印；PWA（Service Worker、manifest、圖示、加入主畫面提示）
7. ✅ QR code 自助查座位（查詢檔、獨立查詢頁、QR 立牌、試查、下架檔、部署 workflow）
8. ✅ 整體測試（`tests/wedding-e2e.test.js`：100 位賓客兩台登記、各種衝突、雙向合併一致、查詢檔隱私；瀏覽器 300 位／250 筆效能、手機與平板寬度、正式版離線）；當天流程見 `婚禮當天檢查清單.md`
