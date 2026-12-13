/**
 * 平台管理員的「串接設定診斷」：逐筆說出哪一個環境變數有問題，絕不顯示設定值本身。
 * 不連資料庫、不連 Meta。設定值全是假的。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";

vi.mock("@/lib/session", () => ({ requirePlatformAdmin: vi.fn(async () => ({ id: "admin", email: "admin@example.test", isPlatformAdmin: true })) }));
vi.mock("@/lib/tenant", () => ({ authorizeTenantAction: vi.fn(async () => ({ ok: true, ctx: { tenant: { id: "t1", slug: "shop" }, user: { id: "u1", email: "owner@example.test" } } })) }));
vi.mock("@/lib/audit", () => ({ writeAudit: vi.fn(async () => undefined) }));

import { diagnoseInstagramSetup } from "@/lib/integrations/diagnose";
import { igReady } from "@/lib/integrations/instagram";
import { hasEncryptionKey } from "@/lib/integrations/crypto";
import IntegrationSetupPage from "@/app/admin/integrations/page";
import { requirePlatformAdmin } from "@/lib/session";
import { env as appEnv } from "@/lib/env";
import { igRedirectUri as redirectFor } from "@/lib/integrations/instagram";
import { GET as oauthStart } from "@/app/api/instagram/oauth/start/route";
import { GET as oauthCallback } from "@/app/api/instagram/oauth/callback/route";
import { NextRequest } from "next/server";
import { OAUTH_COOKIE } from "@/lib/integrations/paths";

const SECRETS = {
  META_APP_ID: "1234567890123456",
  META_APP_SECRET: "0123456789abcdef0123456789abcdef",
  META_LOGIN_CONFIG_ID: "9876543210987654",
  INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "verify-Zq8xT2mLp4nR7sYw",
  INTEGRATION_ENCRYPTION_KEY: "ab".repeat(32),
};
const good = { ...SECRETS, NEXT_PUBLIC_SITE_URL: "https://bos.example.test", VERCEL_ENV: "production", VERCEL_GIT_COMMIT_SHA: "88d647966a24e77f", VERCEL_GIT_COMMIT_REF: "main" };
const byName = (env: Record<string, string | undefined>) => Object.fromEntries(diagnoseInstagramSetup(env).checks.map((c) => [c.name, c]));
const leaks = (text: string) => Object.values(SECRETS).filter((v) => text.includes(v));

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

describe("串接設定診斷", () => {
  it("五筆都正確：可以連結，網址與部署版本顯示出來；結果裡找不到任何設定值", () => {
    const r = diagnoseInstagramSetup(good);
    expect(r.ready).toBe(true);
    expect(r.checks.map((c) => [c.name, c.status])).toEqual([
      ["META_APP_ID", "ok"], ["META_APP_SECRET", "ok"], ["META_LOGIN_CONFIG_ID", "ok"], ["INSTAGRAM_WEBHOOK_VERIFY_TOKEN", "ok"], ["INTEGRATION_ENCRYPTION_KEY", "ok"],
    ]);
    expect(r.site).toEqual({ url: "https://bos.example.test", source: "NEXT_PUBLIC_SITE_URL", redirectUri: "https://bos.example.test/api/instagram/oauth/callback", webhookUrl: "https://bos.example.test/api/instagram/webhook", problem: "", note: "" });
    expect(r.deployment).toEqual({ environment: "production", commit: "88d6479", branch: "main" });
    expect(leaks(JSON.stringify(r))).toEqual([]);
  });

  it("沒讀到、內容空白：指出是哪一筆；名稱打錯時列出相近的變數名稱（只列名稱）", () => {
    const { META_LOGIN_CONFIG_ID, ...rest } = SECRETS;
    const c = byName({ ...rest, META_LOGIN_CONFIG: META_LOGIN_CONFIG_ID, meta_login_config_id: META_LOGIN_CONFIG_ID, META_APP_SECRET: "   ", PATH: "/usr/bin" });
    expect(c.META_LOGIN_CONFIG_ID).toMatchObject({ status: "missing", detail: "沒有讀到這個變數", similar: ["META_LOGIN_CONFIG", "meta_login_config_id"] });
    expect(c.META_APP_SECRET).toMatchObject({ status: "missing", detail: "有這個變數，但內容是空的" });
    expect(c.META_APP_ID.status).toBe("ok");
    expect(diagnoseInstagramSetup({ ...rest }).ready).toBe(false);
    expect(leaks(JSON.stringify(c))).toEqual([]);
  });

  it("加密金鑰少於 32 個字：不符合要求、不能連結；三種可用格式都算正常", () => {
    expect(byName({ ...good, INTEGRATION_ENCRYPTION_KEY: "short-key-123" }).INTEGRATION_ENCRYPTION_KEY.status).toBe("invalid");
    expect(diagnoseInstagramSetup({ ...good, INTEGRATION_ENCRYPTION_KEY: "short-key-123" }).ready).toBe(false);
    for (const k of ["ab".repeat(32), Buffer.alloc(32, 7).toString("base64"), "a long passphrase with more than 32 chars"]) {
      expect(byName({ ...good, INTEGRATION_ENCRYPTION_KEY: k }).INTEGRATION_ENCRYPTION_KEY.status).toBe("ok");
    }
  });

  it("格式可疑（不是數字、密鑰長度不對、驗證字串太短）：程式仍可連結，但提醒可能貼錯", () => {
    const c = byName({ ...good, META_APP_ID: '"1234567890123456"', META_APP_SECRET: "not-a-meta-secret", META_LOGIN_CONFIG_ID: "config-abc", INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "short" });
    expect([c.META_APP_ID.status, c.META_APP_SECRET.status, c.META_LOGIN_CONFIG_ID.status, c.INSTAGRAM_WEBHOOK_VERIFY_TOKEN.status]).toEqual(["warn", "warn", "warn", "warn"]);
    expect(diagnoseInstagramSetup({ ...good, META_APP_ID: "abc" }).ready).toBe(true);
  });

  it("前後有空白或換行：程式自動去掉，照常可以用", () => {
    const c = byName({ ...good, META_APP_ID: ` ${SECRETS.META_APP_ID}\n` });
    expect(c.META_APP_ID.status).toBe("ok");
    expect(c.META_APP_ID.detail).toContain("前後有空白");
  });

  it("網站根網址缺少或格式不對會指出來；沒填時改用 Vercel 正式網域並提醒", () => {
    expect(diagnoseInstagramSetup({ ...good, NEXT_PUBLIC_SITE_URL: undefined }).site).toMatchObject({ source: "default", problem: expect.stringContaining("localhost") });
    expect(diagnoseInstagramSetup({ ...good, NEXT_PUBLIC_SITE_URL: "http://bos.example.test/app" }).site.problem).toContain("https://");
    expect(diagnoseInstagramSetup({ ...good, NEXT_PUBLIC_SITE_URL: "https://bos.example.test/" }).site.problem).toBe("");
    const fallback = diagnoseInstagramSetup({ ...good, NEXT_PUBLIC_SITE_URL: "  ", VERCEL_PROJECT_PRODUCTION_URL: "bos-prod.example.test" }).site;
    expect(fallback).toMatchObject({ url: "https://bos-prod.example.test", source: "VERCEL_PROJECT_PRODUCTION_URL", problem: "" });
    expect(fallback.note).toContain("建議設定 NEXT_PUBLIC_SITE_URL");
    const spaced = diagnoseInstagramSetup({ ...good, NEXT_PUBLIC_SITE_URL: " https://bos.example.test/\n" }).site;
    expect(spaced).toMatchObject({ url: "https://bos.example.test", redirectUri: "https://bos.example.test/api/instagram/oauth/callback", problem: "" });
    expect(spaced.note).toContain("前後有空白");
  });

  // 前後空白、換行、結尾斜線、只有空白（改用備用網址）、備用網址自己帶 https://、全都沒有
  const SITE_CASES: Record<string, string | undefined>[] = [
    { NEXT_PUBLIC_SITE_URL: "https://bos.example.test", VERCEL_PROJECT_PRODUCTION_URL: undefined },
    { NEXT_PUBLIC_SITE_URL: "  https://bos.example.test/  ", VERCEL_PROJECT_PRODUCTION_URL: undefined },
    { NEXT_PUBLIC_SITE_URL: "https://bos.example.test//\n", VERCEL_PROJECT_PRODUCTION_URL: "other.example.test" },
    { NEXT_PUBLIC_SITE_URL: "", VERCEL_PROJECT_PRODUCTION_URL: "bos-prod.example.test" },
    { NEXT_PUBLIC_SITE_URL: " \n ", VERCEL_PROJECT_PRODUCTION_URL: " bos-prod.example.test/ " },
    { NEXT_PUBLIC_SITE_URL: undefined, VERCEL_PROJECT_PRODUCTION_URL: "https://bos-prod.example.test" },
    { NEXT_PUBLIC_SITE_URL: undefined, VERCEL_PROJECT_PRODUCTION_URL: undefined },
  ];
  const stubAll = (e: Record<string, string | undefined>) => { for (const [k, v] of Object.entries({ ...SECRETS, ...e })) vi.stubEnv(k, v); };

  it("診斷頁顯示的重新導向網址＝授權程式實際送給 Meta 的網址（連結按鈕、授權回來換權杖都一樣）", async () => {
    for (const site of SITE_CASES) {
      stubAll(site);
      const shown = diagnoseInstagramSetup({ ...SECRETS, ...site }).site.redirectUri;
      expect(shown).toBe(redirectFor(appEnv.siteUrl()));
      expect(shown).not.toMatch(/\s|\/\/api/);
      // 1) 按「連結 Instagram」：送去 Meta 的 redirect_uri
      const start = await oauthStart(new NextRequest("https://bos.example.test/api/instagram/oauth/start?slug=shop"));
      expect(new URL(start.headers.get("location")!).searchParams.get("redirect_uri")).toBe(shown);
      // 2) 授權回來：拿授權碼換權杖時帶的 redirect_uri（Meta 要求兩次完全一樣）
      const seen: string[] = [];
      vi.stubGlobal("fetch", async (url: string) => { seen.push(url); return Response.json({ error: { code: 1, message: "stop here" } }, { status: 400 }); });
      const req = new NextRequest("https://bos.example.test/api/instagram/oauth/callback?code=c0de&state=st4te");
      req.cookies.set(OAUTH_COOKIE, "st4te.shop");
      await oauthCallback(req);
      expect(new URL(seen[0]).searchParams.get("redirect_uri")).toBe(shown);
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });

  it("診斷的「可以連結」和商家頁面用的判斷（igReady、hasEncryptionKey）完全一致", () => {
    const cases: Record<string, string>[] = [
      good, { ...good, META_APP_ID: "" }, { ...good, META_APP_SECRET: "" }, { ...good, META_LOGIN_CONFIG_ID: "  " },
      { ...good, INSTAGRAM_WEBHOOK_VERIFY_TOKEN: "" }, { ...good, INTEGRATION_ENCRYPTION_KEY: "" }, { ...good, INTEGRATION_ENCRYPTION_KEY: "x".repeat(31) },
      { ...good, META_APP_ID: "abc" },
    ];
    for (const env of cases) {
      for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v);
      expect(diagnoseInstagramSetup(env).ready).toBe(igReady() && hasEncryptionKey());
      vi.unstubAllEnvs();
    }
  });

  it("診斷頁：先確認是平台管理員；頁面上指出有問題的那一筆，HTML 裡沒有任何設定值", async () => {
    for (const [k, v] of Object.entries({ ...good, INTEGRATION_ENCRYPTION_KEY: "short-key-123" })) vi.stubEnv(k, v);
    const html = renderToStaticMarkup(await IntegrationSetupPage());
    expect(requirePlatformAdmin).toHaveBeenCalled();
    expect(html).toContain("有問題的是：INTEGRATION_ENCRYPTION_KEY");
    expect(html).toContain("https://bos.example.test/api/instagram/webhook");
    expect(leaks(html)).toEqual([]);
    expect(html).not.toContain("short-key-123");
  });
});
