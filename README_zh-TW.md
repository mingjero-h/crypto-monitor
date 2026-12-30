# Funding CP Pro v4.0 — 使用及 LINE 通知部署

## 1. 檔案與網頁更新

- `index.html`：完整新版本，保留原本單向／對沖分析、深度精算、CSV 歷史樣本、持倉監控、本機設定及瀏覽器結算提醒。
- `line_worker.mjs`：Cloudflare Worker 後端，包含 LINE 測試訊息、雲端設定、每分鐘市場掃描、公開市場結算確認。
- `wrangler.toml`：可選的命令列部署設定範本。
- `README_zh-TW.md`：本說明。
- `TEST_RESULTS.md`：本次驗證範圍及限制。

若只想使用網頁分析，直接開啟 `index.html` 或上傳至原 GitHub Pages 專案即可，不必設定 LINE。
要保留舊網頁，可將本檔以 `funding_v4.html` 名稱放入原專案，使用獨立網址。若要更新舊頁面，先備份原來的 index.html，再替換**正確的 repository 與資料夾內**的 index.html。不要覆蓋其他專案的首頁。
新網頁沿用原有 localStorage 鍵名，故在同一網域及瀏覽器中原有設定、CSV 和持倉資料可繼續使用。網頁和 LINE 通知均不使用交易所私鑰、不下單。

## 2. 新增的五分鐘風險計算

每次精算依實際 Funding History 的最新已結算時間 T 取資料，不用「下次結算減 8 小時」推算。讀取 T 所屬的 5m 成交價格 K 棒，以及它的前一根已收盤 K 棒。若交易所回報時間略有毫秒偏差，1 秒內對齊最近整 5 分鐘邊界。

採用前根收盤 P0 作參考，事件 K 棒 O、H、L、C 作壓力估計。若最新事件未收盤或前根、事件 K 棒缺失，CP、保本與收益都留空，等待下一次完整資料。

| 指標 | 目前收費多方（Funding < 0） | 目前收費空方（Funding > 0） |
|---|---|---|
| 收盤漲跌幅 | (C − P0) / P0 | (C − P0) / P0 |
| 收盤逆向損失 | max(0, (P0−C)/P0) | max(0, (C−P0)/P0) |
| 5m 最大逆向曝險 | max(0, (P0−L)/P0, 收盤逆向損失) | max(0, (H−P0)/P0, 收盤逆向損失) |

- 預期逆向損失 A = max(原手動損失下限／100 筆以上同策略樣本平均損失, 上輪收盤逆向損失)。有利價格變動不當作固定獲利。
- 預估淨收益 = 名義價值 × (abs(本輪預估 Funding) × 取得率 − 雙邊手續費率 − 來回深度成本率 − A)。
- 額外尾部風險 B = max(原尾部緩衝 × 設定倍率, max(0, 5m 最大逆向曝險 − A) × max(1, 設定倍率))。
- 保本 Funding = (手續費＋深度成本＋A) / 取得率。
- 安全 Funding = (手續費＋深度成本＋A＋B) / 取得率。
- 極值情境淨收益 = 名義價值 × (預期 Funding 收入率 − 手續費率 − 深度成本率 − max(A, 5m 最大逆向曝險))。
- 假設重現價格用當前標記價 × 上輪相對變動表示，並非價格預測。

例：前根收盤 100，事件高 102、低 95、收 99，負 Funding 時多方收取。收盤逆向損失 1%，最大逆向曝險 5%。以 5,000 USDT 名義價值計算，收盤價格損失 50、極值曝險 250 USDT（未含其他費用）。

K 線是公開市場成交價格，不是你的實際成交或個人帳戶紀錄；單次價格變化不能歸因於 Funding，也不能證明下一次會重現。5m 極值不代表 6 秒、15 秒等更短窗的精確風險。若歷史 Funding 正負方向與本輪不同，仍可展示相同價變對本輪收費方的壓力，但明確提示方向不同。沒有 100 筆相同策略交易樣本，取得率仍為人工假設。這不是已驗證套利。

雙平台模式可分開辨認 Bybit 與 Binance 同名商品；每平台各精算指定數量，排行以實際完成深度＋事件 K 棒的候選淨收益排序。單邊 API 失敗時保留另一側可取得的結果。

