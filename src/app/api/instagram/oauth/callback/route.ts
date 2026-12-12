import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authorizeTenantAction } from "@/lib/tenant";
import { env } from "@/lib/env";
import { writeAudit } from "@/lib/audit";
import { createAdminClient } from "@/lib/supabase/admin";
import { IG_SCOPES, igAccounts, igBusinessId, igConfig, igExchangeCode, isPermissionError, igReady, igRedirectUri, igSubscribe } from "@/lib/integrations/instagram";
import { AccountTakenError, assertAvailable, DifferentAccountError, saveConnection } from "@/lib/integrations/store";
import { hasEncryptionKey, redact } from "@/lib/integrations/crypto";
import { OAUTH_COOKIE, integrationsPath } from "@/lib/integrations/paths";

/**
 * Meta 授權完成後回到這裡（Meta 後台的 Redirect URL／有效的 OAuth 重新導向 URI）。
 * 防偽碼對得上、登入者仍有「串接管理」權限，才換權杖、確認商業資產組合與 IG、自動訂閱 messages 通知、加密存起來。
 * 權杖不寫進操作紀錄，網址上也不會出現。
 */
export const dynamic = "force-dynamic";

const same = (a: string, b: string) => Buffer.byteLength(a) === Buffer.byteLength(b) && timingSafeEqual(Buffer.from(a), Buffer.from(b));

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
  if (!igReady(cfg) || !hasEncryptionKey()) return done("not_configured");

  const fail = async (codeKey: string, detail: string) => {
    await writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "integration.connect", result: "failed", targetType: "integration", summary: `連結 Instagram 失敗：${redact(detail)}` });
    return done(codeKey);
  };
  try {
    const tok = await igExchangeCode(code, { appId: cfg.appId, appSecret: cfg.appSecret, version: cfg.version, redirectUri: igRedirectUri(env.siteUrl()) });
    const businessId = await igBusinessId(tok.token, cfg.version);
    const accounts = await igAccounts(tok.token, cfg.version);
    if (!accounts.length) return fail("no_ig", "未授權任何 IG 專業帳號");
    if (accounts.length > 1) return fail("multiple", "請只選一個 IG 專業帳號");
    const account = accounts[0];
    const admin = createAdminClient();
    // 這個 IG 若還掛在別家：那家權限已不在（撤銷／轉移）才自動停掉那家，否則拒絕
    const released = await assertAvailable(admin, ctx.tenant.id, account.id);
    for (const old of released) {
      await writeAudit({ tenantId: old.tenant_id, actorId: null, actorEmail: null, action: "integration.disconnect", targetType: "integration", targetId: old.id, summary: `IG @${old.account_name} 已在別處重新授權（帳號轉移或授權撤銷），系統自動停止接收；之前的對話保留` });
    }
    // 取得帳號和訂閱私訊分別驗證兩項能力。訂閱未確認就不能顯示「已連結」。
    await igSubscribe(account.id, tok.token, cfg.version);
    const saved = await saveConnection(admin, {
      tenantId: ctx.tenant.id, userId: ctx.user.id, provider: "instagram", accountId: account.id,
      accountName: account.username || account.id, businessId, configId: cfg.configId, token: tok.token,
      tokenExpiresAt: tok.expiresAt, dataAccessExpiresAt: tok.dataAccessExpiresAt, scopes: [...IG_SCOPES],
    });
    await writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "integration.connect", targetType: "integration", targetId: saved.id, summary: "已連結 Instagram 並訂閱私訊通知" });
    return done("connected");
  } catch (e) {
    if (isPermissionError(e)) return fail("scopes", "請檢查 IG 基本資料、私訊及訊息存取設定");
    if (e instanceof DifferentAccountError) return fail("switch", e.message);
    if (e instanceof AccountTakenError) return fail("taken", e.message);
    return fail("failed", e instanceof Error ? e.message : "無法完成 Meta 授權");
  }
}
