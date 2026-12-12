import { createAdminClient } from "@/lib/supabase/admin";
import { socialConfig, syncEnabled } from "@/lib/social/sync";
import { inboxConfig, syncMeta } from "@/lib/inbox/sync";
import { dailyCheck } from "@/lib/integrations/store";
import { processQueue } from "@/lib/integrations/ig-webhook";

/**
 * 每天一次的保底同步（Vercel 排程，免費版一天一次）。平常靠打開「社群排程」「粉專訊息」頁自動更新。
 * 只讀：讀 Post for Me／Buffer、Meta 私訊，寫進 BOS；不會建立或重排貼文，也不會回覆客人。
 * 只同步商家打開的平台（關掉的不打 API）；社群各平台、Meta 私訊各自分開，一個出錯不影響其他。
 * Vercel 會帶 Authorization: Bearer <CRON_SECRET>，沒帶或不對就拒絕。
 */
export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) return new Response("forbidden", { status: 403 });
  const admin = createAdminClient();
  const tenantId = async (slug: string) => slug ? ((await admin.from("tenants").select("id").eq("slug", slug).maybeSingle()).data?.id as string | undefined) : undefined;
  const out: Record<string, unknown> = {};

  const fail = (e: unknown) => ({ ok: false, error: e instanceof Error ? e.message : String(e) });
  try {
    const st = await tenantId(socialConfig().tenantSlug);
    if (st) Object.assign(out, await syncEnabled(admin, st, "cron"));
  } catch (e) { out.social = fail(e); }

  try {
    const ib = inboxConfig();
    const it = await tenantId(ib.tenantSlug);
    if (it && ib.token) out.meta = await syncMeta(admin, it);
  } catch (e) { out.meta = fail(e); }

  // 商家自己連結的 IG：檢查已授權的資產與已知到期日，失效時提醒商家重新授權
  try { out.integrations = await dailyCheck(admin); } catch (e) { out.integrations = fail(e); }
  // IG 私訊待處理區：之前暫時無法向 Meta 確認授權的，到時間就再試一次
  try { out.igQueue = await processQueue(admin, { limit: 500 }); } catch (e) { out.igQueue = fail(e); }

  return Response.json({ ok: true, ...out });
}
