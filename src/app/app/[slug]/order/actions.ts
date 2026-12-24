"use server";
import { revalidatePath } from "next/cache";
import { redirect, RedirectType } from "next/navigation";
import { z } from "zod";
import { authorizeTenantAction, type TenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { formatMoney, parseMoney } from "@/lib/pricing";
import type { FormResult } from "@/components/ui/action-form";
import { resolveCasePlan, type CasePlan } from "@/lib/case-plans";
import { customerWord } from "@/lib/industry/layout";
import { todayTaipei } from "@/components/ui/misc";
import { DAY_MODE, parseHolidays, type DayMode } from "./labels";

/**
 * 報價、案件（訂單）、收款、成本的伺服器動作。
 * 金額、快照、狀態都由資料庫函式計算；這裡只負責權限檢查、輸入檢查、操作紀錄。
 */

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);

async function auth(form: FormData, action: string, permission?: string) {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "order", ...(permission ? { permission } : {}) }, action);
  return { slug, r };
}
function audit(ctx: TenantContext, action: string, targetType: string, targetId: string, summary: string, before?: unknown, after?: unknown) {
  return writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action, targetType, targetId, summary, before, after });
}
function done(slug: string, message: string): FormResult {
  revalidatePath(`/app/${slug}/order`, "layout");
  revalidatePath(`/app/${slug}/crm`, "layout");
  return { ok: true, message };
}
/** 資料庫函式丟出的中文錯誤直接給使用者看；其他錯誤用通用訊息 */
function dbMessage(e: { message?: string; code?: string } | null, fallback: string) {
  if (!e) return fallback;
  if (e.code === "42501") return "沒有權限（資料庫拒絕）";
  return e.message && /[一-鿿]/.test(e.message) ? e.message : fallback;
}

// ---------------------------------------------------------------------
// 報價
// ---------------------------------------------------------------------
export async function createQuote(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "quote.update");
  if (!r.ok) return { ok: false, message: r.message };
  const customerId = str(form, "customerId");
  if (!customerId) return { ok: false, message: "請選擇客戶" };
  const supabase = await createClient();
  const { data, error } = await supabase.from("quotes").insert({
    tenant_id: r.ctx.tenant.id, customer_id: customerId, title: str(form, "title").slice(0, 80), source: str(form, "source") || "manual", created_by: r.ctx.user.id,
  }).select("id, code").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "quote.update", "quote", data.id, `建立報價 ${data.code}`);
  revalidatePath(`/app/${slug}/order`, "layout");
  redirect(`/app/${slug}/order/quotes/${data.id}`);
}

export async function addQuoteItem(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "quote.update");
  if (!r.ok) return { ok: false, message: r.message };
  const qty = Number(str(form, "quantity") || "1");
  if (!Number.isInteger(qty) || qty < 1 || qty > 999) return { ok: false, message: "數量請輸入 1～999" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("add_quote_item", { p_quote: str(form, "quoteId"), p_plan: str(form, "planId"), p_quantity: qty });
  if (error) return { ok: false, message: dbMessage(error, "加入失敗") };
  await audit(r.ctx, "quote.update", "quote", str(form, "quoteId"), "報價加入項目");
  return done(slug, "已加入");
}

export async function removeQuoteItem(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "quote.update");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { error } = await supabase.rpc("remove_quote_item", { p_item: str(form, "id") });
  if (error) return { ok: false, message: dbMessage(error, "移除失敗") };
  await audit(r.ctx, "quote.update", "quote", str(form, "quoteId"), "報價移除項目");
  return done(slug, "已移除");
}

export async function updateQuote(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "quote.update");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const validUntil = str(form, "validUntil");
  if (validUntil && !isDate(validUntil)) return { ok: false, message: "日期格式不正確" };
  const supabase = await createClient();
  const patch = { title: str(form, "title").slice(0, 80), valid_until: validUntil || null, note: str(form, "note").slice(0, 2000) };
  const { data, error } = await supabase.from("quotes").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "報價已成交或已取消，不能修改" };
  await audit(r.ctx, "quote.update", "quote", id, "修改報價內容", null, patch);
  return done(slug, "已儲存");
}

