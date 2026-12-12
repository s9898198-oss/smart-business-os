import { createAdminClient } from "@/lib/supabase/admin";
import { socialConfig, syncProvider, type Provider } from "@/lib/social/sync";

/**
 * 每天一次的保底同步（Vercel 排程，免費版一天一次）。平常靠打開「社群排程」頁自動更新。
 * 只讀：讀 Post for Me／Buffer，寫進 BOS；不會建立或重排貼文。
 * Vercel 會帶 Authorization: Bearer <CRON_SECRET>，沒帶或不對就拒絕。
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("forbidden", { status: 403 });
  const cfg = socialConfig();
  if (!cfg.tenantSlug) return Response.json({ ok: false, error: "SOCIAL_SYNC_TENANT_SLUG 未設定" });
  const admin = createAdminClient();
  const { data: t } = await admin.from("tenants").select("id").eq("slug", cfg.tenantSlug).maybeSingle();
  if (!t) return Response.json({ ok: false, error: "找不到商家" });
  const out: Record<string, unknown> = {};
  for (const p of ["postforme", "buffer"] as Provider[]) if (cfg.keys[p]) out[p] = await syncProvider(admin, t.id, p, "cron");
  return Response.json({ ok: true, ...out });
}
