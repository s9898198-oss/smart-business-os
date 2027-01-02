// 返回鍵檢查（本機，業主 12/15：手機分段慢慢往下滑時返回鍵會消失）：先跑 beauty-seed.mjs、npm run build && npm run start。
// 用法：OUT=/path/to/dir node scripts/demo/back-scroll-check.mjs（OUT 可省略，不截圖）
// 用手指拖曳的方式「分段慢慢往下滑」→ 每段停下來都要看得到返回鍵（標題旁的或浮動的）、手機浮動返回鍵不遮字、點了能回上一頁。
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");
import { readFileSync, mkdirSync } from "node:fs";
const env = Object.fromEntries(readFileSync(new URL("../../.env.local", import.meta.url), "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
if (!/127\.0\.0\.1|localhost/.test(env.NEXT_PUBLIC_SUPABASE_URL ?? "")) throw new Error("只能對本機 Supabase 執行");
const BASE = "http://localhost:3000", OUT = process.env.OUT; if (OUT) mkdirSync(OUT, { recursive: true });
const browser = await chromium.launch();
const ctx0 = await browser.newContext(); const p0 = await ctx0.newPage();
await p0.goto(`${BASE}/login`); await p0.fill("#email", "beauty-owner@example.test"); await p0.fill("#password", "Demo-password-123");
await p0.click("button[type=submit]"); await p0.waitForURL(/\/(app|select)/); const state = await ctx0.storageState(); await ctx0.close();
let bad = 0;
const check = (name, ok, extra = "") => { console.log(`${ok ? "PASS" : "FAIL"}  ${name}${extra ? "  " + extra : ""}`); if (!ok) bad++; };
const CASES = [
  { size: "360", vp: { width: 360, height: 780 }, mobile: true, from: "/app/demo-beauty/booking", to: "/app/demo-beauty/booking/services" },
  { size: "390", vp: { width: 390, height: 844 }, mobile: true, from: "/app/demo-beauty/booking", to: "/app/demo-beauty/booking/staff" },
  { size: "390", vp: { width: 390, height: 844 }, mobile: true, from: "/app/demo-beauty/crm", to: null }, // 顧客名單 → 點第一位顧客
  { size: "1280", vp: { width: 1280, height: 800 }, mobile: false, from: "/app/demo-beauty/booking", to: "/app/demo-beauty/booking/services" },
];
for (const c of CASES) {
  const ctx = await browser.newContext({ viewport: c.vp, deviceScaleFactor: 2, isMobile: c.mobile, hasTouch: c.mobile, storageState: state, locale: "zh-TW", timezoneId: "Asia/Taipei" });
  await ctx.addInitScript(() => { try { localStorage.setItem("sbos-theme", "light"); sessionStorage.setItem("sbos-splash", "1"); } catch {} });
  const page = await ctx.newPage();
  await page.goto(`${BASE}${c.from}`); await page.waitForLoadState("networkidle"); await page.waitForTimeout(600);
  if (c.to) await page.goto(`${BASE}${c.to}`);
  else { await page.locator('main a[href*="/crm/"]').filter({ hasText: /小姐|先生/ }).first().click(); await page.waitForURL(/\/crm\/[0-9a-f-]{36}/); }
  await page.waitForLoadState("networkidle"); await page.waitForTimeout(800);
  const label = `${c.size}px ${c.to ?? "顧客資料頁"}`;
  const fl = page.locator("[data-back].fixed");
  const cdp = await ctx.newCDPSession(page);
  // 分段慢慢滑：手機用手指拖（每段拖 40px、每 16ms 移 2px，約每秒 120px，放開不甩），電腦用觸控板式的小滾輪（每次 4px）；
  // 段與段之間停 400ms，滑到 520px 為止，每段停下來都檢查
  const x = Math.round(c.vp.width / 2), y0 = Math.round(c.vp.height * 0.75);
  const drag = async (dist) => {
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y: y0 }] });
    for (let d = 2; d <= dist; d += 2) { await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x, y: y0 - d }] }); await page.waitForTimeout(16); }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  };
  let gaps = 0, segs = 0, firstOn = null;
  if (!c.mobile) await page.mouse.move(x, y0);
  while ((await page.evaluate(() => scrollY)) < 520 && segs < 60) {
    if (c.mobile) await drag(40);
    else for (let i = 0; i < 10; i++) { await page.mouse.wheel(0, 4); await page.waitForTimeout(16); }
    await page.waitForTimeout(400); segs++;
    const s = await page.evaluate(() => {
      const links = Array.from(document.querySelectorAll("[data-back]"));
      const inl = links.find((a) => !a.className.includes("fixed")), f = links.find((a) => a.className.includes("fixed"));
      const bar = document.querySelector("[data-topbar]"); const br = bar?.getBoundingClientRect();
      const cover = br && br.height > 0 ? br.bottom : 0;
      const r = inl.getBoundingClientRect();
      return { y: Math.round(scrollY), inlineVisible: Math.round(Math.min(r.bottom, innerHeight) - Math.max(r.top, cover)), on: f.getAttribute("aria-hidden") === "false" && getComputedStyle(f).opacity === "1" };
    });
    if (s.on && firstOn === null) firstOn = s.y;
    if (!(s.inlineVisible >= 20 || s.on)) gaps++;
  }
  check(`${label}：分段慢慢滑 ${segs} 段，每段停下來都看得到返回鍵`, gaps === 0 && firstOn !== null, `浮動返回鍵在捲到 ${firstOn}px 時出現，看不到的段數 ${gaps}`);
  // 不遮字：手機浮動鍵整顆在最上面那條列裡，且不碰到列上的文字（商家名稱、角色）；電腦版不蓋到頁面文字以外的檢查沿用 F2
  const ov = await page.evaluate(() => {
    const f = Array.from(document.querySelectorAll("[data-back]")).find((a) => a.className.includes("fixed"));
    const fr = f.getBoundingClientRect();
    const bar = document.querySelector("[data-topbar]"); const br = bar?.getBoundingClientRect();
    const hits = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const n = walker.currentNode; if (!n.textContent.trim() || f.contains(n)) continue;
      const el = n.parentElement; if (!el || getComputedStyle(el).visibility === "hidden" || el.closest("[aria-hidden=true]")) continue;
      // 收合中的展開區塊（details 沒打開）裡面的字畫面上看不到，不算
      const d = el.closest("details"); if (d && !d.open && !el.closest("summary")) continue;
      // 商家標誌（圓形字）本來就設計成被浮動返回鍵蓋住，商家名稱、角色才是要看得到的字
      if (el.closest(".ws-mark")) continue;
      const range = document.createRange(); range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        const x = Math.min(r.right, fr.right) - Math.max(r.left, fr.left), y = Math.min(r.bottom, fr.bottom) - Math.max(r.top, fr.top);
        if (x <= 1 || y <= 1) continue;
        // 內容文字捲到上方列底下的那一段本來就被列蓋住，只算列下緣以下、露出來的部分
        if (br && br.height > 0 && !bar.contains(el) && Math.min(r.bottom, fr.bottom) - Math.max(r.top, fr.top, br.bottom) <= 1) continue;
        hits.push(n.textContent.trim().slice(0, 12));
      }
    }
    return { inBar: br && br.height > 0 ? fr.top >= br.top && fr.bottom <= br.bottom : null, hits, rect: [Math.round(fr.left), Math.round(fr.top), Math.round(fr.width), Math.round(fr.height)] };
  });
  if (!c.mobile) console.log(`INFO  ${label}：電腦版浮動返回鍵維持原樣（浮在內容上方的長條），位置 ${JSON.stringify(ov.rect)}，目前底下經過的字：${ov.hits.join("、") || "無"}`);
  else check(`${label}：浮動返回鍵不遮字`, ov.hits.length === 0 && ov.inBar !== false, `位置 ${JSON.stringify(ov.rect)}${ov.inBar ? "，在最上方列內" : ""}${ov.hits.length ? "，蓋到：" + ov.hits.join("、") : ""}`);
  const name = await fl.getAttribute("aria-label");
  if (OUT) await page.screenshot({ path: `${OUT}/慢慢滑後_浮動返回鍵_${c.size}_${(c.to ?? "/crm/顧客").split("/").pop()}.png` });
  const before = page.url();
  await fl.click({ timeout: 5000 }).catch(() => {});
  await page.waitForURL((u) => u.toString() !== before, { timeout: 10000 }).catch(() => {});
  await page.waitForLoadState("networkidle"); await page.waitForTimeout(500);
  check(`${label}：點浮動返回鍵回到上一頁`, new URL(page.url()).pathname === c.from, `按鈕「${name}」→ ${new URL(page.url()).pathname}`);
  await ctx.close();
}
await browser.close();
process.exit(bad ? 1 : 0);
