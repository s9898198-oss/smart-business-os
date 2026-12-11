# BOS｜Business Operating System

多商家雲端營運平台。一套程式、一個資料庫，所有商家共用；每一筆資料都標記屬於哪一家商家，由資料庫規則（RLS）強制隔離。

規劃文件（架構、資料庫、資安、驗收手冊）放在專案共用資料夾 `smart-business-os/`，請先讀 `CLAUDE.md` 與 `PROJECT_PROGRESS.md`。

## 目前進度：第一階段（通用底層）
- 平台管理後台：新增商家、產業模板、品牌標誌與主色、功能開通與到期日、邀請成員、停用商家、操作紀錄
- 商家後台：依授權與角色顯示選單；老闆邀請員工、調整角色、停用成員；商家設定；權限測試頁
- 登入：Email＋密碼、忘記密碼、一次性邀請連結；平台管理員與老闆強制兩步驟驗證（TOTP）
- 手機與電腦各自的版面、PWA 可加入主畫面
- 功能模組（預約、報價、訂單、LINE 確認收款、社群、商家客服）**目前都是空殼**，只用來驗證開通／到期機制

## 技術
Next.js 16（App Router）＋ TypeScript、Tailwind CSS v4、Smooth UI（`src/components/smoothui`，MIT）、Supabase（PostgreSQL＋Auth＋Storage）、Vercel。

## 本機開發
需要 Node 22 與 Docker。

```bash
npm install
npm run db:start            # 啟動本機 Supabase（含 Mailpit 測試信箱 http://127.0.0.1:54324）
cp .env.example .env.local  # 填入 npx supabase status 顯示的本機網址與金鑰；SMTP 填 127.0.0.1 / 54325 / SMTP_SECURE=false
npm run dev
npm run invite:admin -- 你的Email   # 建立第一位平台管理員邀請連結
```

## 測試
```bash
npm test          # 跨商家攻擊測試（需要本機 Supabase）
npm run test:e2e  # 瀏覽器驗收流程（需要 npm run start 與 Chrome）
```
GitHub Actions 會在每次推送與合併請求時自動執行 `npm test`、型別檢查與建置。

## 安全規則（摘要）
- 每張業務資料表都有 `tenant_id` 與 RLS；新增資料表時同步新增隔離測試（`tests/isolation.test.ts`）
- 權限與功能授權一律在伺服器端檢查（`src/lib/tenant.ts` 的 `authorizeTenantAction`），前端隱藏只是體驗
- `SUPABASE_SECRET_KEY` 只能放在伺服器環境變數，不得提交到 Git
