// Face ID／指紋登入（通行密鑰）流程自動化（本機）：用 Chrome 的「虛擬驗證器」模擬刷臉。
// 需要 npm run start、本機 Supabase（config.jsonc 已開 passkey）與 Chrome；要先 source .env.local。
// 用法：CHROME_PATH=/path/to/chrome node scripts/e2e/passkey.mjs
import { chromium } from "playwright-core";
import { createClient } from "@supabase/supabase-js";
import { generateSync } from "otplib";

const BASE = "http://localhost:3000"; // 通行密鑰不接受 IP 位址，一定要用 localhost
const RUN = Date.now().toString(36);
const PASSWORD = "Test-password-123";
const results = [];
const check = (name, cond, extra = "") => { results.push({ name, ok: !!cond, extra }); console.log(`${cond ? "PASS" : "FAIL"}  ${name} ${extra}`); };

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const admin = createClient(url, process.env.SUPABASE_SECRET_KEY, { auth: { persistSession: false } });

async function makeUser(email) {
  const { data, error } = await admin.auth.admin.createUser({ email, password: PASSWORD, email_confirm: true });
  if (error) throw error;
  return data.user;
}

async function enrollTotp(email) {
  const c = createClient(url, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  await c.auth.signInWithPassword({ email, password: PASSWORD });
  const { data } = await c.auth.mfa.enroll({ factorType: "totp" });
  const secret = data.totp.secret;
  const { error } = await c.auth.mfa.challengeAndVerify({ factorId: data.id, code: generateSync({ secret }) });
  if (error) throw error;
  return secret;
}

async function newDevice(browser) {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const cdp = await ctx.newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  // 模擬一台有 Face ID 的手機：內建驗證器、可驗證本人、自動通過
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
  });
  return { ctx, page, cdp, authenticatorId };
}

async function passwordLogin(page, email) {
  await page.goto(`${BASE}/login`);
  await page.fill("#email", email);
  await page.fill("#password", PASSWORD);
  await page.click("button[type=submit]");
}

async function logout(ctx) { await ctx.clearCookies(); }

