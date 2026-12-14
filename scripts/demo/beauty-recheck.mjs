// 美業 B0～B2 正式站驗收（12/14）退回的三個問題：本機複驗＋截圖。
// 先跑 beauty-seed.mjs、npm run build && npm run start；只連本機資料庫。
// 用法：OUT=/path/to/dir node scripts/demo/beauty-recheck.mjs
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright"); // 用環境預先裝好的那一份
const { createClient } = require("@supabase/supabase-js");

const BASE = process.env.BASE ?? "http://localhost:3000";
const DB = process.env.DB_URL ?? "postgresql://postgres:postgres@127.0.0.1:54322/postgres";
if (!/@(127\.0\.0\.1|localhost):/.test(DB) || !/localhost|127\.0\.0\.1/.test(BASE)) throw new Error("只能對本機跑");
const OUT = process.env.OUT ?? "test-results/beauty-recheck";
const PW = "Demo-password-123";
mkdirSync(OUT, { recursive: true });
const SIZES = { "phone-360": { width: 360, height: 780, mobile: true }, "phone-390": { width: 390, height: 844, mobile: true }, "pc-1280": { width: 1280, height: 800 }, "pc-1440": { width: 1440, height: 900 } };
const results = [];
const check = (group, name, ok, extra = "") => { results.push({ group, name, ok: !!ok, extra }); console.log(`${ok ? "PASS" : "FAIL"}  [${group}] ${name}${extra ? "  " + extra : ""}`); };
const sql = (q) => execFileSync("psql", [DB, "-Atc", q], { encoding: "utf8" }).trim();

const browser = await chromium.launch();
const states = {};
async function login(email) {
  if (states[email]) return states[email];
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email); await page.fill("#password", PW);
  await page.click("button[type=submit]");
  await page.waitForURL(/\/(app|select)/, { timeout: 20000 });
  states[email] = await ctx.storageState();
  await ctx.close();
  return states[email];
}
async function open(email, size) {
  const s = SIZES[size];
  const ctx = await browser.newContext({
    viewport: { width: s.width, height: s.height }, deviceScaleFactor: 2, isMobile: !!s.mobile, hasTouch: !!s.mobile,
    storageState: email ? await login(email) : undefined, locale: "zh-TW", timezoneId: "Asia/Taipei",
  });
  await ctx.addInitScript(() => { try { localStorage.setItem("sbos-theme", "light"); sessionStorage.setItem("sbos-splash", "1"); } catch {} });
  return { ctx, page: await ctx.newPage() };
}
async function ready(page) {
  await page.waitForLoadState("networkidle").catch(() => {});
  await page.waitForFunction(() => !document.querySelector('[aria-busy="true"]'), null, { timeout: 15000 }).catch(() => {});
  await page.waitForTimeout(300);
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
const body = (page) => page.innerText("body");
/** 取消提示區：只看 header 後面那一段提示文字 */
const NOTICES = ["預約成功", "已送出預約", "已改好時間", "已取消預約", "這筆預約已取消"];
const shown = (t) => NOTICES.filter((n) => t.includes(n));

// ======================================================================
// 一、顧客取消：建立後直接取消／改期後取消／取消後重新整理
// ======================================================================
const LINK = sql("select l.code from booking_links l join tenants t on t.id=l.tenant_id where t.slug='demo-solo' and l.status='active' order by l.created_at limit 1");
const SVC = sql("select s.id from booking_services s join tenants t on t.id=s.tenant_id where t.slug='demo-solo' and s.name='手部單色'");
const SEED_DAY = process.env.SEED_DAY ?? new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10); // 跑種子資料時用的日期
const plus = (n) => { const d = new Date(Date.now() + 8 * 3600e3 + n * 86400e3); return d.toISOString().slice(0, 10); };
async function slotTimes(page, day) {
  await page.goto(`${BASE}/b/${LINK}?s=${SVC}&d=${day}`); await ready(page);
  return page.locator('a[href*="&t="]').evaluateAll((as) => as.map((a) => new URL(a.href).searchParams.get("t")));
}
const { ctx: pub, page } = await open(null, "phone-390");
let DAY = "";
for (let i = 2; i < 12 && !DAY; i++) { const t = await slotTimes(page, plus(i)); if (t.length >= 4) DAY = plus(i); }
if (!DAY) throw new Error("找不到有空檔的日子，請先跑 beauty-seed.mjs");
console.log(`預約連結 ${LINK}，測試日 ${DAY}`);

