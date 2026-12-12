import { createAdminClient } from "@/lib/supabase/admin";
import { socialConfig, syncProvider, type Provider } from "@/lib/social/sync";
import { inboxConfig, syncMeta } from "@/lib/inbox/sync";

/**
 * 每天一次的保底同步（Vercel 排程，免費版一天一次）。平常靠打開「社群排程」「粉專訊息」頁自動更新。
 * 只讀：讀 Post for Me／Buffer、Meta 私訊，寫進 BOS；不會建立或重排貼文，也不會回覆客人。
 * Vercel 會帶 Authorization: Bearer <CRON_SECRET>，沒帶或不對就拒絕。
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("forbidden", { status: 403 });
  const admin = createAdminClient();
  const tenantId = async (slug: string) => slug ? ((await admin.from("tenants").select("id").eq("slug", slug).maybeSingle()).data?.id as string | undefined) : undefined;
  const out: Record<string, unknown> = {};

  const cfg = socialConfig();
  const st = await tenantId(cfg.tenantSlug);
  if (st) for (const p of ["postforme", "buffer"] as Provider[]) if (cfg.keys[p]) out[p] = await syncProvider(admin, st, p, "cron");

  const ib = inboxConfig();
  const it = await tenantId(ib.tenantSlug);
  if (it && ib.token) out.meta = await syncMeta(admin, it);

  return Response.json({ ok: true, ...out });
}
