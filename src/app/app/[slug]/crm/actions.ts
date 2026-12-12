"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { authorizeTenantAction, type TenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import type { FormResult } from "@/components/ui/action-form";
import { bestPromotion, formatMoney, parseMoney, type Promotion } from "@/lib/pricing";
import { todayTaipei } from "@/components/ui/misc";

/**
 * 客戶資料的伺服器動作。三道防線：這裡先檢查「角色可用客戶＋授權有效」→ 以使用者身分寫入（RLS 再擋）→ 寫操作紀錄。
 * 客戶時間軸大多由資料庫觸發器自動寫入，程式漏寫也不會缺。
 */

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

async function auth(form: FormData, action: string, permission?: string) {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "crm", ...(permission ? { permission } : {}) }, action);
  return { slug, r };
}
function audit(ctx: TenantContext, action: string, targetId: string, summary: string, before?: unknown, after?: unknown) {
  return writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action, targetType: "customer", targetId, summary, before, after });
}
function done(slug: string, message: string): FormResult {
  revalidatePath(`/app/${slug}/crm`, "layout");
  return { ok: true, message };
}

const customerSchema = z.object({
  name: z.string().min(1, "請輸入客戶名稱").max(80),
  company: z.string().max(80),
  phone: z.string().max(30),
  email: z.union([z.literal(""), z.email("Email 格式不正確")]),
  source: z.string().max(40),
  note: z.string().max(2000),
});
const readCustomer = (f: FormData) => customerSchema.safeParse({
  name: str(f, "name"), company: str(f, "company"), phone: str(f, "phone"), email: str(f, "email"), source: str(f, "source"), note: str(f, "note"),
});

/**
 * 新增客戶（唯一的建客戶入口）：每一格都選填。
 * 名字沒填就用暱稱 → 電話 → 管道帳號 → 公司代替；地區寫在備註第一行。
 * 有選服務內容（商品方案）→ 同時建立案件，金額預設方案價格（需要開通「報價與案件」）。
 */
export async function createCustomer(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.customer");
  if (!r.ok) return { ok: false, message: r.message };
  const channel = str(form, "channel");
  const externalId = str(form, "externalId");
  const displayName = str(form, "displayName").slice(0, 80);
  const region = str(form, "region").slice(0, 30);
  const name = (str(form, "name") || displayName || str(form, "phone") || externalId || str(form, "company") || "未命名客戶").slice(0, 80);
  const rawNote = str(form, "note");
  const p = customerSchema.safeParse({
    name, company: str(form, "company"), phone: str(form, "phone"), email: str(form, "email"), source: str(form, "source"),
    note: region ? `地區：${region}${rawNote ? `\n${rawNote}` : ""}` : rawNote,
  });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };

  // 服務內容：先檢查，避免客戶建好了案件卻失敗
  const planId = str(form, "planId");
  const amountInput = str(form, "amount");
  if (amountInput && !planId) return { ok: false, message: "填了成交金額，請也選服務內容" };
  const wantsCase = !!planId;
  let amountOverride: number | null = null;
  if (amountInput) {
    amountOverride = parseMoney(amountInput);
    if (amountOverride === null) return { ok: false, message: "成交金額格式不正確" };
  }
  const signedOn = /^\d{4}-\d{2}-\d{2}$/.test(str(form, "signedOn")) ? str(form, "signedOn") : todayTaipei();
  const supabase = await createClient();
  let casePlan: { title: string; amount: number; deliverables: unknown; serviceMonths: number | null } | null = null;
  if (wantsCase) {
    if (!r.ctx.activeModules.has("order") || !r.ctx.permissions.has("module.order")) return { ok: false, message: "建立案件需要開通「報價與案件」；不選服務內容就可以只建客戶" };
    const { data: plan } = await supabase.from("price_plans").select("name, amount, service_months, product_id, products!inner(name, deliverables)")
      .eq("tenant_id", r.ctx.tenant.id).eq("id", planId).maybeSingle();
    if (!plan) return { ok: false, message: "找不到這個服務內容，請重新整理再選" };
    const prod = (Array.isArray(plan.products) ? plan.products[0] : plan.products) as { name: string; deliverables: unknown } | null;
    // 沒填成交金額 → 用目前售價（有優惠就用優惠價，跟報價一樣）
    let price = plan.amount as number;
    if (amountOverride === null) {
      const { data: promos } = await supabase.from("promotions").select("id, name, kind, value, product_id, starts_on, ends_on, status").eq("tenant_id", r.ctx.tenant.id).eq("status", "active");
      price = bestPromotion(price, plan.product_id as string, (promos ?? []) as Promotion[], signedOn)?.amount ?? price;
    }
    casePlan = { title: `${prod?.name ?? ""}${plan.name !== "原價" ? `｜${plan.name}` : ""}`.slice(0, 80), amount: amountOverride ?? price, deliverables: prod?.deliverables ?? [], serviceMonths: plan.service_months };
  }

  const stageId = str(form, "stageId") || null;
  const { data, error } = await supabase.from("customers")
    .insert({ ...p.data, tenant_id: r.ctx.tenant.id, stage_id: stageId, owner_id: r.ctx.user.id, created_by: r.ctx.user.id })
    .select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };

  // 一起填了管道帳號 → 直接綁定
  let dup = false;
  if (channel && externalId) {
    const { error: e } = await supabase.from("customer_identities").insert({
      tenant_id: r.ctx.tenant.id, customer_id: data.id, channel, external_id: externalId, display_name: displayName, created_by: r.ctx.user.id,
    });
    if (e?.code === "23505") dup = true;
  }
  await audit(r.ctx, "crm.customer", data.id, `新增客戶「${p.data.name}」${dup ? "（管道帳號已屬於其他客人，未綁定）" : ""}`, null, p.data);

  // 同時建立案件
  let caseFailed = "";
  if (casePlan) {
    const { data: orderId, error: oe } = await supabase.rpc("create_manual_order", {
      p_customer: data.id, p_title: casePlan.title, p_amount: casePlan.amount, p_signed_on: signedOn, p_work_days: 25,
      p_deliverables: casePlan.deliverables, p_day_mode: "business", p_holidays: [], p_service_months: casePlan.serviceMonths,
    });
    if (oe || !orderId) caseFailed = "1";
    else await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "order.create", targetType: "order", targetId: orderId as string, summary: `新增客戶時建立案件「${casePlan.title}」${formatMoney(casePlan.amount)}` });
  }
  revalidatePath(`/app/${slug}/crm`, "layout");
  revalidatePath(`/app/${slug}/order`, "layout");
  const qs = [dup ? "dup=1" : "", caseFailed ? "caseFailed=1" : ""].filter(Boolean).join("&");
  redirect(`/app/${slug}/crm/${data.id}${qs ? `?${qs}` : ""}`);
}