// 每次用不同電話（同一支電話一天線上預約太多次會被擋，這是正常的防濫用）
const phone = () => `09${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
async function book(name, phone) {
  const before = await slotTimes(page, DAY);
  const t = before[0];
  await page.locator(`a[href*="t=${encodeURIComponent(t)}"]`).first().click(); await ready(page);
  await page.fill('input[name="name"]', name); await page.fill('input[name="phone"]', phone);
  await page.click('button:has-text("確認送出預約")');
  await page.waitForURL(/\/b\/m\/[0-9a-f]{48}\?new=1/, { timeout: 15000 }).catch(async (e) => {
    await fullShot(page, `${OUT}/error_book.png`);
    console.log("送出預約後沒有跳到查詢頁：", page.url(), (await body(page)).slice(0, 600));
    throw e;
  });
  await ready(page);
  const url = page.url();
  const code = (await body(page)).match(/我的預約・(\S+)/)?.[1] ?? "";
  return { t, url, token: url.split("/b/m/")[1].split("?")[0], code };
}
async function cancelHere() {
  await page.click('summary:has-text("取消預約")'); await page.check('input[name="sure"]'); await page.click('button:has-text("確定取消")');
  await page.waitForURL(/cancelled=1/, { timeout: 15000 }); await ready(page);
}
const apptId = (code) => sql(`select a.id from appointments a join tenants t on t.id=a.tenant_id where t.slug='demo-solo' and a.code='${code}'`);
const events = (id) => sql(`select string_agg(kind, ',' order by id) from appointment_events where appointment_id='${id}'`);

// A. 建立後直接取消
{
  const g = "A 建立後直接取消";
  const b = await book("取消驗收A", phone());
  check(g, "送出後顯示預約已送出（這家店線上預約要店家確認）", /預約成功|已送出預約/.test(await body(page)));
  check(g, "這個時段從可約清單移除", !(await slotTimes(page, DAY)).includes(b.t));
  await page.goto(b.url); await ready(page);
  await cancelHere();
  let t = await body(page);
  await fullShot(page, `${OUT}/1A_建立後直接取消_phone-390.png`);
  check(g, "取消後只顯示取消結果", JSON.stringify(shown(t)) === JSON.stringify(["已取消預約"]), JSON.stringify(shown(t)));
  check(g, "狀態顯示「已取消」，改期／取消按鈕收起來", t.includes("已取消") && !t.includes("改期\n") && !(await page.locator('summary:has-text("取消預約")').count()));
  await page.reload(); await ready(page); t = await body(page);
  check(g, "重新整理後一樣只有取消結果", JSON.stringify(shown(t)) === JSON.stringify(["已取消預約"]), JSON.stringify(shown(t)));
  await page.goto(b.url); await ready(page); t = await body(page); // 瀏覽器上一頁回到 ?new=1
  check(g, "回到建立時的網址（?new=1）也只顯示已取消", JSON.stringify(shown(t)) === JSON.stringify(["這筆預約已取消"]), JSON.stringify(shown(t)));
  check(g, "原本的時段釋出，可以再約", (await slotTimes(page, DAY)).includes(b.t));
  const id = apptId(b.code);
  check(g, "店家端保留這筆預約與異動紀錄（建立→取消）", events(id) === "created,cancelled" && sql(`select status from appointments where id='${id}'`) === "cancelled", events(id));
  results.A = { code: b.code, id };
}

// B. 改期後取消（12/14 驗收看到「已改好時間」的情境：停在改期成功頁直接取消）
{
  const g = "B 改期後取消";
  const b = await book("取消驗收B", phone());
  await page.click('a:has-text("改期")'); await ready(page);
  await page.goto(`${b.url.split("?")[0]}?move=1&d=${DAY}`); await ready(page);
  const btns = page.locator("section form button");
  const labels = await btns.allInnerTexts();
  const cur = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(b.t));
  // 改到跟原時段不重疊的時間（服務 90 分＋整理 15 分），才看得出原時段有沒有釋出
  const mins = (x) => Number(x.slice(0, 2)) * 60 + Number(x.slice(3, 5));
  const idx = labels.findIndex((x) => Math.abs(mins(x.trim()) - mins(cur)) >= 120);
  const newLabel = labels[idx].trim();
  await btns.nth(idx).click();
  await page.waitForURL(/moved=1/, { timeout: 15000 }); await ready(page);
  let t = await body(page);
  check(g, "改期成功提示", t.includes("已改好時間"), `${cur} → ${newLabel}`);
  const free = await slotTimes(page, DAY);
  check(g, "改期後原時段釋出", free.includes(b.t));
  await page.goto(`${b.url.split("?")[0]}?moved=1`); await ready(page); // 停在改期成功頁
  await cancelHere();
  t = await body(page);
  await fullShot(page, `${OUT}/1B_改期後取消_phone-390.png`);
  check(g, "取消後不再出現「已改好時間」，只顯示取消結果", JSON.stringify(shown(t)) === JSON.stringify(["已取消預約"]), JSON.stringify(shown(t)));
  await page.reload(); await ready(page); t = await body(page);
  check(g, "重新整理後一樣", JSON.stringify(shown(t)) === JSON.stringify(["已取消預約"]), JSON.stringify(shown(t)));
  await page.goto(`${b.url.split("?")[0]}?moved=1`); await ready(page); t = await body(page);
  await fullShot(page, `${OUT}/1C_取消後回到改期成功網址_phone-390.png`);
  check(g, "回到改期成功的網址（?moved=1）也只顯示已取消", JSON.stringify(shown(t)) === JSON.stringify(["這筆預約已取消"]), JSON.stringify(shown(t)));
  const after = await slotTimes(page, DAY);
  const id = apptId(b.code);
  const newStart = sql(`select to_char(starts_at at time zone 'Asia/Taipei','HH24:MI') from appointments where id='${id}'`);
  check(g, "改期後的新時段也釋出", after.some((x) => new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(x)) === newStart), newStart);
  check(g, "店家端保留完整異動紀錄（建立→改期→取消）", events(id) === "created,rescheduled,cancelled", events(id));
  results.B = { code: b.code, id };
}
await pub.close();

// 店家端畫面：一人工作室老闆看這筆預約明細（含異動紀錄）
for (const size of ["phone-390", "pc-1280"]) {
  const { ctx, page: p } = await open("solo-owner@example.test", size);
  await p.goto(`${BASE}/app/demo-solo/booking/${results.B.id}`); await ready(p);
  const t = await body(p);
  await fullShot(p, `${OUT}/1D_店家端_預約明細與異動紀錄_${size}.png`);
  if (size === "pc-1280") check("B 改期後取消", "店家明細看得到 建立／改期／取消 三筆紀錄", t.includes("紀錄") && /建立預約|線上預約/.test(t) && t.includes("改期") && t.includes("取消"));
  await ctx.close();
}

// ======================================================================
// 二、首頁：一人工作室 vs 多人門市老闆，一般員工拿不到經營數字
// ======================================================================
const soloMonth = Number(sql(`select count(*) from appointments a join tenants t on t.id=a.tenant_id where t.slug='demo-solo' and a.starts_at >= date_trunc('month', now() at time zone 'Asia/Taipei') at time zone 'Asia/Taipei' and a.starts_at < (date_trunc('month', now() at time zone 'Asia/Taipei') + interval '1 month') at time zone 'Asia/Taipei'`));
for (const size of Object.keys(SIZES)) {
  for (const [who, email, slug, name] of [
    ["一人工作室老闆", "solo-owner@example.test", "demo-solo", "2A_一人工作室老闆_今天的工作"],
    ["多人門市老闆", "beauty-owner@example.test", "demo-beauty", "2B_多人門市老闆_經營總覽"],
    ["一般員工", "beauty-staff@example.test", "demo-beauty", "2C_一般員工_我的今日"],
  ]) {
    const { ctx, page: p } = await open(email, size);
    await p.goto(`${BASE}/app/${slug}`); await ready(p);
    const t = await body(p);
    await fullShot(p, `${OUT}/${name}_${size}.png`);
    if (size === "pc-1440") {
      if (who === "一人工作室老闆") {
        check("首頁", "一人工作室老闆：首頁有「本月預約從哪裡來」與明細連結", t.includes("今天的工作") && t.includes("本月預約從哪裡來") && t.includes("看各連結明細"));
        const m = t.match(/本月 (\d+) 筆預約/);
        check("首頁", "一人工作室：本月筆數與資料庫一致", m && Number(m[1]) === soloMonth, `畫面 ${m?.[1]}／資料庫 ${soloMonth}`);
      }
      if (who === "多人門市老闆") check("首頁", "多人門市老闆：經營總覽仍有本月來源表", t.includes("經營總覽") && t.includes("本月預約從哪裡來") && t.includes("IG 短影音｜短甲選色"));
      if (who === "一般員工") check("首頁", "一般員工：沒有來源統計、沒有金額", t.includes("我的今日") && !t.includes("本月預約從哪裡來") && !t.includes("NT$") && !t.includes("營收") && !t.includes("新客"));
    }
    await ctx.close();
  }
}

// ======================================================================
// 三、非美業舊店：「未開通」清單維持原本的「線上預約」一項
// ======================================================================
{
  const { ctx, page: p } = await open("other-owner@example.test", "pc-1280");
  await p.goto(`${BASE}/app/demo-other`); await ready(p);
  const locked = await p.evaluate(() => {
    const cap = [...document.querySelectorAll("span.label-caps")].find((s) => s.textContent?.trim() === "未開通");
    return cap ? [...cap.parentElement.children].slice(1).map((e) => e.textContent?.trim() ?? "") : null;
  });
  await fullShot(p, `${OUT}/3A_非美業老闆_電腦側欄未開通_pc-1280.png`);
  check("未開通選單", "電腦側欄：有「線上預約」，沒有「預約管理」「線上預約頁」", !!locked && locked.includes("線上預約") && !locked.some((x) => x.includes("預約管理") || x.includes("線上預約頁")), JSON.stringify(locked));
  await ctx.close();
}
for (const size of ["phone-360", "phone-390"]) {
  const { ctx, page: p } = await open("other-owner@example.test", size);
  await p.goto(`${BASE}/app/demo-other/more`); await ready(p);
  const t = await body(p);
  await fullShot(p, `${OUT}/3B_非美業老闆_手機更多_${size}.png`);
  if (size === "phone-390") check("未開通選單", "手機「更多」：未開通列出「線上預約」，沒有新名稱", t.includes("線上預約") && !t.includes("預約管理") && !t.includes("線上預約頁"));
  await ctx.close();
}
const ents = sql("select string_agg(e.module_key||':'||e.status, ',' order by e.module_key) from tenant_entitlements e join tenants t on t.id=e.tenant_id where t.slug='demo-other'");
check("未開通選單", "非美業商家授權沒有變動", ents === "crm:active,order:active", ents);
{
  // 美業老闆的選單照舊（預約管理、線上預約頁都開通，不受影響）
  const { ctx, page: p } = await open("beauty-owner@example.test", "pc-1280");
  await p.goto(`${BASE}/app/demo-beauty`); await ready(p);
  const locked = await p.evaluate(() => {
    const cap = [...document.querySelectorAll("span.label-caps")].find((s) => s.textContent?.trim() === "未開通");
    return cap ? [...cap.parentElement.children].slice(1).map((e) => e.textContent?.trim() ?? "") : [];
  });
  check("未開通選單", "美業老闆：預約已開通，未開通清單不會出現預約相關項目", !locked.some((x) => x.includes("預約")), `未開通 ${JSON.stringify(locked)}`);
  await ctx.close();
}

// ======================================================================
// 四、獨立員工帳號：只看自己的預約、看不到金額
// ======================================================================
{
  const g = "員工帳號";
  const env = Object.fromEntries(require("node:fs").readFileSync(".env.local", "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  const sb = createClient(env.NEXT_PUBLIC_SUPABASE_URL, env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await sb.auth.signInWithPassword({ email: "beauty-staff@example.test", password: PW });
  const tid = sql("select id from tenants where slug='demo-beauty'");
  const mine = sql(`select s.id from staff_members s join auth.users u on u.id=s.user_id where u.email='beauty-staff@example.test'`);
  const { data: rows, error } = await sb.from("appointments").select("id, staff_id").eq("tenant_id", tid);
  const total = Number(sql(`select count(*) from appointments where tenant_id='${tid}'`));
  check(g, "資料庫層：員工只讀得到自己的預約", !error && rows.length > 0 && rows.every((r) => r.staff_id === mine), `讀到 ${rows?.length}／全店 ${total}`);
  const { error: e2 } = await sb.from("appointments").select("id, total_amount").eq("tenant_id", tid).limit(1);
  check(g, "資料庫層：員工讀不到預約金額欄位", !!e2, e2?.message ?? "沒有被擋");
  const other = sql(`select a.id from appointments a where a.tenant_id='${tid}' and a.staff_id <> '${mine}' limit 1`);
  for (const size of ["phone-390", "pc-1280"]) {
    const { ctx, page: p } = await open("beauty-staff@example.test", size);
    await p.goto(`${BASE}/app/demo-beauty/booking?d=${SEED_DAY}`); await ready(p);
    let t = await body(p);
    await fullShot(p, `${OUT}/4A_員工_我的預約_${size}.png`);
    if (size === "pc-1280") check(g, "預約頁只有自己的顧客、沒有金額", t.includes("許小姐") && !t.includes("周小姐") && !t.includes("林小姐") && !t.includes("NT$"));
    const res = await p.goto(`${BASE}/app/demo-beauty/booking/${other}`); await ready(p);
    t = await body(p);
    if (size === "pc-1280") check(g, "打開別人的預約網址看不到內容", res.status() === 404 || /找不到|沒有權限/.test(t), `HTTP ${res.status()}`);
    await p.goto(`${BASE}/app/demo-beauty/booking/links`); await ready(p);
    t = await body(p);
    await fullShot(p, `${OUT}/4B_員工_來源連結頁被擋_${size}.png`);
    if (size === "pc-1280") check(g, "來源連結與預約統計頁打不開", !t.includes("開頁") && !t.includes("IG 廣告｜美睫新客體驗"));
    await ctx.close();
  }
}

writeFileSync(`${OUT}/results.json`, JSON.stringify(results, null, 2));
console.log(`\n${results.filter((r) => r.ok).length}/${results.length} 項通過`);
await browser.close();