## 3. 為什麼 LINE 不直接從 HTML 發送？

LINE Notify 已在 2025-03-31 結束服務。新版使用官方 LINE Messaging API Push；需要 LINE 官方帳號（Messaging API channel）與伺服器端 Channel Access Token。不能把 LINE 權杖直接寫入 GitHub 上的公開 HTML。

本套件提供自帶雲端排程的 Cloudflare Worker，不需要讓瀏覽器整天開著。Worker 預設關閉，部署後由你手動啟用。每分鐘掃描，不保證每秒或結算毫秒級推送。正式通知會消耗 LINE 官方帳號訊息額度。

## 4. 建立 LINE 官方帳號（一次性）

1. 開啟 https://manager.line.biz/ ，新增一個 LINE Official Account（例如 Funding 警報）。
2. 於 Official Account Manager 的設定中啟用 Messaging API，依引導選擇或建立 Provider。
3. 開啟 https://developers.line.biz/console/ ，選取該 Messaging API channel。
4. 在 Messaging API 設定取得 Channel access token。長效權杖請保存在私人位置，不要貼在公開網頁、聊天室或 GitHub。
5. 在 Basic settings 找自己的 User ID（通常為 U 開頭），作為接收者 LINE_USER_ID。這不是你平常用來加好友的 LINE ID。若找不到，確認你的 LINE 帳號與開發者帳號已關聯，或依 LINE 官方的取得 User ID 說明操作。
6. 在 Messaging API 設定掃描官方帳號 QR Code，將它加入自己的 LINE 好友；不要封鎖該帳號。

官方說明：
- https://developers.line.biz/en/docs/messaging-api/getting-started/
- https://developers.line.biz/en/docs/messaging-api/getting-user-ids/
- https://developers.line.biz/en/docs/messaging-api/sending-messages/
- https://developers.line.biz/en/news/2024/?article=line-notify-will-be-discontinued&day=07&month=10

## 5. 部署 Cloudflare Worker（不用改網頁程式碼）

### A. 使用 Cloudflare 網頁控制台

1. 開啟 https://dash.cloudflare.com/ ，進入 Workers & Pages，建立一個 Worker，名稱自訂，例如 funding-cp-line。
2. 完成初次部署後進入 Edit Code。將預設 Worker 程式碼**整段替換**成 `line_worker.mjs`，儲存並部署（ES module / export default）。
3. 在 Storage / KV 建立一個 Workers KV namespace，例如 funding-cp-data。
4. 回到 Worker 的 Settings / Bindings，加入 KV Namespace binding：
   - Variable name：**FUNDING_KV**
   - KV namespace：剛建立的 funding-cp-data
5. 在 Worker Settings / Variables and Secrets 加入：

| 變數名稱 | 類型 | 內容 |
|---|---|---|
| LINE_CHANNEL_ACCESS_TOKEN | Secret | LINE 的 Channel access token |
| LINE_USER_ID | Secret | 接收者 User ID（通常 U 開頭） |
| RELAY_KEY | Secret | 自行產生至少 24 字元的強隨機密碼（建議 32 字元以上） |
| ALLOWED_ORIGIN | Text | 網頁來源，例如 https://mingjero-h.github.io |

ALLOWED_ORIGIN 只填網域來源（含 https://），不含 GitHub Pages 的 repository 路徑、index.html 或尾端斜線。若要同時允許本機 http://localhost:8000，可用逗號分隔：`https://mingjero-h.github.io,http://localhost:8000`。不要設定為任意來源。
如用本機版本测试建議在 HTML 目錄執行 `python -m http.server 8000`，用 http://localhost:8000 開啟，不要直接允許 file:// 的 null origin。
6. 設定 Cron Triggers，新增 Cron 表達式：`* * * * *`（每分鐘）。
7. 取得 Worker 的 HTTPS 根網址，例如 https://funding-cp-line.YOUR-SUBDOMAIN.workers.dev 。實際網址由 Cloudflare 配發，不是上述範例。Cron 設定可能要數分鐘才生效。

### B. 選用 CLI（已有 Node.js/Wrangler 才使用）

在套件目錄開啟終端機，先登入及建立 KV：

```bash
npx wrangler login
npx wrangler kv namespace create funding-cp-data
```

