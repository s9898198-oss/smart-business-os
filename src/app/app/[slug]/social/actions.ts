"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { socialConfig, syncProvider, type Provider } from "@/lib/social/sync";
import type { FormResult } from "@/components/ui/action-form";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** 立即同步（只讀）：先驗證身分與功能，再用伺服器金鑰讀 Post for Me／Buffer。只開給設定的那一家。 */
export async function syncNow(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "social" }, "social.sync");
  if (!r.ok) return { ok: false, message: r.message };
  const cfg = socialConfig();
  if (!cfg.tenantSlug || cfg.tenantSlug !== r.ctx.tenant.slug) return { ok: false, message: "這家商家沒有設定社群排程讀取（伺服器設定 SOCIAL_SYNC_TENANT_SLUG）" };
  const admin = createAdminClient();
  const out: string[] = [];
  for (const p of ["postforme", "buffer"] as Provider[]) {
    if (!cfg.keys[p]) continue;
    const res = await syncProvider(admin, r.ctx.tenant.id, p, "manual");
    out.push(`${p === "postforme" ? "Post for Me" : "Buffer"}：${res.ok ? `${res.accounts} 個帳號、${res.posts} 篇` : res.error}`);
  }
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "social.sync", summary: `同步社群排程（只讀）${out.join("；")}` });
  revalidatePath(`/app/${slug}/social`);
  return out.length ? { ok: true, message: out.join("；") } : { ok: false, message: "伺服器還沒設定 POSTFORME_API_KEY 或 BUFFER_API_KEY" };
}

/** 把帳號綁到案件（以使用者身分寫入，資料庫再檢查同商家） */
export async function linkAccount(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "social" }, "social.link");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const orderId = str(form, "orderId") || null;
  const supabase = await createClient();
  const { data: before } = await supabase.from("social_accounts").select("username, order_id").eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  const { data, error } = await supabase.from("social_accounts").update({ order_id: orderId }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "social.link", targetType: "social_account", targetId: id, summary: `帳號 ${before?.username ?? ""} ${orderId ? "綁定案件" : "取消綁定"}`, before, after: { order_id: orderId } });
  revalidatePath(`/app/${slug}/social`);
  return { ok: true, message: "已儲存" };
}
