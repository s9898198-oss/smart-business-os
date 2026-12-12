import type { SupabaseClient } from "@supabase/supabase-js";
import type { Stat } from "@/components/ui/misc";
import type { TenantContext } from "@/lib/tenant";

/**
 * 待處理（業主 12/13：點進去直接看到那些項目，處理完一鍵回來）。
 * 業主 12/13 後來要求跟「每月案件」互換位置：待處理放在「報價與案件」頁，每月案件放在今日總覽。
 * 沒開「報價與案件」的商家看不到那頁，待處理就留在今日總覽（from = "home"）。
 * `from` 是點「今天要追蹤」進去之後「返回」要回到的頁面。
 */
export async function loadTodos(db: SupabaseClient, ctx: TenantContext, slug: string, today: string, from: "order" | "home"): Promise<Stat[]> {
  const canOrders = ctx.activeModules.has("order") && ctx.permissions.has("module.order");
  const canCrm = ctx.activeModules.has("crm") && ctx.permissions.has("module.crm");
  const [unpaidRes, followRes] = await Promise.all([
    canOrders ? db.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).in("status", ["pending", "partial"]).is("delivered_at", null) : null,
    canCrm ? db.from("follow_up_tasks").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("status", "open").lte("due_on", today) : null,
  ]);
  return [
    ...(unpaidRes ? [{ label: "待收款案件", value: `${unpaidRes.count ?? 0} 件`, note: unpaidRes.count ? "還沒收齊款" : "都收齊了", href: `/app/${slug}/order?todo=unpaid`, tone: unpaidRes.count ? ("warn" as const) : undefined }] : []),
    ...(followRes ? [{ label: "今天要追蹤", value: `${followRes.count ?? 0} 位`, note: followRes.count ? "含逾期" : "目前沒有", href: `/app/${slug}/crm?todo=followup${from === "order" ? "&from=order" : ""}`, tone: followRes.count ? ("warn" as const) : undefined }] : []),
  ];
}
