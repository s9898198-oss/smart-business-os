import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authorizeTenantAction } from "@/lib/tenant";
import { env } from "@/lib/env";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { IG_SCOPES, igConfig, igDebugToken, igExchangeCode, igGrantedScopes, igPages, igReady, igRedirectUri, igSubscribe } from "@/lib/integrations/instagram";
import { AccountTakenError, saveConnection } from "@/lib/integrations/store";
import { redact } from "@/lib/integrations/crypto";
import { OAUTH_COOKIE, integrationsPath } from "@/lib/integrations/paths";

/**
 * Meta 授權完成後回到這裡（Meta 後台的 Redirect URL／有效的 OAuth 重新導向 URI）。
 * 防偽碼對得上、登入者仍有「串接管理」權限，才換權杖、找出粉專與 IG、自動訂閱 messages 通知、加密存起來。
 * 權杖不寫進操作紀錄，網址上也不會出現。
 */
export const dynamic = "force-dynamic";

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const cookie = req.cookies.get(OAUTH_COOKIE)?.value ?? "";
  const dot = cookie.indexOf(".");
  const state = dot > 0 ? cookie.slice(0, dot) : "";
  const slug = dot > 0 ? cookie.slice(dot + 1) : "";
  const done = (code: string) => {
    const res = NextResponse.redirect(new URL(slug ? `${integrationsPath(slug)}?ig=${code}` : "/select", req.nextUrl.origin), { status: 303 });
    res.cookies.set(OAUTH_COOKIE, "", { path: "/api/instagram", maxAge: 0 });
    return res;
  };
  if (!state || !same(state, sp.get("state") ?? "")) return done("state");
  if (sp.get("error")) return done("denied");   // 商家在授權頁按了取消
  const code = sp.get("code");
  if (!code) return done("denied");

  const r = await authorizeTenantAction(slug, { permission: "integrations.manage", module: "crm" }, "integration.connect");
  if (!r.ok) return done(r.code === "module_inactive" ? "module" : "forbidden");
  const ctx = r.ctx;
  const cfg = igConfig();
  if (!igReady(cfg)) return done("not_configured");

  const fail = async (codeKey: string, detail: string) => {
    await writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "integration.connect", result: "failed", targetType: "integration", summary: `連結 Instagram 失敗：${redact(detail)}` });
    return done(codeKey);
  };
  try {
    const tok = await igExchangeCode(code, { appId: cfg.appId, appSecret: cfg.appSecret, version: cfg.version, redirectUri: igRedirectUri(env.siteUrl()) });
    const granted = await igGrantedScopes(tok.userToken, cfg.version);
    const missing = IG_SCOPES.filter((s) => !granted.includes(s));
    if (missing.length) return fail("scopes", `沒有同意這些權限：${missing.join("、")}`);
    const pages = await igPages(tok.userToken, cfg.version);
    if (!pages.length) return fail("no_ig", "授權的粉專都沒有連 IG 專業帳號");
    // 一家商家接一個 IG：授權時選了好幾個，請重新授權只勾一個（避免訊息進錯帳號）
    if (pages.length > 1) return fail("multiple", `授權時選了 ${pages.length} 個 IG 帳號（${pages.map((p) => `@${p.igUsername}`).join("、")}）`);
    const pg = pages[0];
    await igSubscribe(pg.pageId, pg.pageToken, cfg.version);
    const health = await igDebugToken(pg.pageToken, { appId: cfg.appId, appSecret: cfg.appSecret, version: cfg.version }).catch(() => null);
    const saved = await saveConnection(createAdminClient(), {
      tenantId: ctx.tenant.id, userId: ctx.user.id, provider: "instagram", accountId: pg.igId, accountName: pg.igUsername,
      pageId: pg.pageId, pageName: pg.pageName, token: pg.pageToken,
      tokenExpiresAt: health?.expiresAt ?? null, dataAccessExpiresAt: health?.dataAccessExpiresAt ?? null, scopes: granted,
    });
    await writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "integration.connect", targetType: "integration", targetId: saved.id, summary: `連結 Instagram @${pg.igUsername}（粉專：${pg.pageName}），已訂閱私訊通知` });
    return done("connected");
  } catch (e) {
    if (e instanceof AccountTakenError) return fail("taken", e.message);
    return fail("failed", e instanceof Error ? e.message : String(e));
  }
}
