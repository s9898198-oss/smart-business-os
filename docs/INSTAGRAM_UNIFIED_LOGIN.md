# BOS · Instagram 私訊統一登入

**目前僅供測試。PR 29 先不合併，正式環境先不改。** 目標是沒有連結 Facebook 粉專的 IG 專業帳號，自行授權後可在正確商家看到真實私訊。保留「每家一個 IG」與「只收不發」。

## 原因與修正

| 項目 | 原版 PR 29 | 本修正 |
|---|---|---|
| 登入 | 先選粉專和相連的 IG | Meta 統一登入，顯示 IG 與 Facebook 選項，選商業資產組合與一個 IG 專業帳號 |
| 授權碼 | 個人權杖再延長、換粉專權杖 | 只交換一次，取得商業整合系統使用者權杖，簡稱 SUAT |
| 資產 | /me/accounts | /me?fields=client_business_id 與 /me/assigned_instagram_accounts?fields=id,username |
| 通知 | 粉專 ID 與粉專權杖 | graph.facebook.com/v27.0/{IG_ID}/subscribed_apps，僅 messages |
| 最小權限 | 額外要求粉專權限 | instagram_basic、instagram_manage_messages |
| 定期檢查 | 檢查粉專權杖 | 核對商業資產與 IG 授權、檢查已知到期日。未知不顯示永久有效。失效提醒商家重連 |

這次不使用商業整合權杖管理 API 自動續期，因此不加 business_management。也不加 pages_show_list、pages_manage_metadata、pages_read_engagement、廣告、發文或留言權限。Meta 私訊權限本身涵蓋收發，BOS 這版只接收。取得帳號清單、訂閱成功分別驗證兩項用途。實際配置是否多勾權限必須從 Meta 後台核對。

## 先在隔離測試環境設定

1. **Supabase 資料庫**。先確認測試庫已完成本分支較早的更新。從 supabase/migrations 依序套用以下檔案。第一份會建立資料表，已套用就跳過。第二份儲存商業資產編號與登入配置，提供交易式寫入。第三份加上收訊隔離（接收起點、待處理區、寫入前鎖定連線），可重複執行。都納入版本控制。不要在正式庫重跑建表。
   - 20261231000001_tenant_integrations_instagram.sql
   - 20261231000002_instagram_unified_login.sql
   - 20261231000003_instagram_ingest_guard.sql
2. **Vercel 測試部署**。先確認預覽環境使用隔離的 Supabase 金鑰、固定 HTTPS 網址及下表變數，重新部署修正後的分支。測試網址必須能接收 Meta 的驗證與通知。不得為測試公開整個受保護的後台。
3. **Meta 後台**。用途「管理 Instagram 訊息與內容」→ 自訂 →「API setup with Unified login（統一登入設定）」→ 配置預覽。確認所屬應用程式、配置、系統使用者權杖、到期選項、IG 資產與兩項權限。編號本身不能證明配置正確。測試應用程式請使用自己的編號及密鑰，不要覆蓋現有正式通知網址。
4. 用測試站的完整網址加上以下路徑，不能只填路徑。登入重新導向用 `/api/instagram/oauth/callback`，與 NEXT_PUBLIC_SITE_URL 的網域、協定及登入時瀏覽器網域一致。統一登入下 Configure webhooks（設定事件通知）使用 `/api/instagram/webhook`，驗證字串和環境變數完全一致。驗證並儲存，只勾 messages。每個 IG 的訂閱由程式處理。
5. 先用具應用程式角色的測試人員。IG 必須是實際專業帳號，並可操作擁有該帳號的商業資產組合。在 IG 同意「允許存取訊息」。正式開放外部商家之前須確認所屬企業驗證、兩項進階存取及上線模式。

| Vercel 變數 | 內容 |
|---|---|
| META_APP_ID | 使用者提供的 BOS 應用程式編號 1161403253289891，待後台核實 |
| META_LOGIN_CONFIG_ID | 使用者提供的配置 1688977706211504，須在統一登入分頁核實 |
| META_APP_SECRET | 同一 Meta 應用程式的密鑰，僅存伺服器 |
| INSTAGRAM_WEBHOOK_VERIFY_TOKEN | 自行產生且與通知驗證完全一致的隨機值 |
| INTEGRATION_ENCRYPTION_KEY | 獨立產生 32 隨機位元組轉 64 位十六進位字串，安全保管。已啟用時保留既有值 |
| NEXT_PUBLIC_SITE_URL | 既有變數，填該環境實際 HTTPS 根網址 |
| CRON_SECRET | 既有每日排程用的伺服器密鑰，確認有設定 |