將回傳的新 namespace ID 填入 `wrangler.toml` 的 id 欄位，確認 ALLOWED_ORIGIN 是你的實際網域。接著：

```bash
npx wrangler deploy
npx wrangler secret put LINE_CHANNEL_ACCESS_TOKEN
npx wrangler secret put LINE_USER_ID
npx wrangler secret put RELAY_KEY
```

每項 secret 依命令提示在本機終端機貼入；不要把權杖填入 toml 或上傳至 GitHub。部署後 Worker Cron 由設定檔管理。

## 6. 從新版網頁開啟 LINE 通知

1. 進入新頁面最下方「06 LINE 資金費用即時通知」。
2. 輸入 Worker HTTPS 根網址及 RELAY_KEY（不是 LINE token）。
3. 按「讀取連線／狀態」，成功後按「發送 LINE 測試」，確認手機真的有收到。
4. 選擇兩平台／Bybit／Binance，以及通知類型、最低絕對 Funding、距結算分鐘數、每日訊息上限。
   - 預設門檻 0.5%（正負都算）、倒數 0 分鐘代表不限制倒數：一偵測到達門檻便可提醒。
   - 預估高費率通知：同平台、同商品、同輪次最多一次。
   - 實際結算通知：針對曾於結算前達門檻的輪次，待公開 Funding History 出現同輪實際費率後推送。不需等 5m K 棒收盤、不代表個人帳戶收到。
   - 預設每天最多 10 則自動訊息（台北日曆日），可按 LINE 方案調低。手動測試不列入自動上限。
5. 通知服務選「啟用」，按「儲存雲端設定」。
6. 按「立即掃描一次」，核對市場狀態。之後由 Cron 執行，網頁可關閉。若要停止，選「停用」再儲存；如要完全停止 Worker 執行，移除 Cron Trigger。
7. 後續只保留 Worker 網址於本機儲存；RELAY_KEY 不寫入 localStorage，每次重開網頁需重新輸入，雲端設定則由 KV 持續保存。

### LINE 訊息示例（假設行情）

```
【Funding CP Pro｜高費率預告】
Bybit · TESTUSDT
預估 Funding：-1.2000%｜多方收／空方付
結算時間：2026/12/30 16:00:00（台北）
費率尚可能變動
每 1,000 USDT 名義部位資金費：約 12.00 USDT（不含其他損益）
注意價格變動、滑價、強平及實際結算資格。
```

## 7. 已知限制及排查

- 只使用 Bybit、Binance 公開 API；若 Cloudflare 所在區域的 Binance API 回應 451、403 或限流，不會改用非官方代理逃避限制，另一平台仍可服務。可從網頁的「立即掃描」或 Cloudflare Worker Logs 查看。
- Worker 每次自動掃描最多受理 6 則訊息、每輪最多查詢 8 組已到結算時間的公開費率，並限制活躍追蹤量 100；超量輪次會依當下費率或時間優先處理。結算 API 延遲時持續重查最多 1 小時。短暫高費率若恰好未出現在輪詢時間，不一定被捕捉。
- KV 有最終一致性，狀態記錄通常最多延遲約 5 分鐘；本次「立即掃描」回傳本次結果。手動掃描與 Cron 避免同時連續發起；使用同一輪次的 LINE retry key 防止重複發送，但不保證平台與手機端到達。
- LINE 200 代表平台接受請求，不保證手機收到（好友／封鎖、手機網路等因素）。429 表示可能超出頻率或月額度，需要降低提醒量或調整方案。
- 免費方案有執行、訊息、KV 等額度；需以 Cloudflare 和 LINE 當前官方方案為準。不要把每日上限當作月額度。
- 若網頁報 CORS 錯誤：確認 ALLOWED_ORIGIN 是瀏覽器 URL 的來源而非子路徑，Worker 也已部署相同程式。若 HTTP 401：檢查 RELAY_KEY。
- 已收盤 K 棒使用成交價，不是標記價清算模擬；本頁不計算強平概率。高波動標的仍可能發生強平，即使 CP 為正亦然。
- 本版已以模擬公開 API 和 LINE 回應驗證程式邏輯；未持有你的 LINE 權杖、未代為部署，也未在真實帳戶發送訊息。實際連線須由你執行測試。