export async function setQuoteStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "quote.update");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const status = str(form, "status");
  if (!["draft", "sent", "rejected", "cancelled"].includes(status)) return { ok: false, message: "狀態不正確" };
  const supabase = await createClient();
  const { data, error } = await supabase.from("quotes").update({ status }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("code");
  if (error || !data?.length) return { ok: false, message: "報價已成交或已取消，不能修改" };
  await audit(r.ctx, "quote.update", "quote", id, `報價 ${data[0].code} 狀態改為 ${status}`);
  return done(slug, "已更新");
}

export async function convertQuote(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "quote.convert");
  if (!r.ok) return { ok: false, message: r.message };
  const signedOn = str(form, "signedOn");
  if (!isDate(signedOn)) return { ok: false, message: "請選擇簽約日" };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("convert_quote_to_order", { p_quote: str(form, "id"), p_service_start: signedOn });
  if (error || !data) return { ok: false, message: dbMessage(error, "轉案件失敗") };
  await audit(r.ctx, "quote.convert", "order", data as string, "報價成交，建立案件");
  revalidatePath(`/app/${slug}/order`, "layout");
  redirect(`/app/${slug}/order/${data}`);
}

// ---------------------------------------------------------------------
// 案件（訂單）
// ---------------------------------------------------------------------
/** 準備期設定：日曆天／工作天、休假日（只有工作天才扣）、服務月數 */
function parsePrep(form: FormData): { ok: true; dayMode: DayMode; holidays: string[]; serviceMonths: number | null } | { ok: false; message: string } {
  const dayMode = (str(form, "dayMode") || "business") as DayMode;
  if (!(dayMode in DAY_MODE)) return { ok: false, message: "請選擇工作天或日曆天" };
  const holidays = parseHolidays(str(form, "holidays"));
  if (holidays === null) return { ok: false, message: "休假日請用年-月-日，例：2026-12-25, 2027-01-01（最多 120 天）" };
  const sm = str(form, "serviceMonths");
  const serviceMonths = sm ? Number(sm) : null;
  if (serviceMonths !== null && (!Number.isInteger(serviceMonths) || serviceMonths < 1 || serviceMonths > 120)) return { ok: false, message: "服務月數請輸入 1～120" };
  return { ok: true, dayMode, holidays: dayMode === "business" ? holidays : [], serviceMonths };
}

/**
 * 新增成交案件（今日總覽、案件頁的「新增成交案件」）：一張表填完客戶、服務內容、金額、收款狀況。
 * 全部先檢查完才開始寫入。客戶建好但案件失敗 → 回到表單並帶入那位客戶，再送一次不會多建一位。
 */
