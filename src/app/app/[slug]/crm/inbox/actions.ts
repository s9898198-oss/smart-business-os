"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction, type TenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { META_PLATFORMS, inboxConfig, syncMeta, type MetaPlatform } from "@/lib/inbox/sync";
import { saveThreads } from "@/lib/inbox/store";
import { legacyBatch, legacySummary, toInboxThreads } from "@/lib/inbox/legacy";
import type { FormResult } from "@/components/ui/action-form";

/**
 * 粉專訊息的伺服器動作。這一版只讀：沒有任何「送出訊息給客人」的動作。
 * 同步與匯入用伺服器金鑰寫入（先驗證身分與功能）；登入者自己的修改以使用者身分寫入，RLS 再擋一次。
 */
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const STAGES = ["open", "later", "won", "lost", "stop"] as const;
const audit = (ctx: TenantContext, action: string, summary: string, targetId?: string, before?: unknown, after?: unknown) =>
  writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action, targetType: targetId ? "inbox_thread" : undefined, targetId, summary, before, after });
const refresh = (slug: string) => revalidatePath(`/app/${slug}/crm/inbox`, "layout");

/** 立即同步（只讀）：用伺服器的粉專權杖讀 FB、IG 新訊息。只開給設定的那一家。 */
export async function syncInboxNow(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "crm" }, "inbox.sync");
  if (!r.ok) return { ok: false, message: r.message };
  const cfg = inboxConfig();
  if (!cfg.tenantSlug || cfg.tenantSlug !== r.ctx.tenant.slug) return { ok: false, message: "這家商家沒有設定粉專訊息讀取（伺服器設定 INBOX_SYNC_TENANT_SLUG）" };
  const res = await syncMeta(createAdminClient(), r.ctx.tenant.id, undefined, "manual");
  if (res.skipped) return { ok: false, message: "FB、IG 都暫停同步了，先在上面打開要同步的平台" };
  await audit(r.ctx, "inbox.sync", `同步粉專訊息（只讀）${res.ok ? res.message : res.error}`);
  refresh(slug);
  return res.ok ? { ok: true, message: res.message ?? "完成" } : { ok: false, message: res.error ?? res.message ?? "同步失敗" };
}

/** FB、IG 各自的同步開關（老闆）：關掉就不再讀那個平台，已讀進來的對話全部保留 */
export async function setMetaSync(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const provider = str(form, "provider") as MetaPlatform;
  if (!META_PLATFORMS.includes(provider)) return { ok: false, message: "沒有這個平台" };
  const on = str(form, "on") === "1";
  const r = await authorizeTenantAction(slug, { module: "crm", permission: "settings.manage" }, "inbox.provider");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const t = r.ctx.tenant.id;
  const { data: have } = await supabase.from("social_provider_settings").select("provider").eq("tenant_id", t).eq("provider", provider).maybeSingle();
  const { data, error } = have
    ? await supabase.from("social_provider_settings").update({ sync_enabled: on, updated_by: r.ctx.user.id }).eq("tenant_id", t).eq("provider", provider).select("provider")
    : await supabase.from("social_provider_settings").insert({ tenant_id: t, provider, sync_enabled: on, updated_by: r.ctx.user.id }).select("provider");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  const label = provider === "facebook" ? "FB 粉專私訊" : "IG 私訊";
  await audit(r.ctx, "inbox.provider", `${label} ${on ? "開啟同步" : "暫停同步（對話保留）"}`);
  refresh(slug);
  return { ok: true, message: on ? `${label} 已開啟同步` : `${label} 已暫停同步，對話都保留` };
}

async function authImport(slug: string) {
  const r = await authorizeTenantAction(slug, { module: "crm", permission: "settings.manage" }, "inbox.import");
  if (!r.ok) return r;
  const cfg = inboxConfig();
  if (!cfg.tenantSlug || cfg.tenantSlug !== r.ctx.tenant.slug) return { ok: false as const, message: "這家商家沒有設定粉專訊息匯入（伺服器設定 INBOX_SYNC_TENANT_SLUG）" };
  return r;
}

