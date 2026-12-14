// F2 驗收截圖＋畫面檢查（本機）：先跑 beauty-seed.mjs、npm run build && npm run start。
// 用法：OUT=/path/to/dir node scripts/demo/f2-shots.mjs　（OLD=1：只拍「修正前後對照」的頁面，F1 版程式也能跑）
// 會在本機建一個平台管理員帳號（看總後台 360 寬）、替美業示範店開通「報價與案件」（看共用頁面稱呼）。
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
const { createClient } = require("@supabase/supabase-js");
const { generateSync } = require("otplib");
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";

const env = Object.fromEntries(readFileSync(new URL("../../.env.local", import.meta.url), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
if (!/127\.0\.0\.1|localhost/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) throw new Error("只能對本機 Supabase 執行");
const BASE = "http://localhost:3000", OUT = process.env.OUT, OLD = !!process.env.OLD, PW = "Demo-password-123";
mkdirSync(OUT, { recursive: true });
const admin = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const SIZES = { "phone-360": { width: 360, height: 780, mobile: true }, "phone-390": { width: 390, height: 844, mobile: true }, "pc-1280": { width: 1280, height: 800 }, "pc-1440": { width: 1440, height: 900 } };
const results = [];
const check = (name, ok, extra = "") => { results.push({ name, ok: !!ok, extra }); console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); };
const browser = await chromium.launch();
const states = {};
async function login(email, totp) {
  if (states[email]) return states[email];
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email); await page.fill("#password", PW);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/(app|select|mfa|admin)/, { timeout: 20000 });
  if (totp && /mfa/.test(page.url())) { await page.waitForSelector("#code"); await page.click("#code"); await page.keyboard.type(generateSync({ secret: totp })); await page.waitForURL(/\/(admin|select)/, { timeout: 20000 }); }
  states[email] = await ctx.storageState();
  await ctx.close();
  return states[email];
}
/** fresh=true：重新登入一次＝另一台裝置（沒有這台的瀏覽器資料） */
async function open(email, size, { fresh = false, totp } = {}) {
  const s = SIZES[size];
  if (fresh) delete states[email];
  const ctx = await browser.newContext({
    viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2, isMobile: !!s.mobile, hasTouch: !!s.mobile,
    storageState: await login(email, totp), locale: "zh-TW", timezoneId: "Asia/Taipei",
  });
  await ctx.addInitScript(() => { try { localStorage.setItem("sbos-theme", "light"); sessionStorage.setItem("sbos-splash", "1"); } catch {} });
  return { ctx, page: await ctx.newPage() };
}
async function ready(page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(400);
}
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
async function shot(email, size, path, name, o = {}) {
  const { ctx, page } = await open(email, size, o);
  await page.goto(`${BASE}${path}`); await ready(page);
  await fullShot(page, `${OUT}/${name}_${size}.png`);
  const text = await page.innerText("body");
  await ctx.close();
  return text;
}
const OWNER = "beauty-owner@example.test", MGR = "beauty-manager@example.test", STAFF = "beauty-staff@example.test", OTHER = "other-owner@example.test";
const id = async (slug) => (await admin.from("tenants").select("id").eq("slug", slug).single()).data.id;
const beauty = await id("demo-beauty");

// ---------- 1. 員工打開來源統計頁：提示改成「沒有權限」，不出現加購說明 ----------
for (const size of ["phone-390", "pc-1280"]) {
  const t = await shot(STAFF, size, "/app/demo-beauty/booking/links", "F2-1_員工_來源統計頁提示");
  if (size === "phone-390") check("員工進來源統計頁：顯示「你的角色沒有查看來源統計的權限」，不出現「尚未開通」加購說明", t.includes("你的角色沒有查看來源統計的權限") && t.includes("請聯絡店長或老闆") && !t.includes("尚未開通"));
}

