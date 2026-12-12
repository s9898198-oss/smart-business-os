import "server-only";
import { notFound } from "next/navigation";
import { getTenantContext, type TenantContext } from "@/lib/tenant";
import { formatDate, todayTaipei } from "@/components/ui/misc";

export type Gate = { ok: true; ctx: TenantContext } | { ok: false; ctx: TenantContext; title: string; body: string };

/** 頁面用：角色可用「商品與價格」且商家授權有效才顯示內容（伺服器動作與資料庫會再各擋一次）。 */
export async function catalogGate(slug: string): Promise<Gate> {
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const name = ctx.modules.find((m) => m.key === "catalog")?.name ?? "商品與價格";
  if (ctx.activeModules.has("catalog") && ctx.permissions.has("module.catalog")) return { ok: true, ctx };
  const ent = ctx.entitlements.find((e) => e.module_key === "catalog");
  const expired = !!ent && ent.status !== "suspended" && !!ent.expires_on && ent.expires_on < todayTaipei();
  if (expired) return { ok: false, ctx, title: "已到期，請聯絡我們續約", body: `「${name}」已在 ${formatDate(ent!.expires_on)} 到期，暫時無法使用。你的資料都還保留著，續約後會原樣恢復。` };
  if (!ctx.permissions.has("module.catalog")) return { ok: false, ctx, title: "你的角色沒有使用權限", body: "如果需要使用這個功能，請聯絡商家老闆調整你的角色。" };
  return { ok: false, ctx, title: "尚未開通", body: `你的商家還沒有開通「${name}」。如果想使用，請聯絡我們。` };
}