export async function createClosedCase(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.create");
  if (!r.ok) return { ok: false, message: r.message };
  const { ctx } = r;
  const w = customerWord(ctx);
  const isNew = str(form, "customerMode") === "new";
  let customerId = str(form, "customerId");
  const name = str(form, "name").slice(0, 80);
  if (isNew) {
    const crm = await authorizeTenantAction(slug, { module: "crm" }, "crm.customer");
    if (!crm.ok) return { ok: false, message: crm.message };
    if (!name) return { ok: false, message: `請輸入${w}名稱` };
  } else if (!customerId) return { ok: false, message: `請選擇${w}` };

  const planId = str(form, "planId");
  const title = str(form, "title").slice(0, 80);
  if (!planId) return { ok: false, message: "請選擇服務內容" };
  if (planId === "other" && !title) return { ok: false, message: "請輸入案件名稱" };
  const amount = parseMoney(str(form, "amount"));
  if (!amount) return { ok: false, message: "請輸入正確的成交金額" };
  const signedOn = str(form, "signedOn");
  if (!isDate(signedOn)) return { ok: false, message: "請選擇簽約日" };
  const paid = str(form, "paid");
  if (!["full", "deposit", "none"].includes(paid)) return { ok: false, message: "請選擇收款狀況" };
  const received = paid === "full" ? amount : paid === "deposit" ? parseMoney(str(form, "received")) : 0;
  if (paid === "deposit" && (!received || received >= amount)) return { ok: false, message: "已收金額要大於 0、小於成交金額" };

  const supabase = await createClient();
  const plan: CasePlan | null = planId === "other"
    ? { title, amount, deliverables: [], serviceMonths: null }
    : await resolveCasePlan(supabase, ctx.tenant.id, planId, amount, signedOn);
  if (!plan) return { ok: false, message: "找不到這個服務內容，請重新整理再選" };

  if (isNew) {
    // 已經成交，銷售階段直接放「成交」那一類
    await supabase.rpc("ensure_default_stages", { p_tenant: ctx.tenant.id });
    const { data: won } = await supabase.from("sales_stages").select("id").eq("tenant_id", ctx.tenant.id).eq("status", "active").eq("outcome", "won").order("sort_order").limit(1).maybeSingle();
    const { data, error } = await supabase.from("customers").insert({
      tenant_id: ctx.tenant.id, name, phone: str(form, "phone").slice(0, 30), stage_id: won?.id ?? null, owner_id: ctx.user.id, created_by: ctx.user.id,
    }).select("id").single();
    if (error || !data) return { ok: false, message: `${w}沒有建成功，請再試一次` };
    customerId = data.id;
    await writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "crm.customer", targetType: "customer", targetId: customerId, summary: `新增成交案件時建立${w}「${name}」` });
  } else {
    const { data } = await supabase.from("customers").select("id").eq("id", customerId).eq("tenant_id", ctx.tenant.id).maybeSingle();
    if (!data) return { ok: false, message: `找不到這位${w}，請重新整理再選` };
  }

  const { data: orderId, error } = await supabase.rpc("create_manual_order", {
    p_customer: customerId, p_title: plan.title, p_amount: plan.amount, p_signed_on: signedOn, p_work_days: 25, p_deliverables: plan.deliverables,
    p_day_mode: "business", p_holidays: [], p_service_months: plan.serviceMonths,
  });
  if (error || !orderId) {
    if (isNew) redirect(`/app/${slug}/order/new?customer=${customerId}&failed=1`);
    return { ok: false, message: dbMessage(error, "新增案件失敗") };
  }
  await audit(ctx, "order.create", "order", orderId as string, `新增成交案件「${plan.title}」${formatMoney(plan.amount)}`);

  // 收款：先登記，有「確認收款」權限的人直接確認入帳；沒有權限就留在待確認，由老闆確認
  let note = "created=1";
  if (received) {
    const { data: pay, error: pe } = await supabase.from("payments").insert({
      tenant_id: ctx.tenant.id, order_id: orderId, kind: paid === "full" ? "full" : "deposit", method: "transfer", amount: received, paid_on: todayTaipei(), recorded_by: ctx.user.id,
    }).select("id").single();
    if (pe || !pay) note = "created=payfailed";
    else {
      await audit(ctx, "payment.create", "payment", pay.id, `登記收款 ${formatMoney(received)}（待確認）`);
      if (ctx.permissions.has("payment.confirm")) {
        const { data: ok } = await supabase.from("payments").update({ status: "confirmed" }).eq("id", pay.id).eq("tenant_id", ctx.tenant.id).select("id");
        if (ok?.length) await audit(ctx, "payment.confirm", "payment", pay.id, `確認收款 ${formatMoney(received)}`);
        else note = "created=payfailed";
      }
    }
  }
  revalidatePath(`/app/${slug}`, "layout");
  redirect(`/app/${slug}/order/${orderId}?${note}`, RedirectType.replace);
}

