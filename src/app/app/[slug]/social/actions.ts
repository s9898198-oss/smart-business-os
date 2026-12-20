"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { PROVIDERS, PROVIDER_LABEL, socialConfig, syncEnabled, type Provider } from "@/lib/social/sync";
import type { FormResult } from "@/components/ui/action-form";

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

/** 立即同步（只讀）：先驗證身分與功能，再用伺服器金鑰讀 Post for Me／Buffer。只開給設定的那一家。 */
export async function syncNow(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "social" }, "social.sync");
  if (!r.ok) return { ok: false, message: r.message };
  const cfg = socialConfig();
  if (!cfg.tenantSlug || cfg.tenantSlug !== r.ctx.tenant.slug) return { ok: false, message: "這家商家沒有設定社群排程讀取（伺服器設定 SOCIAL_SYNC_TENANT_SLUG）" };
  // 只同步打開的平台；各平台分開跑，一個出錯不影響其他
  const res = await syncEnabled(createAdminClient(), r.ctx.tenant.id, "manual");
  const out = PROVIDERS.filter((p) => res[p] && res[p]!.skipped !== "off").map((p) => {
    const x = res[p]!;
    return `${PROVIDER_LABEL[p]}：${x.ok ? `${x.accounts} 個帳號、${x.posts} 篇` : x.error}`;
  });
  if (!out.length) return { ok: false, message: "所有平台都暫停同步了，先在上面打開要同步的平台" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "social.sync", summary: `同步社群排程（只讀）${out.join("；")}` });
  revalidatePath(`/app/${slug}/social`);
  return { ok: PROVIDERS.some((p) => res[p]?.ok), message: out.join("；") };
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
  revalidatePath(`/app/${slug}/order`, "layout");   // 案件的交付進度、開始營運日跟著變
  return { ok: true, message: orderId ? "已儲存，這個帳號的貼文會算進案件交付進度" : "已儲存" };
}

/** 每個平台各自的同步開關（老闆）：關掉就不再打那個平台的 API，已讀進來的資料全部保留 */
export async function setProviderSync(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const provider = str(form, "provider") as Provider;
  if (!PROVIDERS.includes(provider)) return { ok: false, message: "沒有這個平台" };
  const on = str(form, "on") === "1";
  const r = await authorizeTenantAction(slug, { module: "social", permission: "settings.manage" }, "social.provider");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const t = r.ctx.tenant.id;
  const { data: have } = await supabase.from("social_provider_settings").select("provider").eq("tenant_id", t).eq("provider", provider).maybeSingle();
  const { data, error } = have
    ? await supabase.from("social_provider_settings").update({ sync_enabled: on, updated_by: r.ctx.user.id }).eq("tenant_id", t).eq("provider", provider).select("provider")
    : await supabase.from("social_provider_settings").insert({ tenant_id: t, provider, sync_enabled: on, updated_by: r.ctx.user.id }).select("provider");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "social.provider", targetType: "social_provider", targetId: provider,
    summary: `${PROVIDER_LABEL[provider]} ${on ? "開啟同步" : "暫停同步（資料保留）"}`, after: { sync_enabled: on } });
  revalidatePath(`/app/${slug}/social`);
  return { ok: true, message: on ? `${PROVIDER_LABEL[provider]} 已開啟同步` : `${PROVIDER_LABEL[provider]} 已暫停同步，資料都保留` };
}
