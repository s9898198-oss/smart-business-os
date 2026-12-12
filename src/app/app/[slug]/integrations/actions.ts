"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction } from "@/lib/tenant";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { disconnect, getIntegration } from "@/lib/integrations/store";
import type { FormResult } from "@/components/ui/action-form";

/** 串接管理的伺服器動作：先檢查「串接管理」權限，寫入用伺服器金鑰並明確帶商家編號 */
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function disconnectInstagram(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { permission: "integrations.manage" }, "integration.disconnect");
  if (!r.ok) return { ok: false, message: r.message };
  const admin = createAdminClient();
  const it = await getIntegration(admin, r.ctx.tenant.id, "instagram");
  if (!it || it.status === "disconnected") return { ok: false, message: "目前沒有連結 Instagram" };
  await disconnect(admin, r.ctx.tenant.id, "instagram");
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "integration.disconnect", targetType: "integration", targetId: it.id, summary: `中斷 Instagram @${it.account_name}（對話與客戶保留）` });
  revalidatePath(`/app/${slug}/integrations`);
  return { ok: true, message: "已中斷連結，之前的對話和客戶都保留" };
}

export async function setAutoCreate(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const on = str(form, "on") === "1";
  const r = await authorizeTenantAction(slug, { permission: "integrations.manage" }, "integration.settings");
  if (!r.ok) return { ok: false, message: r.message };
  const admin = createAdminClient();
  const { data, error } = await admin.from("tenant_integrations").update({ auto_create_customers: on }).eq("tenant_id", r.ctx.tenant.id).eq("provider", "instagram").select("id");
  if (error || !data?.length) return { ok: false, message: "還沒有連結 Instagram" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "integration.settings", targetType: "integration", targetId: data[0].id, summary: `IG 私訊新的人${on ? "自動建立客戶" : "不自動建立客戶"}` });
  revalidatePath(`/app/${slug}/integrations`);
  return { ok: true, message: on ? "新的人傳私訊會自動建立客戶" : "之後不會自動建立客戶，對話照樣記錄" };
}