/** 匯入均祐企業舊對話的一批（瀏覽器拆批送上來；伺服器重新檢查格式）。重複匯入同一份不會多出訊息。 */
export async function importLegacyBatch(slug: string, batch: unknown): Promise<{ ok: boolean; message?: string; added?: number; read?: number }> {
  const r = await authImport(slug);
  if (!r.ok) return { ok: false, message: r.message };
  const p = legacyBatch.safeParse(batch);
  if (!p.success) return { ok: false, message: `檔案格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const res = await saveThreads(createAdminClient(), r.ctx.tenant.id, "legacy", toInboxThreads(p.data));
    return { ok: true, added: res.added, read: res.read };
  } catch (e) {
    return { ok: false, message: `寫入失敗：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 匯入完成：記一筆匯入紀錄（含截止時間），回傳 BOS 現在的數字讓畫面對帳 */
export async function finishLegacyImport(slug: string, summary: unknown, added: number, fileName: string): Promise<{ ok: boolean; message?: string; bos?: { threads: number; messages: number; in: number; out: number } }> {
  const r = await authImport(slug);
  if (!r.ok) return { ok: false, message: r.message };
  const p = legacySummary.safeParse(summary);
  if (!p.success) return { ok: false, message: "檔案格式不對（不是均祐企業匯出的粉專訊息檔）" };
  const admin = createAdminClient();
  const t = r.ctx.tenant.id;
  // 對帳只看截止時間以前的訊息（之後的是 Meta 同步進來的新訊息）
  const cutoff = p.data.cutoff ?? new Date().toISOString();
  const head = (table: string) => admin.from(table).select("id", { count: "exact", head: true }).eq("tenant_id", t);
  const msgs = () => head("inbox_messages").lte("sent_at", cutoff);
  const [a, b, i, o] = await Promise.all([head("inbox_threads").neq("legacy_ref", ""), msgs(), msgs().eq("direction", "in"), msgs().eq("direction", "out")]);
  const bos = { threads: a.count ?? 0, messages: b.count ?? 0, in: i.count ?? 0, out: o.count ?? 0 };
  const c = p.data.counts;
  await admin.from("inbox_sync_runs").insert({
    tenant_id: t, source: "legacy", started_at: new Date().toISOString(), finished_at: new Date().toISOString(), ok: true,
    threads: c.threads, messages_read: c.messages, messages_added: Math.max(0, Math.floor(added)), cutoff: p.data.cutoff,
    note: `檔案 ${fileName.slice(0, 80)}：${c.threads} 位、${c.messages} 則（客人 ${c.in}／我們 ${c.out}）`.slice(0, 1000),
  });
  await audit(r.ctx, "inbox.import", `匯入均祐企業舊對話：檔案 ${c.threads} 位 ${c.messages} 則，新增 ${added} 則；BOS 現有 ${bos.threads} 位 ${bos.messages} 則`);
  refresh(slug);
  return { ok: true, bos };
}

/** 改追蹤狀態、已追蹤、備註（以使用者身分寫入） */
export async function updateThread(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "crm" }, "inbox.update");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const stage = str(form, "stage");
  if (!STAGES.includes(stage as (typeof STAGES)[number])) return { ok: false, message: "狀態不對" };
  const patch = { stage, followed_up: form.get("followedUp") === "on", note: str(form, "note").slice(0, 2000) };
  const supabase = await createClient();
  const { data: before } = await supabase.from("inbox_threads").select("stage, followed_up, note").eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  const { data, error } = await supabase.from("inbox_threads").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "inbox.update", "修改粉專對話的追蹤狀態", id, before, patch);
  refresh(slug);
  return { ok: true, message: "已儲存" };
}

/** 對應到客戶：選既有客戶，或用對話名稱新建一位。同時在客戶頁加上這個 FB／IG 帳號（同一帳號只能屬於一位客人）。 */
export async function linkThreadCustomer(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "crm" }, "inbox.link");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const supabase = await createClient();
  const t = r.ctx.tenant.id;
  const { data: th } = await supabase.from("inbox_threads").select("id, platform, contact_external_id, contact_name, customer_id").eq("id", id).eq("tenant_id", t).maybeSingle();
  if (!th) return { ok: false, message: "找不到這段對話" };

  let customerId = str(form, "customerId");
  if (customerId === "__new") {
    const name = (str(form, "newName") || th.contact_name || "粉專客人").slice(0, 80);
    const { data: c, error } = await supabase.from("customers")
      .insert({ tenant_id: t, name, source: th.platform === "instagram" ? "IG 私訊" : "FB 私訊", owner_id: r.ctx.user.id, created_by: r.ctx.user.id })
      .select("id").single();
    if (error || !c) return { ok: false, message: "新增客戶失敗" };
    customerId = c.id;
  }
  if (!customerId) {
    const { data, error } = await supabase.from("inbox_threads").update({ customer_id: null }).eq("id", id).eq("tenant_id", t).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
    await audit(r.ctx, "inbox.link", "取消粉專對話與客戶的對應（客戶頁的管道帳號保留，要解除請到客戶頁）", id, { customer_id: th.customer_id }, { customer_id: null });
    refresh(slug);
    return { ok: true, message: "已取消對應" };
  }

  // 客戶頁加上管道帳號；已經有就沿用，屬於別人就擋下
  const { data: owner } = await supabase.from("customer_identities").select("customer_id").eq("tenant_id", t).eq("channel", th.platform)
    .eq("external_id", th.contact_external_id).eq("status", "active").maybeSingle();
  if (owner && owner.customer_id !== customerId) return { ok: false, message: "這個 FB／IG 帳號已經綁在另一位客人身上，請先到那位客人的頁面解除" };
  if (!owner) {
    const { error } = await supabase.from("customer_identities").insert({
      tenant_id: t, customer_id: customerId, channel: th.platform, external_id: th.contact_external_id, display_name: (th.contact_name ?? "").slice(0, 80), created_by: r.ctx.user.id,
    });
    if (error) return { ok: false, message: "加上管道帳號失敗（可能客戶不屬於這家商家）" };
  }
  const { data, error } = await supabase.from("inbox_threads").update({ customer_id: customerId }).eq("id", id).eq("tenant_id", t).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "inbox.link", "粉專對話對應到客戶", id, { customer_id: th.customer_id }, { customer_id: customerId });
  refresh(slug);
  revalidatePath(`/app/${slug}/crm`, "layout");
  return { ok: true, message: "已對應到客戶" };
}
