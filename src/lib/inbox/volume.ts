import type { SupabaseClient } from "@supabase/supabase-js";
import { taipeiDay } from "@/lib/finance/month-detail";
import type { TenantContext } from "@/lib/tenant";

export const periods = [
  ["today", "今天"], ["week", "近 7 天"], ["month", "本月"], ["all", "全部"],
] as const;

type Period = (typeof periods)[number][0];
type Access = Pick<TenantContext, "activeModules" | "permissions"> & { tenant: { id: string } };

export type InboxVolume = {
  period: Period;
  facebook: number | null;
  instagram: number | null;
  total: number | null;
};

/** 以商家收到的原始私訊計數。台北時間，近 7 天含今天，兩個平台用同一個截止時間。 */
export async function loadInboxVolume(
  db: SupabaseClient, ctx: Access, requested: unknown, now = new Date(),
): Promise<InboxVolume | null> {
  if (!ctx.activeModules.has("crm") || !ctx.permissions.has("module.crm")) return null;
  const period = periods.find(([key]) => key === requested)?.[0] ?? "today";
  const until = now.toISOString();
  const today = taipeiDay(until);
  const start = period === "all" ? null
    : period === "month" ? `${today.slice(0, 7)}-01`
    : period === "week" ? taipeiDay(new Date(now.getTime() - 6 * 86_400_000).toISOString())
    : today;

  async function countIncoming(platform: "facebook" | "instagram") {
    // 用登入者的連線與既有 RLS。只取精確筆數，不讀訊息內容，也不受列表分頁上限影響。
    const query = db.from("inbox_messages").select("id", { head: true, count: "exact" })
      .eq("tenant_id", ctx.tenant.id).eq("platform", platform)
      .eq("direction", "in").eq("by_system", false).lte("sent_at", until);
    if (start) query.gte("sent_at", `${start}T00:00:00+08:00`);
    const { count, error } = await query;
    return error || count === null || !Number.isSafeInteger(count) || count < 0 ? null : count;
  }

  const [facebook, instagram] = await Promise.all([countIncoming("facebook"), countIncoming("instagram")]);
  const total = facebook === null || instagram === null ? null : facebook + instagram;
  return { period, facebook, instagram, total };
}