// ---------- 2. 手機浮動返回鍵：往下讀內容時收起、往回滑才出現，而且縮成小圓鈕 ----------
async function coveredBy(page) {
  return page.evaluate(() => {
    const b = Array.from(document.querySelectorAll("a[data-back]")).find((a) => getComputedStyle(a).position === "fixed" && getComputedStyle(a).opacity !== "0");
    if (!b) return { visible: false, width: 0, covered: [] };
    const r = b.getBoundingClientRect(); const out = [];
    // 捲到最上面那條商家名稱列底下的內容本來就看不到，不算被返回鍵蓋到
    const bar = Array.from(document.querySelectorAll("div")).find((d) => getComputedStyle(d).position === "sticky" && d.getBoundingClientRect().top <= 0 && d.offsetHeight > 40);
    const barBottom = bar ? bar.getBoundingClientRect().bottom : 0;
    for (const el of document.querySelectorAll("main *")) {
      if (el.closest("[data-back]") || el.children.length) continue;
      const q = el.getBoundingClientRect(); const txt = el.textContent.trim();
      // 只算看得到的部分（商家名稱列下面）跟返回鍵重疊的
      if (txt && Math.max(q.top, r.top, barBottom) < Math.min(q.bottom, r.bottom) && q.right > r.left && q.left < r.right) out.push(txt.slice(0, 20));
    }
    return { visible: true, width: Math.round(r.width), top: Math.round(r.top), bottom: Math.round(r.bottom), barBottom: Math.round(barBottom), covered: out };
  });
}
for (const size of ["phone-390", "phone-360"]) {
  const { ctx, page } = await open(OWNER, size);
  await page.goto(`${BASE}/app/demo-beauty/booking/staff`); await ready(page);
  // 往下讀：每捲一段記一次返回鍵蓋到哪些字
  const covered = new Set(); let last = null;
  for (let y = 200; y <= 1400; y += 100) {
    await page.evaluate((v) => window.scrollTo(0, v), y); await page.waitForTimeout(250);
    last = await coveredBy(page); for (const c of last.covered) covered.add(c);
    if (y === 700) await page.screenshot({ path: `${OUT}/F2-2_返回鍵_往下讀_${size}.png` });
  }
  console.log(`  ${size} 往下讀：${last.visible ? `浮動返回鍵在（寬 ${last.width}、上緣 ${last.top}、下緣 ${last.bottom}，商家名稱列下緣 ${last.barBottom}）` : "沒有浮動返回鍵"}，一路蓋到：${[...covered].join("｜") || "無"}`);
  if (!OLD) check(`手機 ${size}：浮動返回鍵縮成 44px 小圓鈕、放在最上面的商家名稱列裡，往下讀一路沒有蓋到任何內容文字`, last.visible && last.width <= 46 && last.bottom <= last.barBottom && covered.size === 0, `寬 ${last.width}`);
  else check(`（F1 版）手機 ${size}：往下讀時浮動返回鍵`, true, last.visible ? `寬 ${last.width}，一路蓋到：${[...covered].join("｜") || "無"}` : "沒出現");
  await ctx.close();
}
{
  const { ctx, page } = await open(OWNER, "pc-1440");
  await page.goto(`${BASE}/app/demo-beauty/booking/staff`); await ready(page);
  await page.evaluate(() => window.scrollTo(0, 900)); await page.waitForTimeout(500);
  const d = await coveredBy(page);
  if (!OLD) check("電腦：往下捲時浮動返回鍵照舊出現、有完整文字", d.visible && d.width > 100, `寬 ${d.width}`);
  await page.screenshot({ path: `${OUT}/F2-2_返回鍵_電腦_pc-1440.png` });
  await ctx.close();
}

// ---------- 3. 360 寬：總後台「功能授權」標題不再擠成直排 ----------
{
  const email = "platform-demo@example.test";
  const { data: list } = await admin.auth.admin.listUsers({ perPage: 1000 });
  const old = list.users.find((u) => u.email === email); if (old) await admin.auth.admin.deleteUser(old.id);
  const { data: u } = await admin.auth.admin.createUser({ email, password: PW, email_confirm: true });
  await admin.from("platform_staff").insert({ user_id: u.user.id, platform_role: "owner" });
  const c = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await c.auth.signInWithPassword({ email, password: PW });
  const { data: f } = await c.auth.mfa.enroll({ factorType: "totp", friendlyName: "demo" });
  await c.auth.mfa.challengeAndVerify({ factorId: f.id, code: generateSync({ secret: f.totp.secret }) });
  for (const size of ["phone-360", "phone-390"]) {
    const { ctx, page } = await open(email, size, { totp: f.totp.secret });
    await page.goto(`${BASE}/admin/tenants/${beauty}`); await ready(page);
    const h = page.locator("h2", { hasText: "功能授權" }).first();
    await h.scrollIntoViewIfNeeded(); await page.evaluate(() => window.scrollBy(0, -100)); await page.waitForTimeout(400);
    const box = await h.boundingBox();
    await page.screenshot({ path: `${OUT}/F2-3_總後台_功能授權標題_${size}.png` });
    check(`${OLD ? "（F1 版）" : ""}${size}：「功能授權」標題一行（高 ${Math.round(box?.height ?? 0)}px、寬 ${Math.round(box?.width ?? 0)}px）`, OLD || (box && box.height < 30 && box.width > 50));
    await ctx.close();
  }
}

// ---------- 4. 美業共用頁面叫「顧客」；非美業維持「客戶」 ----------
// 本機示範店開通「報價與案件」（正式站不動）
if (!(await admin.from("tenant_entitlements").select("id").eq("tenant_id", beauty).eq("module_key", "order")).data.length)
  await admin.from("tenant_entitlements").insert({ tenant_id: beauty, module_key: "order", status: "active", starts_on: "2026-01-01", note: "本機驗收" }).then((r) => r.error && console.log("order 開通", r.error.message));
