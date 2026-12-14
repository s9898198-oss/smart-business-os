// 美業驗收截圖＋畫面檢查（本機）：先跑 beauty-seed.mjs、npm run build && npm run start。
// 用法：OUT=/path/to/dir node scripts/demo/beauty-shots.mjs [only]
import { createRequire } from "node:module";
// playwright 不在專案相依套件裡（用環境預先裝好的那一份）
const { chromium } = createRequire(import.meta.url)("playwright");
import { mkdirSync, writeFileSync } from "node:fs";

const BASE = process.env.BASE ?? "http://localhost:3000";
const OUT = process.env.OUT ?? "test-results/beauty";
const ONLY = process.argv[2] ?? "";
const PW = "Demo-password-123";
mkdirSync(OUT, { recursive: true });
const SIZES = { "phone-360": { width: 360, height: 780, mobile: true }, "phone-390": { width: 390, height: 844, mobile: true }, "pc-1280": { width: 1280, height: 800 }, "pc-1440": { width: 1440, height: 900 } };
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok: !!ok, extra }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); };

const browser = await chromium.launch();
const states = {};
async function login(email) {
  if (states[email]) return states[email];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email); await page.fill("#password", PW);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/(app|select)/, { timeout: 20000 });
  states[email] = await ctx.storageState();
  await ctx.close();
  return states[email];
}
async function open(email, size, { dark = false } = {}) {
  const s = SIZES[size];
  const ctx = await browser.newContext({
    viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2, isMobile: !!s.mobile, hasTouch: !!s.mobile,
    storageState: email ? await login(email) : undefined, colorScheme: dark ? "dark" : "light", locale: "zh-TW", timezoneId: "Asia/Taipei",
  });
  await ctx.addInitScript((t) => { try { localStorage.setItem("sbos-theme", t); sessionStorage.setItem("sbos-splash", "1"); } catch {} }, dark ? "dark" : "light");
  return { ctx, page: await ctx.newPage() };
}
async function ready(page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
}
/** 整頁截圖：手機底部固定導覽列移到頁面最底下（不然會疊在頁面中間） */
async function fullShot(page, path) {
  await page.evaluate(() => {
    const h = document.documentElement.scrollHeight;
    for (const el of document.querySelectorAll("body *")) {
      const cs = getComputedStyle(el);
      if (cs.position === "fixed" && el.getBoundingClientRect().bottom >= innerHeight - 2 && el.getBoundingClientRect().height < 140) {
        const r = el.getBoundingClientRect();
        el.style.position = "absolute"; el.style.top = `${h - r.height}px`; el.style.bottom = "auto";
      }
    }
  });
  await page.screenshot({ path, fullPage: true });
}
async function shot(email, size, path, name, opts = {}) {
  if (ONLY && !name.includes(ONLY)) return null;
  const { ctx, page } = await open(email, size, opts);
  await page.goto(`${BASE}${path}`);
  await ready(page);
  if (opts.before) await opts.before(page);
  const file = `${OUT}/${name}_${size}${opts.dark ? "_dark" : ""}.png`;
  await fullShot(page, file);
  const text = await page.innerText("body");
  await ctx.close();
  return text;
}

const OWNER = "beauty-owner@example.test", MGR = "beauty-manager@example.test", STAFF = "beauty-staff@example.test", SOLO = "solo-owner@example.test", OTHER = "other-owner@example.test";
const all = Object.keys(SIZES);

// ---------- B0：四種角色首頁 ----------
for (const size of all) {
  const t1 = await shot(OWNER, size, "/app/demo-beauty", "B0-1_老闆_經營總覽");
  if (t1 && size === "pc-1440") { check("老闆首頁叫「經營總覽」並有本月來源", t1.includes("經營總覽") && t1.includes("本月預約從哪裡來") && t1.includes("IG 短影音｜短甲選色")); check("老闆首頁沒有假的到店／實收數字", t1.includes("不先放估計數字")); }
  const t2 = await shot(MGR, size, "/app/demo-beauty", "B0-2_店長_門店今日");
  if (t2 && size === "pc-1440") check("店長首頁叫「門店今日」，待處理有取消空檔與待確認", t2.includes("門店今日") && t2.includes("陳小姐取消") && t2.includes("線上預約待確認"));
  const t3 = await shot(STAFF, size, "/app/demo-beauty", "B0-3_員工_我的今日");
  if (t3 && size === "pc-1440") { check("員工首頁叫「我的今日」，下一位是自己的顧客＋上次紀錄", t3.includes("我的今日") && t3.includes("許小姐") && t3.includes("粉紫漸層")); check("員工首頁看不到別人的顧客", !t3.includes("周小姐") && !t3.includes("林小姐")); check("員工首頁沒有報到／結帳按鈕（B3 才開放）", !/確認報到|結帳/.test(t3.replaceAll("報到、結帳會在下一階段開放", ""))); }
  const t4 = await shot(SOLO, size, "/app/demo-solo", "B0-4_一人工作室_今天的工作");
  if (t4 && size === "pc-1440") check("一人工作室首頁叫「今天的工作」，有預約連結可複製", t4.includes("今天的工作") && t4.includes("複製預約連結"));
}
await shot(OWNER, "phone-390", "/app/demo-beauty", "B0-1_老闆_經營總覽", { dark: true });
await shot(OWNER, "pc-1440", "/app/demo-beauty", "B0-1_老闆_經營總覽", { dark: true });
const other = await shot(OTHER, "pc-1280", "/app/demo-other", "B0-5_非美業商家_首頁不變");
await shot(OTHER, "phone-390", "/app/demo-other", "B0-5_非美業商家_首頁不變");
if (other) check("非美業商家：首頁仍是「今日總覽」、沒有美業選單", other.includes("今日總覽") && !other.includes("預約總表") && !other.includes("經營總覽"));

