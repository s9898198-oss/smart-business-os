// 第一階段驗收流程自動化（本機）：需要 npm run start、本機 Supabase（含 Mailpit 收信）與 Chrome。
// 用法：CHROME_PATH=/path/to/chrome node scripts/e2e/acceptance.mjs
import { chromium } from "playwright-core";
import { generateSync } from "otplib";
import { execSync } from "node:child_process";

const BASE = "http://localhost:3000";
const MAIL = "http://127.0.0.1:54324";
const RUN = Date.now().toString(36).slice(-4);
const SHOTS = "test-results/screenshots";
execSync(`mkdir -p ${SHOTS}`);
const results = [];
const check = (name, cond, extra = "") => { results.push({ name, ok: !!cond, extra }); console.log(`${cond ? "PASS" : "FAIL"}  ${name} ${extra}`); };
const secrets = {};
// 功能目錄（D-047）：只有「已上架／測試中」的功能能開給商家。第一階段驗收用的空殼功能在本機標成「測試中」。
execSync(`psql ${process.env.DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres"} -c "update public.modules set dev_status = 'beta' where key in ('booking','quote','line_confirm') and dev_status in ('planned','developing')"`);

async function latestMailLink(to) {
  for (let i = 0; i < 20; i++) {
    const list = await (await fetch(`${MAIL}/api/v1/search?query=${encodeURIComponent("to:" + to)}`)).json();
    const m = list.messages?.[0];
    if (m) {
      const full = await (await fetch(`${MAIL}/api/v1/message/${m.ID}`)).json();
      const link = full.Text.match(/https?:\/\/\S+\/(invite\/\S+|auth\/confirm\S+)/)?.[0];
      return { subject: full.Subject, link };
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

async function totp(email) { return generateSync({ secret: secrets[email] }); }
async function waitNewCode(email, last) { let c; do { c = await totp(email); if (c === last) await new Promise(r => setTimeout(r, 1000)); } while (c === last); return c; }

// 換頁時先顯示骨架畫面（loading.tsx），真正內容稍後才換上；React 19 會把換上的時間稍微延後，
// 所以頁面「載入完成」時 main 裡可能還是骨架。讀內容前先等骨架消失。
async function mainText(page) {
  await page.waitForSelector("main");
  await page.waitForFunction(() => !document.querySelector('main [aria-busy="true"]'), null, { timeout: 15000 });
  return page.textContent("main");
}
// 選單裡「點得到的功能」= 連結。手機底部導覽只有圖示，名稱放在 aria-label；
// 電腦版的「未開通」區塊只是灰字，不是連結，所以不會被算進來；最上面「切換工作區」那個連結也跳過。
async function navLinks(page, navSelector) {
  return page.locator(`${navSelector} a:not([href="/select"])`).evaluateAll((as) => as.map((a) => (a.getAttribute("aria-label") || a.textContent || "").replace(/\s+/g, " ").trim()));
}

async function acceptInvite(page, link, email, name, needsMfa) {
  await page.goto(link);
  await page.fill("#name", name);
  await page.fill("#password", "Test-password-123");
  await page.fill("#confirm", "Test-password-123");
  await page.click("button[type=submit]");
  if (needsMfa) {
    // 兩步驟驗證改成本人選擇（D-036）：接受邀請後直接進後台，再從「帳號安全」開啟
    await page.waitForURL(/\/(app|admin)/, { timeout: 15000 });
    const dest = new URL(page.url()).pathname;
    await page.goto(`${BASE}/account?next=${encodeURIComponent(dest)}`);
    await page.click("a:has-text('開啟兩步驟驗證')");
    await page.waitForSelector("details summary", { timeout: 15000 });
    await page.click("details summary");
    secrets[email] = (await page.textContent("details code")).trim();
    // 驗證碼是 6 個分開的格子，打完 6 碼會自動送出
    await page.click("#code");
    await page.keyboard.type(await totp(email));
    await page.waitForURL(/\/account/, { timeout: 15000 });
    check(`${name}：帳號安全頁顯示兩步驟「已開啟」`, (await page.textContent("main, body")).includes("已開啟"));
    await page.goto(`${BASE}${dest}`);
  }
  await page.waitForURL(/\/(app|admin)/, { timeout: 15000 });
}

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
const desk = { viewport: { width: 1440, height: 900 } };
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };

// ---------- 0. 平台管理員 ----------
const adminEmail = `owner-${RUN}@example.test`;
const out = execSync(`npx tsx --env-file=.env.local scripts/invite-platform-admin.ts ${adminEmail}`).toString();
const adminLink = out.match(/http\S+/)[0];
const P = await (await browser.newContext(desk)).newPage();
await acceptInvite(P, adminLink, adminEmail, "均祐（測試）", true);
check("平台管理員接受邀請並完成兩步驟驗證", P.url().endsWith("/admin"), P.url());
await P.screenshot({ path: `${SHOTS}/01-admin-empty.png` });

// ---------- 1. 建立兩家商家 ----------
async function createTenant(name, slug, industry, mods) {
  await P.goto(`${BASE}/admin/tenants/new`);
  await P.fill("#name", name); await P.fill("#slug", slug);
  await P.selectOption("#industry", industry);
  for (const m of mods) await P.click(`#m-${m}`);
  if (slug.startsWith("test-car")) await P.screenshot({ path: `${SHOTS}/02-new-tenant.png`, fullPage: true });
  await P.click("button[type=submit]:has-text('建立商家')");
  await P.waitForURL(/\/admin\/tenants\/[0-9a-f-]{36}/);
  return P.url().split("/").pop().split("?")[0];
}
const slugA = `test-car-a-${RUN}`, slugB = `test-wedding-b-${RUN}`;
const idA = await createTenant("測試汽車美容 A", slugA, "car_detailing", ["booking", "line_confirm"]);
const idB = await createTenant("測試婚紗 B", slugB, "wedding_photo", ["quote"]);
// 自訂產業
await P.goto(`${BASE}/admin/tenants/new`);
await P.fill("#name", "廣告行銷（測試）"); await P.fill("#slug", `test-ads-${RUN}`);
await P.selectOption("#industry", "other");
await P.fill("#industryCustom", "寵物美容");
await P.click("button[type=submit]:has-text('建立商家')");
await P.waitForURL(/\/admin\/tenants\/[0-9a-f-]{36}/);
check("選「其他」並填自訂產業 → 商家頁顯示自訂產業名稱", (await mainText(P)).includes("寵物美容"));
await P.goto(`${BASE}/admin/tenants/new`);
const indOpts = await P.locator("#industry option").allTextContents();
check("產業選單有「廣告行銷／社群經營」「其他（自行輸入）」", indOpts.includes("廣告行銷／社群經營") && indOpts.includes("其他（自行輸入）"), indOpts.join("、"));
await P.goto(`${BASE}/admin`);
await mainText(P);
// 電腦版是表格，每家一列，已開通功能是一個個小標籤
const rowA = (await P.locator("main table tbody tr", { hasText: "測試汽車美容 A" }).first().textContent()) ?? "";
const rowB = (await P.locator("main table tbody tr", { hasText: "測試婚紗 B" }).first().textContent()) ?? "";
check("商家清單出現兩家，各自顯示功能", rowA.includes("線上預約") && rowA.includes("LINE 確認收款") && !rowA.includes("報價試算") && rowB.includes("報價試算") && !rowB.includes("線上預約"), `${rowA.replace(/\s+/g, " ")} | ${rowB.replace(/\s+/g, " ")}`);
await P.screenshot({ path: `${SHOTS}/03-admin-list.png` });

async function invite(tenantId, email) {
  await P.goto(`${BASE}/admin/tenants/${tenantId}`);
  await P.fill("input[name=email]", email);
  await P.click("button:has-text('寄出邀請')");
  await P.waitForSelector("text=邀請信已寄到");
}
const oA = `owner-a-${RUN}@example.test`, oB = `owner-b-${RUN}@example.test`, sA = `staff-a-${RUN}@example.test`;
await invite(idA, oA); await invite(idB, oB);
await P.screenshot({ path: `${SHOTS}/04-admin-tenant-detail.png`, fullPage: true });

// ---------- 2. 老闆收信、接受邀請 ----------
const mA = await latestMailLink(oA), mB = await latestMailLink(oB);
check("A 老闆收到邀請信", mA?.link && mA.subject.includes("測試汽車美容 A"), mA?.subject);
check("B 老闆收到邀請信", mB?.link && mB.subject.includes("測試婚紗 B"), mB?.subject);
const A = await (await browser.newContext(desk)).newPage();
await acceptInvite(A, mA.link, oA, "A 老闆", true);
const B = await (await browser.newContext(phone)).newPage();
await acceptInvite(B, mB.link, oB, "B 老闆", true);
// 電腦版左側選單（nav.hidden 在電腦寬度下會顯示）。商家名稱有逐字動畫，完整名稱放在 .sr-only 給讀屏用
const navA = await navLinks(A, "nav.hidden");
const navNameA = await A.textContent("nav.hidden .ws-name .sr-only");
const lockedA = await A.locator("nav.hidden").textContent();
check("A 老闆選單有預約、LINE 收款，沒有報價", navA.includes("線上預約") && navA.includes("LINE 確認收款") && !navA.some((l) => l.includes("報價試算")) && lockedA.includes("未開通") && navNameA === "測試汽車美容 A", `${navNameA}｜${navA.join("、")}`);
await A.screenshot({ path: `${SHOTS}/05-ownerA-desktop.png` });
const navBmob = await navLinks(B, "nav.fixed");
check("B 老闆（手機）底部選單有報價，沒有預約", navBmob.includes("報價試算") && !navBmob.includes("線上預約"), navBmob.join("、"));
await B.screenshot({ path: `${SHOTS}/06-ownerB-mobile.png` });
const reuse = await (await browser.newContext(desk)).newPage();
await reuse.goto(mA.link);
check("用過的邀請連結再開一次 → 已使用或已過期", (await reuse.textContent("h1")).includes("邀請已使用或已過期"));

// ---------- 3. 員工 ----------
await A.goto(`${BASE}/app/${slugA}/staff`);
await A.fill("input[name=email]", sA); await A.click("button:has-text('寄出邀請')");
await A.waitForSelector("text=邀請信已寄到");
const mS = await latestMailLink(sA);
const S = await (await browser.newContext(phone)).newPage();
await acceptInvite(S, mS.link, sA, "A 員工", false);
const sTabs = await navLinks(S, "nav.fixed");
const sNav = sTabs.join("、") + (await (async () => { await S.goto(`${BASE}/app/${slugA}/more`); return mainText(S); })());
check("員工看不到「員工」「商家設定」", !sNav.includes("商家設定") && !/員工(?!.*身分)/.test(sNav.replace("A 員工", "")), sTabs.join("、"));
await S.screenshot({ path: `${SHOTS}/07-staff-more-mobile.png` });

await A.goto(`${BASE}/app/${slugA}/permission-test`);
await A.click("form:has(input[name=phone]) button[type=submit]");
await A.waitForSelector("[role=status]:has-text('聯絡電話')");
check("老闆執行修改電話 → 成功", (await A.textContent("[role=status]:has-text('聯絡電話')")).includes("02-0000-0001"));
await S.goto(`${BASE}/app/${slugA}/permission-test`);
await S.click("form:has(input[name=phone]) button[type=submit]");
await S.waitForSelector("[role=status]:has-text('權限')");
const deny = await S.textContent("[role=status]:has-text('權限')");
check("員工執行同一個按鈕 → 沒有權限（伺服器拒絕）", deny.includes("沒有權限") && deny.includes("商家設定管理"), deny);
await S.screenshot({ path: `${SHOTS}/08-staff-denied-mobile.png`, fullPage: true });
await A.goto(`${BASE}/app/${slugA}/settings`);
check("聯絡電話仍是 02-0000-0001", (await A.inputValue("#phone")) === "02-0000-0001");
await S.goto(`${BASE}/app/${slugA}/settings`);
await S.waitForSelector("main :text('沒有權限')", { timeout: 10000 }).catch(() => {});
check("員工打開商家設定網址 → 沒有權限", (await mainText(S)).includes("沒有權限"));

// ---------- 4. 改網址 ----------
await A.goto(`${BASE}/app/${slugB}`);
let t = await A.textContent("body");
check("A 老闆改網址成 B 的代號 → 找不到頁面", t.includes("找不到頁面或沒有權限") && !t.includes("測試婚紗 B"));
await A.goto(`${BASE}/app/${slugA}/settings/${idB}`);
t = await A.textContent("body");
check("A 老闆在設定網址換成 B 的商家編號 → 找不到頁面", t.includes("找不到頁面或沒有權限") && !t.includes("測試婚紗 B"));
await A.goto(`${BASE}/admin`);
check("A 老闆進平台後台 → 被導走", !A.url().endsWith("/admin"), A.url());

// ---------- 6. 到期 ----------
await A.goto(`${BASE}/app/${slugA}/booking`);
await A.fill("#content", "到期測試 001"); await A.click("button:has-text('新增')");
await A.waitForSelector("text=已新增");
await A.reload();
const rowBefore = (await A.locator("li:has-text('到期測試 001')").textContent()).replace(/\s+/g, " ");
await A.screenshot({ path: `${SHOTS}/09-booking-shell.png` });
async function setExpiry(date) {
  await P.goto(`${BASE}/admin/tenants/${idA}`);
  const row = P.locator("form:has(input[name=moduleKey][value=booking])");
  await row.locator("input[name=expiresOn]").fill(date);
  await row.locator("button[type=submit]").click();
  await row.locator("text=已儲存").waitFor();
  return row;
}
const d = (n) => { const x = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date())); x.setDate(x.getDate() + n); return x.toISOString().slice(0, 10); };
await setExpiry(d(-1));
await A.goto(`${BASE}/app/${slugA}/booking`);
check("到期後預約頁顯示已到期", (await mainText(A)).includes("已到期，請聯絡我們續約"));
await A.screenshot({ path: `${SHOTS}/10-expired.png` });
await A.goto(`${BASE}/app/${slugA}/permission-test`);
await A.click("form:has(input[name=module][value=booking]) button");
await A.waitForSelector("[role=status]:has-text('預約')");
check("到期後讀取預約測試資料 → 伺服器拒絕", (await A.textContent("[role=status]:has-text('預約')")).includes("功能未開通或已到期"));
await P.goto(`${BASE}/admin/tenants/${idA}`);
check("平台後台顯示保留中的測試資料 1 筆", (await P.locator("form:has(input[name=moduleKey][value=booking])").textContent()).includes("保留中的測試資料：1 筆"));
await setExpiry(d(365));
await A.goto(`${BASE}/app/${slugA}/booking`);
const rowAfter = (await A.locator("li:has-text('到期測試 001')").textContent()).replace(/\s+/g, " ");
check("續約後是同一筆資料（編號、建立時間相同）", rowAfter === rowBefore, `${rowBefore} | ${rowAfter}`);

