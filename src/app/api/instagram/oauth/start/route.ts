import { randomBytes } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { authorizeTenantAction } from "@/lib/tenant";
import { env } from "@/lib/env";
import { igAuthorizeUrl, igConfig, igReady, igRedirectUri } from "@/lib/integrations/instagram";
import { hasEncryptionKey } from "@/lib/integrations/crypto";
import { OAUTH_COOKIE, integrationsPath } from "@/lib/integrations/paths";

/**
 * 「連結 Instagram」按鈕：檢查權限 → 產生一次性的防偽碼（state，存在只有伺服器讀得到的 cookie）
 * → 轉到 Meta 官方授權頁（Facebook 登入商家版，帶 config_id），商家在那裡選自己的粉專與 IG。
 */
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const slug = req.nextUrl.searchParams.get("slug") ?? "";
  const back = (code: string) => NextResponse.redirect(new URL(`${integrationsPath(slug)}?ig=${code}`, req.nextUrl.origin), { status: 303 });
  const r = await authorizeTenantAction(slug, { permission: "integrations.manage", module: "crm" }, "integration.connect");
  if (!r.ok) return r.code === "not_found" ? new NextResponse("找不到頁面或沒有權限", { status: 404 }) : back(r.code === "forbidden" ? "forbidden" : "module");
  const cfg = igConfig();
  if (!igReady(cfg) || !hasEncryptionKey()) return back("not_configured");
  const state = randomBytes(24).toString("base64url");
  const res = NextResponse.redirect(igAuthorizeUrl({ appId: cfg.appId, configId: cfg.configId, version: cfg.version, redirectUri: igRedirectUri(env.siteUrl()), state, rerequest: req.nextUrl.searchParams.get("re") === "1" }), { status: 303 });
  res.cookies.set(OAUTH_COOKIE, `${state}.${r.ctx.tenant.slug}`, { httpOnly: true, secure: req.nextUrl.protocol === "https:", sameSite: "lax", path: "/api/instagram", maxAge: 600 });
  return res;
}