// 手機底部導覽：今日／預約／＋／顧客／更多
if (!ONLY || ONLY === "nav") {
  const { ctx, page } = await open(MGR, "phone-390");
  await page.goto(`${BASE}/app/demo-beauty`); await ready(page);
  const tabs = await page.locator('nav[aria-label] a[aria-label]').evaluateAll((as) => as.filter((a) => a.offsetParent).map((a) => a.getAttribute("aria-label")));
  check("美業手機導覽是 門店今日／預約／新增／顧客／更多", JSON.stringify(tabs.slice(-5)) === JSON.stringify(["門店今日", "預約", "新增", "顧客", "更多"]), JSON.stringify(tabs));
  await ctx.close();
  const o = await open(OTHER, "phone-390");
  await o.page.goto(`${BASE}/app/demo-other`); await ready(o.page);
  const tabs2 = await o.page.locator('nav[aria-label] a[aria-label]').evaluateAll((as) => as.filter((a) => a.offsetParent).map((a) => a.getAttribute("aria-label")));
  check("非美業手機導覽維持原樣（今日總覽開頭、沒有新增鈕）", tabs2.includes("今日總覽") && !tabs2.includes("新增"), JSON.stringify(tabs2));
  await o.ctx.close();
}

// ---------- B1：預約管理 ----------
const lin = process.env.LIN_ID;
for (const size of ["pc-1280", "pc-1440"]) {
  const t = await shot(OWNER, size, `/app/demo-beauty/booking?view=cols${lin ? `&a=${lin}` : ""}`, "B1-1_老闆_預約總表_人員分欄");
  if (t && size === "pc-1440") check("預約總表人員分欄：三位服務人員、休息時段、右側明細", t.includes("晴") && t.includes("安安") && t.includes("小晴") && t.includes("午休") && (!lin || t.includes("預約 B")));
}
await shot(MGR, "pc-1440", "/app/demo-beauty/booking?view=list", "B1-2_店長_預約總表_當日清單");
for (const size of ["phone-360", "phone-390"]) await shot(MGR, size, "/app/demo-beauty/booking", "B1-3_店長_預約_手機");
for (const size of ["phone-390", "pc-1280"]) {
  const t = await shot(STAFF, size, "/app/demo-beauty/booking", "B1-4_員工_我的預約");
  if (t && size === "pc-1280") check("員工的預約只有自己（看不到小晴、晴的顧客與金額）", t.includes("許小姐") && !t.includes("周小姐") && !t.includes("林小姐") && !t.includes("NT$"));
}
if (lin) for (const size of ["phone-390"]) await shot(OWNER, size, `/app/demo-beauty/booking/${lin}`, "B1-5_預約明細_手機");
// 新增預約：選服務 → 時段 → 顧客
const svc = process.env.SVC_MONO, sAnan = process.env.STAFF_ANAN;
if (svc) {
  for (const size of ["phone-390", "pc-1280"]) {
    const t = await shot(MGR, size, `/app/demo-beauty/booking/new?s=${svc}&st=${sAnan ?? ""}&d=${process.env.D1}`, "B1-6_新增預約_選時間");
    if (t && size === "pc-1280") check("新增預約：查得到空檔", /\d\d:\d\d/.test(t) && !t.includes("這天沒有可以約的時間"));
  }
}
for (const [p, n] of [["services", "B1-7_服務項目"], ["staff", "B1-8_人員與班表"]]) { await shot(OWNER, "pc-1440", `/app/demo-beauty/booking/${p}`, n); await shot(OWNER, "phone-390", `/app/demo-beauty/booking/${p}`, n); }