const browser = await chromium.launch({ executablePath: process.env.CHROME_PATH ?? "/usr/bin/google-chrome", args: ["--no-sandbox"] });
try {
  // ── 1. 沒開兩步驟驗證的帳號 ──
  const emailA = `passkey-a-${RUN}@example.com`;
  const userA = await makeUser(emailA);
  const dev = await newDevice(browser);
  const { page, ctx } = dev;

  await page.goto(`${BASE}/login`);
  await page.waitForSelector("button:has-text('用 Face ID／指紋登入')");
  check("登入頁有「用 Face ID／指紋登入」按鈕", true);
  check("登入頁不再顯示「第一次要先用密碼登入」說明文字", !(await page.textContent("body")).includes("第一次要先用密碼登入"));

  // 還沒新增過裝置就按 → 應顯示中文錯誤，不能登入
  await page.click("button:has-text('用 Face ID／指紋登入')");
  const hint = await page.waitForSelector("[role=dialog]:has-text('第一次要先用密碼登入')", { timeout: 15000 }).catch(() => null);
  check("沒新增過裝置按 Face ID：跳出框框提醒先用密碼登入新增", !!hint);
  check("沒新增過裝置不能用 Face ID 登入", new URL(page.url()).pathname === "/login");
  await page.click("[role=dialog] button:has-text('知道了')");
  check("按「知道了」關閉框框", (await page.$("[role=dialog]")) === null);

  await passwordLogin(page, emailA);
  await page.waitForURL((u) => !u.pathname.startsWith("/login"), { timeout: 15000 });
  await page.goto(`${BASE}/account?next=/select`);
  check("帳號安全頁顯示「未新增」", (await page.textContent("body")).includes("未新增"));
  await page.click("button:has-text('新增這台裝置的 Face ID／指紋')");
  await page.waitForSelector("text=已新增 1 台", { timeout: 15000 });
  check("新增裝置後顯示「已新增 1 台」", true);
  const { credentials } = await dev.cdp.send("WebAuthn.getCredentials", { authenticatorId: dev.authenticatorId });
  check("手機（虛擬驗證器）裡存了 1 把登入金鑰", credentials.length === 1);
  const { data: listA } = await admin.auth.admin.passkey.listPasskeys({ userId: userA.id });
  check("Supabase 記錄了這台裝置", listA?.length === 1);

  // 登出後用 Face ID 登入
  await logout(ctx);
  await page.goto(`${BASE}/login`);
  await page.click("button:has-text('用 Face ID／指紋登入')");
  await page.waitForURL((u) => !u.pathname.startsWith("/login") && !u.pathname.startsWith("/mfa"), { timeout: 15000 });
  check("登出後用 Face ID 登入成功（不用打密碼）", true, new URL(page.url()).pathname);
  const cookies = await ctx.cookies();
  check("Face ID 登入會記住這台裝置", cookies.some((c) => c.name === "bos-remember" && c.value === "1"));

  const { data: logs } = await admin.from("audit_logs").select("action").eq("actor_id", userA.id);
  const acts = (logs ?? []).map((l) => l.action);
  check("操作紀錄有「新增 Face ID 裝置」和「Face ID 登入」", acts.includes("auth.passkey_added") && acts.includes("auth.passkey_login"), acts.join(","));

  // 移除裝置後就不能再用 Face ID 登入
  await page.goto(`${BASE}/account?next=/select`);
  await page.click("form button:has-text('移除')");
  await page.waitForSelector("text=已移除這台裝置", { timeout: 15000 });
  const { data: listA2 } = await admin.auth.admin.passkey.listPasskeys({ userId: userA.id });
  check("移除裝置後 Supabase 也刪除了", (listA2 ?? []).length === 0);
  await logout(ctx);
  await page.goto(`${BASE}/login`);
  await page.click("button:has-text('用 Face ID／指紋登入')");
  await page.waitForTimeout(3000);
  check("移除後不能再用 Face ID 登入", new URL(page.url()).pathname === "/login");
  await ctx.close();

  // ── 2. 有開兩步驟驗證的帳號：刷臉後仍要輸入 6 位數 ──
  const emailB = `passkey-b-${RUN}@example.com`;
  await makeUser(emailB);
  const secret = await enrollTotp(emailB);
  const devB = await newDevice(browser);
  await passwordLogin(devB.page, emailB);
  await devB.page.waitForURL(/\/mfa/, { timeout: 15000 });
  await devB.page.click("#code");
  await devB.page.keyboard.type(generateSync({ secret }));
  await devB.page.waitForURL((u) => !u.pathname.startsWith("/mfa"), { timeout: 15000 });
  await devB.page.goto(`${BASE}/account?next=/select`);
  await devB.page.click("button:has-text('新增這台裝置的 Face ID／指紋')");
  await devB.page.waitForSelector("text=已新增 1 台", { timeout: 15000 });
  await logout(devB.ctx);
  await devB.page.goto(`${BASE}/login`);
  await devB.page.click("button:has-text('用 Face ID／指紋登入')");
  await devB.page.waitForURL(/\/mfa/, { timeout: 15000 });
  check("有開兩步驟驗證：刷臉後仍停在輸入驗證碼頁", true);
  await devB.page.goto(`${BASE}/account?next=/select`);
  check("沒輸入驗證碼前進不了帳號安全頁", new URL(devB.page.url()).pathname === "/mfa");
  await devB.ctx.close();

  // ── 3. 換一台沒新增過的裝置，不能用別人的 Face ID ──
  const devC = await newDevice(browser);
  await devC.page.goto(`${BASE}/login`);
  await devC.page.click("button:has-text('用 Face ID／指紋登入')");
  await devC.page.waitForTimeout(3000);
  check("沒新增過的另一台裝置不能登入", new URL(devC.page.url()).pathname === "/login");
  await devC.ctx.close();
} catch (e) {
  check("流程沒有中斷", false, String(e?.message ?? e));
} finally {
  await browser.close();
}
const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} 通過`);
process.exit(failed.length ? 1 : 0);