export async function updateOrder(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.update");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const signedOn = str(form, "signedOn");
  const dueOn = str(form, "dueOn");
  const workDaysRaw = str(form, "workDays");
  if ((signedOn && !isDate(signedOn)) || (dueOn && !isDate(dueOn))) return { ok: false, message: "日期格式不正確" };
  const workDays = workDaysRaw ? Number(workDaysRaw) : null;
  if (workDays !== null && (!Number.isInteger(workDays) || workDays < 1 || workDays > 365)) return { ok: false, message: "準備天數請輸入 1～365" };
  const prep = parsePrep(form);
  if (!prep.ok) return { ok: false, message: prep.message };
  const startedOn = str(form, "startedOn");
  if (startedOn && !isDate(startedOn)) return { ok: false, message: "開始營運日格式不正確" };
  const serviceStartOn = str(form, "serviceStartOn");
  if (serviceStartOn && !isDate(serviceStartOn)) return { ok: false, message: "服務開始日格式不正確" };
  const supabase = await createClient();
  const { data: before } = await supabase.from("orders").select("title, signed_on, work_days, day_mode, holidays, service_months, service_start_on, started_on, started_note, due_on, note").eq("id", id).maybeSingle();
  // 有簽約日＋準備天數 → 期限由資料庫自動計算；只填期限 → 用手動期限
  const patch: Record<string, unknown> = {
    title: str(form, "title").slice(0, 80), note: str(form, "note").slice(0, 2000), signed_on: signedOn || null, work_days: workDays,
    day_mode: prep.dayMode, holidays: prep.holidays, service_months: prep.serviceMonths, service_start_on: serviceStartOn || null,
    started_on: startedOn || null, started_note: str(form, "startedNote").slice(0, 200),
  };
  if (!workDays || !signedOn) patch.due_on = dueOn || null;
  const { data, error } = await supabase.from("orders").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "order.update", "order", id, "修改案件", before, patch);
  return done(slug, "已儲存");
}

export async function setDelivered(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.update");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const on = str(form, "on") === "1";
  const supabase = await createClient();
  const { data, error } = await supabase.from("orders").update({ delivered_at: on ? new Date().toISOString() : null }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "order.update", "order", id, on ? "案件結案" : "案件重新開啟");
  return done(slug, on ? "已結案" : "已重新開啟");
}

export async function cancelOrder(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.cancel");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cancel_order", { p_order: str(form, "id") });
  if (error) return { ok: false, message: dbMessage(error, "取消失敗") };
  await audit(r.ctx, "order.cancel", "order", str(form, "id"), "取消案件");
  return done(slug, "已取消");
}

export async function saveDeliverable(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.update");
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({
    label: z.string().min(1, "請輸入項目名稱").max(30),
    target: z.coerce.number().int().min(0).max(9999),
    scheduled: z.coerce.number().int().min(0).max(9999),
    done: z.coerce.number().int().min(0).max(9999),
  }).safeParse({ label: str(form, "label"), target: str(form, "target") || "0", scheduled: str(form, "scheduled") || "0", done: str(form, "done") || "0" });
  if (!p.success) return { ok: false, message: "數量請輸入 0～9999 的整數" };
  const row: { label: string; target_qty: number; scheduled_qty?: number; done_qty?: number } = { label: p.data.label, target_qty: p.data.target, scheduled_qty: p.data.scheduled, done_qty: p.data.done };
  const supabase = await createClient();
  const id = str(form, "id");
  const orderId = str(form, "orderId");
  // 自動計算的項目（社群排程＋逐件紀錄）：數字由系統算，只能改名稱與目標數量
  if (id) {
    const { data: cur } = await supabase.from("order_deliverables").select("auto_source").eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
    if (cur?.auto_source) { delete row.scheduled_qty; delete row.done_qty; }
  }
  const { error } = id
    ? await supabase.from("order_deliverables").update(row).eq("id", id).eq("tenant_id", r.ctx.tenant.id)
    : await supabase.from("order_deliverables").insert({ ...row, tenant_id: r.ctx.tenant.id, order_id: orderId, sort_order: 99 });
  if (error) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "order.update", "order", orderId, `交付進度「${row.label}」：${row.scheduled_qty === undefined ? "（自動計算）" : `排程 ${row.scheduled_qty}、完成 ${row.done_qty}`}／${row.target_qty}`);
  return done(slug, "已儲存");
}