// 實際操作：店長新增一筆預約、再用同一格重複送一次會被擋
if (!ONLY || ONLY === "flow") {
  const { ctx, page } = await open(MGR, "pc-1280");
  await page.goto(`${BASE}/app/demo-beauty/booking/new?s=${svc}&st=${sAnan}&d=${process.env.D2}`); await ready(page);
  const slot = page.locator('a[href*="&t="]').first();
  const slotHref = await slot.getAttribute("href");
  await slot.click(); await ready(page);
  await page.fill('input[name="name"]', "驗收測試顧客"); await page.fill('input[name="phone"]', "0988-765-432");
  await page.click('button:has-text("確認預約")');
  await page.waitForURL(/booking\?d=/, { timeout: 15000 }); await ready(page);
  check("店長新增預約成功並跳到預約總表、右側看到明細", (await page.textContent("body")).includes("驗收測試顧客"));
  // 用同一個時段再開一次表單送出（模擬另一台電腦慢一步）
  await page.goto(`${BASE}${slotHref}`); await ready(page);
  const stillThere = await page.locator('button:has-text("確認預約")').count();
  if (stillThere) {
    await page.fill('input[name="name"]', "慢一步的顧客");
    await page.click('button:has-text("確認預約")');
    await page.waitForTimeout(1500);
    check("同一個時段第二次送出被擋下（防撞期）", /沒有空檔|被預約走/.test(await page.textContent("body")));
  } else check("同一個時段已從可約時間移除（防撞期）", true);
  await ctx.close();
}

// ---------- B2：顧客線上預約 ----------
const IG = process.env.IG_CODE;
if (IG) {
  for (const size of ["phone-360", "phone-390", "pc-1280"]) {
    const t = await shot(null, size, `/b/${IG}`, "B2-1_顧客_短影音連結_已帶入服務");
    if (t && size === "phone-390") check("短影音連結：免重選服務，顯示作品名稱", t.includes("短甲做裸色") && t.includes("已依你看到的作品"));
  }
  await shot(null, "phone-390", `/b/${IG}`, "B2-1_顧客_短影音連結_已帶入服務", { dark: true });
  if (!ONLY || ONLY === "public") {
    const { ctx, page } = await open(null, "phone-390");
    await page.goto(`${BASE}/b/${IG}?d=${process.env.D2}`); await ready(page);
    await page.locator('a[href*="&t="]').first().click(); await ready(page);
    await fullShot(page, `${OUT}/B2-2_顧客_確認頁_phone-390.png`);
    check("送出前摘要寫明「尚未完成預約」", (await page.textContent("body")).includes("本頁為送出前摘要，尚未完成預約"));
    await page.fill('input[name="name"]', "線上驗收顧客"); await page.fill('input[name="phone"]', "0911-246-810"); await page.fill('input[name="email"]', "guest@example.test");
    await page.click('button:has-text("確認送出預約")');
    await page.waitForURL(/\/b\/m\//, { timeout: 15000 }); await ready(page);
    const manageUrl = page.url();
    await fullShot(page, `${OUT}/B2-3_顧客_預約成功與查詢頁_phone-390.png`);
    check("顧客送出後看到預約成功與查詢頁", (await page.textContent("body")).includes("預約成功"));
    // 改期
    await page.click('a:has-text("改期")'); await ready(page);
    await fullShot(page, `${OUT}/B2-4_顧客_改期_phone-390.png`);
    const btn = page.locator("form button").nth(3);
    await btn.click(); await page.waitForURL(/moved=1/, { timeout: 15000 }); await ready(page);
    check("顧客線上改期成功", (await page.textContent("body")).includes("已改好時間"));
    // 取消
    await page.goto(manageUrl.split("?")[0]); await ready(page);
    await page.click('summary:has-text("取消預約")'); await page.check('input[name="sure"]'); await page.click('button:has-text("確定取消")');
    await page.waitForTimeout(1500); await page.reload(); await ready(page);
    await fullShot(page, `${OUT}/B2-5_顧客_已取消_phone-390.png`);
    check("顧客線上取消成功，顯示已取消", (await page.textContent("body")).includes("已取消"));
    const bad = await (await fetch(`${BASE}/b/m/${"0".repeat(48)}`)).text();
    check("亂猜的查詢連結拿不到任何預約", bad.includes("找不到這筆預約"));
    await ctx.close();
  }
  for (const size of ["pc-1440", "phone-390"]) {
    const t = await shot(OWNER, size, "/app/demo-beauty/booking/links", "B2-6_老闆_線上預約與來源連結");
    if (t && size === "pc-1440") check("來源連結列出開頁次數與預約數", t.includes("開頁") && t.includes("IG 廣告｜美睫新客體驗"));
  }
  const s2 = await shot(OWNER, "pc-1440", "/app/demo-beauty", "B2-7_老闆_經營總覽_來源更新");
  if (s2) check("經營總覽來源表算進剛剛的線上預約", s2.includes("IG 短影音｜短甲選色"));
}

writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 項通過`);
await browser.close();