export async function updateCustomer(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.customer");
  if (!r.ok) return { ok: false, message: r.message };
  const p = readCustomer(form);
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const id = str(form, "id");
  const status = str(form, "status") === "archived" ? "archived" : "active";
  const supabase = await createClient();
  const { data: before } = await supabase.from("customers").select("name, company, phone, email, source, note, status").eq("id", id).maybeSingle();
  const { data, error } = await supabase.from("customers").update({ ...p.data, status }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "crm.customer", id, `修改客戶「${p.data.name}」${status === "archived" ? "（封存）" : ""}`, before, { ...p.data, status });
  return done(slug, "已儲存");
}

export async function setStage(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.customer");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const stageId = str(form, "stageId") || null;
  const supabase = await createClient();
  const { data, error } = await supabase.from("customers").update({ stage_id: stageId }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("name");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "crm.customer", id, `變更「${data[0].name}」的銷售階段`);
  return done(slug, "已更新階段");
}

export async function addIdentity(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.identity");
  if (!r.ok) return { ok: false, message: r.message };
  const customerId = str(form, "customerId");
  const channel = str(form, "channel");
  const externalId = str(form, "externalId");
  const displayName = str(form, "displayName").slice(0, 80);
  if (!channel) return { ok: false, message: "請選擇管道" };
  if (!externalId && !displayName) return { ok: false, message: "請至少填寫帳號或暱稱" };
  const supabase = await createClient();
  const { data, error } = await supabase.from("customer_identities").insert({
    tenant_id: r.ctx.tenant.id, customer_id: customerId, channel, external_id: externalId || null, display_name: displayName, created_by: r.ctx.user.id,
  }).select("id").single();
  if (error?.code === "23505") {
    const { data: owner } = await supabase.from("customer_identities").select("customer_id, customers!customer_identities_tenant_id_customer_id_fkey(name)")
      .eq("tenant_id", r.ctx.tenant.id).eq("channel", channel).ilike("external_id", externalId.replace(/[\\%_]/g, (m) => "\\" + m)).eq("status", "active").maybeSingle();
    const c = owner ? (Array.isArray(owner.customers) ? owner.customers[0] : owner.customers) as { name: string } | null : null;
    return { ok: false, message: `這個帳號已經綁在「${c?.name ?? "其他客人"}」身上。系統不會自動合併，如果是同一人請先到那位客人解除綁定。` };
  }
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "crm.identity", customerId, `綁定管道 ${channel}${externalId ? `（${externalId}）` : ""}`);
  return done(slug, "已綁定");
}

export async function setIdentityStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.identity");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const status = str(form, "status") === "unlinked" ? "unlinked" : "active";
  const supabase = await createClient();
  const { data, error } = await supabase.from("customer_identities").update({ status }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("customer_id");
  if (error?.code === "23505") return { ok: false, message: "這個帳號已經綁在其他客人身上，不能重新綁定" };
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "crm.identity", data[0].customer_id, status === "unlinked" ? "解除綁定管道" : "重新綁定管道");
  return done(slug, status === "unlinked" ? "已解除綁定" : "已重新綁定");
}