// ---------------------------------------------------------------------
// 交付逐件紀錄（用其他方式交給客戶的，例：用 LINE 傳短影音）
// 同一案件、同一類、同一標題只算一件；交付數字由資料庫自動重算
// ---------------------------------------------------------------------
const DELIVERY_KIND = ["post", "video", "other"] as const;
export async function addDeliveryItem(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.delivery");
  if (!r.ok) return { ok: false, message: r.message };
  const orderId = str(form, "orderId");
  const kind = str(form, "kind");
  const title = str(form, "title");
  const deliveredOn = str(form, "deliveredOn");
  if (!DELIVERY_KIND.includes(kind as (typeof DELIVERY_KIND)[number])) return { ok: false, message: "請選擇類型" };
  if (!title || title.length > 200) return { ok: false, message: "請輸入標題（200 字以內）" };
  if (deliveredOn && !isDate(deliveredOn)) return { ok: false, message: "日期格式不正確" };
  const supabase = await createClient();
  const { error } = await supabase.from("delivery_items").insert({
    tenant_id: r.ctx.tenant.id, order_id: orderId, kind, title, made_on: null, delivered_on: deliveredOn || null, how: deliveredOn ? "other" : "",
    note: str(form, "note").slice(0, 500), created_by: r.ctx.user.id,
  });
  if (error) return { ok: false, message: error.code === "23505" ? "這個案件已經有同一類、同一標題的紀錄（同一件只算一次）" : "資料庫拒絕這次新增" };
  await audit(r.ctx, "order.delivery", "order", orderId, `交付紀錄：新增「${title}」${deliveredOn ? `（${deliveredOn} 交付）` : "（還沒交）"}`);
  return done(slug, "已記錄");
}

export async function setDeliveryItem(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.delivery");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const op = str(form, "op");
  const supabase = await createClient();
  const { data: before } = await supabase.from("delivery_items").select("order_id, title, delivered_on").eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  if (!before) return { ok: false, message: "找不到這筆紀錄" };
  if (op === "delete") {
    const { data, error } = await supabase.from("delivery_items").delete().eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次刪除" };
    await audit(r.ctx, "order.delivery", "order", before.order_id, `交付紀錄：刪除「${before.title}」`, before);
    return done(slug, "已刪除");
  }
  const deliveredOn = op === "deliver" ? (str(form, "deliveredOn") || new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date())) : null;
  if (deliveredOn && !isDate(deliveredOn)) return { ok: false, message: "日期格式不正確" };
  const { data, error } = await supabase.from("delivery_items").update({ delivered_on: deliveredOn, how: deliveredOn ? "other" : "" }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "order.delivery", "order", before.order_id, `交付紀錄：「${before.title}」${deliveredOn ? `標成 ${deliveredOn} 已交付` : "改回還沒交"}`, before, { delivered_on: deliveredOn });
  return done(slug, deliveredOn ? "已標成交付" : "已改回還沒交");
}