for (const size of ["phone-390", "pc-1280"]) {
  const t1 = await shot(OWNER, size, "/app/demo-beauty/order?tab=quotes", "F2-4_美業_報價與案件_顧客");
  const t2 = await shot(OWNER, size, "/app/demo-beauty/crm", "F2-4_美業_顧客名單");
  if (size === "pc-1280") {
    check(`${OLD ? "（F1 版）" : ""}美業「報價與案件」用「顧客」`, OLD || (t1.includes("選擇顧客") && t1.includes("新顧客") && !/選擇客戶|新客戶/.test(t1)), (t1.match(/[^\n]{0,8}客戶[^\n]{0,8}/g) ?? []).slice(0, 4).join("｜"));
    check(`${OLD ? "（F1 版）" : ""}美業「顧客」名單頁用「顧客」`, OLD || (t2.includes("顧客名單") && !t2.includes("客戶名單")), (t2.match(/[^\n]{0,8}客戶[^\n]{0,8}/g) ?? []).slice(0, 4).join("｜"));
  }
  const t3 = await shot(OTHER, size, "/app/demo-other/crm", "F2-4_非美業_客戶名單不變");
  if (size === "pc-1280") check("非美業客戶頁維持「客戶」", t3.includes("客戶名單") && !t3.includes("顧客"));
}

if (!OLD) {
  // ---------- 5. 切換成我的工作（老闆自己也是服務人員「晴」）＋換裝置還在 ----------
  await admin.from("user_preferences").delete().in("key", ["home_view", "booking_view"]);
  {
    const { ctx, page } = await open(OWNER, "pc-1440");
    await page.goto(`${BASE}/app/demo-beauty`); await ready(page);
    const t0 = await page.innerText("main");
    check("老闆首頁有「經營總覽／我的工作」切換", t0.includes("我的工作") && t0.includes("經營總覽"));
    await page.click('button[value="mine"]'); await ready(page);
    const t1 = await page.innerText("main");
    check("切到我的工作：標題「我的今日」，只看晴的預約（看不到安安、小晴的顧客）", t1.includes("我的今日") && t1.includes("林小姐") && !t1.includes("許小姐") && !t1.includes("周小姐") && !t1.includes("本月預約從哪裡來"));
    await fullShot(page, `${OUT}/F2-5_老闆_我的工作_pc-1440.png`);
    await ctx.close();
  }
  for (const size of ["phone-390", "phone-360", "pc-1280"]) {
    const t = await shot(OWNER, size, "/app/demo-beauty", "F2-5_老闆_我的工作", { fresh: true });
    if (size === "phone-390") check("換一台裝置重新登入：首頁仍是「我的工作」（偏好存在帳號上）", t.includes("我的今日") && !t.includes("本月預約從哪裡來"));
  }
  {
    const { ctx, page } = await open(OWNER, "phone-390", { fresh: true });
    await page.goto(`${BASE}/app/demo-beauty`); await ready(page);
    await page.click('button[value="shop"]'); await ready(page);
    const t = await page.innerText("main");
    check("切回經營總覽", t.includes("本月預約從哪裡來") && !t.includes("我的今日"));
    await ctx.close();
  }
  const tm = await shot(MGR, "pc-1280", "/app/demo-beauty", "F2-5_店長_沒有綁服務人員");
  check("店長沒有綁定服務人員：不出現切換（畫面跟 F1 一樣）", tm.includes("門店今日") && !tm.includes("我的工作"));

  // ---------- 6. 預約總表檢視記在帳號上 ----------
  {
    const { ctx, page } = await open(OWNER, "pc-1440");
    await page.goto(`${BASE}/app/demo-beauty/booking`); await ready(page);
    await page.click('a:has-text("當日清單")'); await ready(page); await page.waitForTimeout(800);
    await ctx.close();
    const { data } = await admin.from("user_preferences").select("value").eq("key", "booking_view");
    check("按「當日清單」後，選擇存到帳號上", JSON.stringify(data) === JSON.stringify([{ value: "list" }]), JSON.stringify(data));
  }
  {
    const { ctx, page } = await open(OWNER, "pc-1440", { fresh: true });
    await page.goto(`${BASE}/app/demo-beauty/booking`); await ready(page);
    const cur = await page.locator('a[aria-current="page"]', { hasText: /當日清單|人員分欄/ }).first().innerText();
    check("換一台裝置打開預約總表（網址沒指定）：直接是當日清單", cur.includes("當日清單"), cur);
    await fullShot(page, `${OUT}/F2-6_換裝置_預約總表當日清單_pc-1440.png`);
    await page.click('a:has-text("人員分欄")'); await ready(page); await page.waitForTimeout(800);
    await ctx.close();
  }
  {
    // 以前存在這台瀏覽器的設定：帳號上已有記錄時以帳號為準，舊的設定清掉
    const { ctx, page } = await open(OWNER, "pc-1440");
    await page.goto(`${BASE}/app/demo-beauty/booking`); await ready(page);
    const k = await page.evaluate(() => Object.keys(localStorage).filter((x) => x.startsWith("bos:booking-view")));
    check("帳號上有記錄後，這台瀏覽器的舊設定清掉", k.length === 0, JSON.stringify(k));
    await ctx.close();
  }

  // ---------- 7. 改名：智慧接待 ----------
  const tn = await shot(OWNER, "pc-1440", "/app/demo-beauty", "F2-7_老闆_未開通清單_智慧接待");
  check("選單「未開通」清單顯示「智慧接待」，不再出現「商家客服」", tn.includes("智慧接待") && !tn.includes("商家客服"));
}

writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 通過`);
await browser.close();