export async function recordConsent(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.consent");
  if (!r.ok) return { ok: false, message: r.message };
  const customerId = str(form, "customerId");
  const channel = str(form, "channel");
  const status = str(form, "status") === "revoked" ? "revoked" : "granted";
  const source = str(form, "source").slice(0, 120);
  const supabase = await createClient();
  const { error } = await supabase.from("contact_consents").insert({ tenant_id: r.ctx.tenant.id, customer_id: customerId, channel, status, source, recorded_by: r.ctx.user.id });
  if (error) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "crm.consent", customerId, `${channel} ${status === "granted" ? "同意聯絡" : "撤回聯絡同意"}${source ? `：${source}` : ""}`);
  return done(slug, status === "granted" ? "已記錄同意" : "已記錄撤回，這個管道的待辦追蹤已自動取消");
}

export async function addTask(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.task");
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({ title: z.string().min(1, "請輸入要追蹤的事").max(120), dueOn: z.iso.date("請選擇日期") })
    .safeParse({ title: str(form, "title"), dueOn: str(form, "dueOn") });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const customerId = str(form, "customerId");
  const channel = str(form, "channel") || null;
  const supabase = await createClient();
  if (channel) {
    // 客人已撤回這個管道的同意 → 不能再排這個管道的追蹤
    const { data: last } = await supabase.from("contact_consents").select("status").eq("tenant_id", r.ctx.tenant.id).eq("customer_id", customerId).eq("channel", channel)
      .order("id", { ascending: false }).limit(1).maybeSingle();
    if (last?.status === "revoked") return { ok: false, message: "客人已撤回這個管道的聯絡同意，不能排這個管道的追蹤" };
  }
  const { error } = await supabase.from("follow_up_tasks").insert({
    tenant_id: r.ctx.tenant.id, customer_id: customerId, title: p.data.title, due_on: p.data.dueOn, channel, assigned_to: r.ctx.user.id, created_by: r.ctx.user.id,
  });
  if (error) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "crm.task", customerId, `新增追蹤「${p.data.title}」`);
  return done(slug, "已新增追蹤");
}

export async function setTaskStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.task");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const status = ({ done: "done", cancelled: "cancelled", open: "open" } as const)[str(form, "status") as "done" | "cancelled" | "open"];
  if (!status) return { ok: false, message: "狀態不正確" };
  const supabase = await createClient();
  const patch = status === "cancelled" ? { status, cancel_reason: str(form, "reason").slice(0, 120) || "手動取消" } : { status, cancel_reason: null };
  const { data, error } = await supabase.from("follow_up_tasks").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("customer_id, title");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "crm.task", data[0].customer_id, `${status === "done" ? "完成" : status === "cancelled" ? "取消" : "重新開啟"}追蹤「${data[0].title}」`);
  return done(slug, status === "done" ? "已完成" : status === "cancelled" ? "已取消" : "已重新開啟");
}

export async function addNote(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.note");
  if (!r.ok) return { ok: false, message: r.message };
  const summary = str(form, "summary");
  if (!summary) return { ok: false, message: "請輸入備註內容" };
  if (summary.length > 2000) return { ok: false, message: "備註最多 2000 字" };
  const customerId = str(form, "customerId");
  const supabase = await createClient();
  const { error } = await supabase.from("customer_events").insert({ tenant_id: r.ctx.tenant.id, customer_id: customerId, kind: "note", summary, actor_id: r.ctx.user.id });
  if (error) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "crm.note", customerId, "新增客戶備註");
  return done(slug, "已新增備註");
}

// ---------------------------------------------------------------------
// 銷售階段（需要「商家設定管理」權限）
// ---------------------------------------------------------------------
export async function saveStage(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "crm.stages", "settings.manage");
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({
    name: z.string().min(1, "請輸入階段名稱").max(30),
    outcome: z.enum(["open", "won", "lost"]),
    sortOrder: z.coerce.number().int().min(0).max(9999),
    status: z.enum(["active", "archived"]),
  }).safeParse({ name: str(form, "name"), outcome: str(form, "outcome") || "open", sortOrder: str(form, "sortOrder") || "0", status: str(form, "status") || "active" });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const row = { name: p.data.name, outcome: p.data.outcome, sort_order: p.data.sortOrder, status: p.data.status };
  const supabase = await createClient();
  const id = str(form, "id");
  if (id) {
    const { data, error } = await supabase.from("sales_stages").update(row).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  } else {
    const { error } = await supabase.from("sales_stages").insert({ ...row, tenant_id: r.ctx.tenant.id });
    if (error) return { ok: false, message: "資料庫拒絕這次新增" };
  }
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "crm.stages", targetType: "sales_stage", targetId: id || undefined, summary: `${id ? "修改" : "新增"}銷售階段「${row.name}」`, after: row });
  return done(slug, id ? "已儲存" : "已新增階段");
}