// ---------------------------------------------------------------------
// 收款
// ---------------------------------------------------------------------
export async function addPayment(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "payment.create");
  if (!r.ok) return { ok: false, message: r.message };
  const amount = parseMoney(str(form, "amount"));
  if (!amount) return { ok: false, message: "請輸入正確的金額" };
  const last5 = str(form, "last5");
  if (last5 && !/^\d{5}$/.test(last5)) return { ok: false, message: "帳號後五碼請輸入 5 位數字" };
  const paidOn = str(form, "paidOn");
  if (paidOn && !isDate(paidOn)) return { ok: false, message: "日期格式不正確" };
  const kind = ["deposit", "final", "full", "other"].includes(str(form, "kind")) ? str(form, "kind") : "full";
  const method = ["transfer", "cash", "card", "other"].includes(str(form, "method")) ? str(form, "method") : "transfer";
  const supabase = await createClient();
  const orderId = str(form, "orderId");
  const { data, error } = await supabase.from("payments").insert({
    tenant_id: r.ctx.tenant.id, order_id: orderId, kind, method, amount, account_last5: last5 || null, paid_on: paidOn || null, note: str(form, "note").slice(0, 500), recorded_by: r.ctx.user.id,
  }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "payment.create", "payment", data.id, `登記收款 ${formatMoney(amount)}（待確認）`);
  return done(slug, "已登記，等待確認入帳");
}

export async function setPaymentStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "payment.confirm", "payment.confirm");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const status = str(form, "status");
  if (!["confirmed", "rejected", "pending"].includes(status)) return { ok: false, message: "狀態不正確" };
  const supabase = await createClient();
  const { data, error } = await supabase.from("payments").update({ status }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("amount");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "payment.confirm", "payment", id, `${status === "confirmed" ? "確認收款" : status === "rejected" ? "退回收款" : "收款改回待確認"} ${formatMoney(data[0].amount)}`);
  return done(slug, status === "confirmed" ? "已確認入帳" : "已更新");
}

// ---------------------------------------------------------------------
// 成本（需要「合作夥伴與分潤設定」權限）
// ---------------------------------------------------------------------
export async function addCost(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "cost.update", "revenue.manage");
  if (!r.ok) return { ok: false, message: r.message };
  const amount = parseMoney(str(form, "amount"));
  if (!amount) return { ok: false, message: "請輸入正確的金額" };
  const spentOn = str(form, "spentOn");
  if (!isDate(spentOn)) return { ok: false, message: "請選擇日期" };
  const category = str(form, "category") || "其他";
  const supabase = await createClient();
  const orderId = str(form, "orderId");
  const { error } = await supabase.from("order_costs").insert({
    tenant_id: r.ctx.tenant.id, order_id: orderId, spent_on: spentOn, category: category.slice(0, 20), amount, note: str(form, "note").slice(0, 200), recorded_by: r.ctx.user.id,
  });
  if (error) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "cost.update", "order", orderId, `記錄成本 ${category} ${formatMoney(amount)}`);
  return done(slug, "已記錄成本");
}

export async function voidCost(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "cost.update", "revenue.manage");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data, error } = await supabase.from("order_costs").update({ status: "void" }).eq("id", str(form, "id")).eq("tenant_id", r.ctx.tenant.id).select("order_id, amount");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "cost.update", "order", data[0].order_id, `作廢成本 ${formatMoney(data[0].amount)}`);
  return done(slug, "已作廢");
}

// ---------------------------------------------------------------------
// 我們公司的案件：指定付清後要開通功能的商家（只有平台管理員）
// ---------------------------------------------------------------------
export async function setBuyer(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "order.update");
  if (!r.ok) return { ok: false, message: r.message };
  if (!r.ctx.tenant.isPlatform || !r.ctx.user.isPlatformAdmin) return { ok: false, message: "只有平台管理員可以設定" };
  const orderId = str(form, "id");
  const buyer = str(form, "buyer");
  if (!buyer) return { ok: false, message: "請選擇商家" };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_order_buyer", { p_order: orderId, p_buyer: buyer });
  if (error) return { ok: false, message: dbMessage(error, "設定失敗") };
  await audit(r.ctx, "order.update", "order", orderId, "指定付清後開通功能的商家", null, { buyer_tenant_id: buyer });
  revalidatePath(`/admin/tenants/${buyer}`);
  return done(slug, "已設定。案件付清時會自動開通（已付清的話現在就開通了）。");
}