最後三個私密用途（應用程式密鑰、驗證字串和加密金鑰）應各自獨立，排程密鑰也要獨立。切勿傳送密碼、金鑰、權杖或含授權碼的網址。舊 META_PAGE_TOKEN、META_API_VERSION、均祐企業、Post for Me、Buffer 不需變動。

## 驗收紀錄（以下皆待實測）

- [ ] 使用未連 Facebook 粉專的 IG 商業或創作者帳號，記錄日期、部署版本、遮蔽過的帳號識別。不可拆除現有客戶的粉專連結充當測試。
- [ ] 測試商家 A 開通「客戶」，由有「串接管理」權限者按「連結 Instagram」，選 IG 登入，不建立粉專，只同意兩項用途。確認可選商業資產組合並完成授權。
- [ ] 確認訂閱成功，儲存的是 IG 編號、資產組合、配置與加密權杖。通知端點通過 Meta 驗證。測試按鈕只驗證送達能力。
- [ ] 由另一個同意測試的真實 IG 帳號傳入一則唯一文字。檢查經簽章驗證的通知、商家 A「客戶 → 粉專訊息」內文、時間、自動建檔與待回覆狀態。BOS 不發訊。
- [ ] 驗證同一事件重送仍一則，商家 B 看不到對話與客戶。取消授權、重新連結、中斷後不再寫入。保存去識別化結果，不記錄真實客戶內容。
- [ ] 確認 Supabase 的 ig_webhook_queue 平常是空的（處理完即刪）。有殘留代表正在等重試，看 last_error 欄位的原因。

## 收訊與資料隔離的做法

- 通知簽章正確就先放進待處理區（ig_webhook_queue，只有伺服器讀得到）並馬上回 200。Meta 要求 5 秒內回覆，連續失敗 1 小時會停用該帳號的通知，所以不因為暫時連不到 Meta 而回錯誤。只有放不進待處理區才回 500 讓 Meta 重送。
- 背景處理時，每一批私訊都先向 Meta 確認該商家的權杖仍屬於同一個商業資產組合，且仍能存取這個 IG，沒有快取。撤銷或轉移就停止接收、刪除權杖、這批不存。
- 寫入在資料庫函式 ig_ingest_events 裡進行：先鎖住那一筆連線，確認狀態仍是已連結、連結時間沒變才寫。中斷、轉移、重新授權要改那一筆時會等寫完；確認後才變更的，這批不寫，放回待處理區重新判斷歸屬。
- 每個連線有接收起點 receiving_since。第一次連結、換帳號、中斷或失效後重連時重設為當下；同一個 IG 在已連結狀態下重新授權則保留。原始發送時間早於接收起點的私訊（含回聲）不存，也不建立客戶。
- 原始發送時間只認 Meta 放在那一則訊息上的 timestamp，絕不拿通知送達時間（entry.time）或現在時間代替。沒有、不是數字、早於 2010 年或比現在晚超過 10 分鐘的，當作無法確認：不放進待處理區、不存、不建客戶，只在現在連著這個 IG 的商家串接狀態提醒「有 N 則缺少原始發送時間，請到 IG App 查看」。資料庫這一層也擋（待處理區的發送時間不能空白，寫入函式遇到沒有發送時間的直接略過）。
- 暫時連不到 Meta 時照 1、5、15 分鐘、1、3、6、12 小時重試。每次收到新通知與每日排程都會處理到期的項目。重試 10 次或放超過 3 天仍無法確認就放棄，不寫進任何商家，並在該商家的串接狀態提醒到 IG App 查看。
- [ ] 若僅有角色帳號成功，另以通過審查後的外部商家試行。未收到真實私訊前不得宣稱可上線。確認新方式成功後，再規劃切換舊 IG 同步，FB 同步保留。

## Meta 官方依據

- [統一登入總覽](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login)
- [設定及帳號查詢](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/get-started)
- [授權與權杖](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/authentication)
- [商家授權流程](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/business-onboarding)
- [權限](https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login/permissions)
- [事件通知設定](https://developers.facebook.com/documentation/instagram-platform/webhooks/setup)
- [通知欄位與權限](https://developers.facebook.com/documentation/instagram-platform/webhooks/fields)