// ---------- 7. 手機 / PWA ----------
const man = await (await fetch(`${BASE}/manifest.webmanifest`)).json();
check("PWA manifest：standalone 與圖示", man.display === "standalone" && man.icons.length >= 2);
const sw = await fetch(`${BASE}/sw.js`);
check("Service worker 可取得", sw.status === 200);
const Am = await (await browser.newContext({ ...phone, storageState: await A.context().storageState() })).newPage();
await Am.goto(`${BASE}/app/${slugA}`);
const scrollW = await Am.evaluate(() => document.documentElement.scrollWidth);
check("手機版沒有左右捲動", scrollW <= 390, `scrollWidth=${scrollW}`);
check("手機版底部導覽存在、側邊欄隱藏", await Am.locator("nav.fixed").isVisible() && !(await Am.locator("nav.hidden").isVisible()));
const tabH = await Am.locator("nav.fixed a").first().evaluate((e) => e.getBoundingClientRect().height);
check("底部按鈕高度 ≥ 44px", tabH >= 44, `${tabH}px`);
await Am.screenshot({ path: `${SHOTS}/11-ownerA-mobile-home.png` });
// 電腦改名，手機重新整理看到
await A.goto(`${BASE}/app/${slugA}/settings`);
await A.fill("#name", "測試汽車美容 A（改名）"); await A.click("button:has-text('儲存')");
await A.waitForSelector("text=已儲存");
await Am.reload();
check("電腦改名後手機重新整理看到新名稱", (await Am.textContent("body")).includes("測試汽車美容 A（改名）"));

// ---------- 8. 操作紀錄 ----------
await P.goto(`${BASE}/admin/audit`);
const audit = await mainText(P);
for (const k of ["新增商家", "寄出邀請", "接受邀請", "修改功能授權", "修改商家資料", "設定兩步驟驗證"]) check(`平台操作紀錄有「${k}」`, audit.includes(k));
check("平台操作紀錄有員工被拒絕的紀錄", audit.includes("被拒絕"));
await P.screenshot({ path: `${SHOTS}/12-admin-audit.png` });
await A.goto(`${BASE}/app/${slugA}/audit`);
const auditA = await mainText(A);
check("A 老闆只看到自己商家的紀錄", !auditA.includes("測試婚紗 B") && !auditA.includes(oB) && auditA.includes("修改功能授權"));

// 忘記密碼
const F = await (await browser.newContext(desk)).newPage();
await F.goto(`${BASE}/forgot`); await F.fill("#email", sA); await F.click("button[type=submit]");
await F.waitForSelector("text=如果這個 Email 有帳號");
const rm = await latestMailLink(sA);
check("忘記密碼信寄出", rm?.subject?.includes("重設密碼"), rm?.subject);
await F.goto(rm.link); await F.waitForURL(/reset-password/);
await F.fill("#password", "New-password-456"); await F.fill("#confirm", "New-password-456"); await F.click("button[type=submit]");
await F.waitForURL(/\/app\//);
check("用重設信設定新密碼後進入後台", F.url().includes(`/app/${slugA}`), F.url());

await browser.close();
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} passed`);
process.exit(failed.length ? 1 : 0);
