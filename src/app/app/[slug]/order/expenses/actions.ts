"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorizeTenantAction, type TenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { formatMoney, parseMoney } from "@/lib/pricing";
import type { FormResult } from "@/components/ui/action-form";
import { CORRECTED } from "../labels";

/** 公司費用與訂閱。需要「合作夥伴與分潤設定」權限（預設只有老闆）；以使用者身分寫入，RLS 與資料庫函式再檢查一次。 */
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const KINDS = ["ad", "subscription", "topup", "other"] as const;
const ALLOC = ["company", "case", "shared"] as const;
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());

async function auth(form: FormData, action: string) {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "order", permission: "revenue.manage" }, action);
  return { slug, r };
}
const audit = (ctx: TenantContext, action: string, summary: string, targetId?: string, before?: unknown, after?: unknown) =>
  writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action, targetType: targetId ? "company_expense" : undefined, targetId, summary, before, after });
// 今日總覽也有本月公司成本／利潤（業主 12/13），一起更新
const done = (slug: string, message: string): FormResult => { revalidatePath(`/app/${slug}/order`, "layout"); revalidatePath(`/app/${slug}`); return { ok: true, message }; };
const dbMsg = (e: { message?: string; code?: string } | null, fb: string) => !e ? fb : e.code === "42501" ? "沒有權限（資料庫拒絕）" : e.message && /[一-鿿]/.test(e.message) ? e.message : fb;

export async function addExpense(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "expense.add");
  if (!r.ok) return { ok: false, message: r.message };
  const kind = str(form, "kind"), allocation = str(form, "allocation") || "company", paidOn = str(form, "paidOn");
  const amount = parseMoney(str(form, "amount"));
  if (!KINDS.includes(kind as (typeof KINDS)[number])) return { ok: false, message: "請選支出類型" };
  if (!ALLOC.includes(allocation as (typeof ALLOC)[number])) return { ok: false, message: "請選歸屬" };
  if (!isDate(paidOn)) return { ok: false, message: "請選日期" };
  if (!amount || amount <= 0) return { ok: false, message: "請填大於 0 的金額" };
  const status = str(form, "status") === "expected" ? "expected" : "paid";
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("add_company_expense", {
    p_tenant: r.ctx.tenant.id, p_kind: kind, p_vendor: str(form, "vendor"), p_paid_on: paidOn, p_amount: amount, p_status: status,
    p_allocation: allocation, p_order: allocation === "case" ? str(form, "orderId") || null : null, p_note: str(form, "note"),
    p_vendor_cut: kind === "ad" && form.get("vendorCut") === "on",
  });
  if (error) return { ok: false, message: dbMsg(error, "資料庫拒絕這次新增") };
  await audit(r.ctx, "expense.add", `新增支出 ${str(form, "vendor") || kind} ${formatMoney(amount)}（${paidOn}${status === "expected" ? "，預計扣款" : ""}）`, data as string);
  done(slug, "已記錄");
  // 從今日總覽「＋新增支出」來的：記錄後回總覽，看當月更新後的數字
  if (str(form, "back") === "home") redirect(`/app/${slug}?expense=${paidOn.slice(0, 7)}${status === "expected" ? "&expected=1" : ""}`);
  return { ok: true, message: "已記錄" };
}

/** 作廢、標成已付、改歸屬 */
export async function setExpense(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "expense.update");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id"), op = str(form, "op");
  const supabase = await createClient();
  const { data: before } = await supabase.from("company_expenses").select("vendor, amount, status, allocation, order_id, paid_on").eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  if (!before) return { ok: false, message: "找不到這筆支出" };
  let patch: Record<string, unknown>;
  if (op === "void") patch = { status: "void" };
  else if (op === "paid") patch = { status: "paid", paid_on: isDate(str(form, "paidOn")) ? str(form, "paidOn") : before.paid_on };
  else if (op === "allocation") {
    const allocation = str(form, "allocation");
    if (!ALLOC.includes(allocation as (typeof ALLOC)[number])) return { ok: false, message: "請選歸屬" };
    const orderId = allocation === "case" ? str(form, "orderId") : "";
    if (allocation === "case" && !orderId) return { ok: false, message: "選了「歸某一個案件」就要指定是哪一案" };
    patch = { allocation, order_id: orderId || null };
  } else return { ok: false, message: "不支援的操作" };
  const { data, error } = await supabase.from("company_expenses").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: dbMsg(error, "資料庫拒絕這次修改") };
  await audit(r.ctx, "expense.update", `支出 ${before.vendor} ${formatMoney(before.amount)}：${op === "void" ? "作廢" : op === "paid" ? "標成已付" : "改歸屬"}`, id, before, patch);
  return done(slug, op === "void" ? "已作廢" : "已儲存");
}

/**
 * 修改一筆支出（業主 12/17：輸入錯了卻只有「作廢」，沒有編輯鍵）。
 * 日期、歸屬、案件、備註、狀態 → 直接改這一筆。
 * 金額、類型、廠商 → 資料庫不讓直接改（明細必須等於總額），所以「作廢舊的＋用正確內容記一筆新的」，
 * 舊的留著、畫面標「已更正」，操作紀錄看得到改前改後。新的那筆寫不進去就把舊的狀態還原，不會少記或多記。
 */
export async function editExpense(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "expense.edit");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const supabase = await createClient();
  const { data: before } = await supabase.from("company_expenses")
    .select("kind, vendor, paid_on, amount, status, allocation, order_id, subscription_id, note, company_expense_items(label)")
    .eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  if (!before) return { ok: false, message: "找不到這筆支出" };
  if (before.status === "void") return { ok: false, message: "這筆已經作廢，不能再改" };

  const kind = str(form, "kind"), allocation = str(form, "allocation"), paidOn = str(form, "paidOn");
  const vendor = str(form, "vendor").slice(0, 60), note = str(form, "note").slice(0, 500);
  const amount = parseMoney(str(form, "amount"));
  if (!KINDS.includes(kind as (typeof KINDS)[number])) return { ok: false, message: "請選支出類型" };
  if (!ALLOC.includes(allocation as (typeof ALLOC)[number])) return { ok: false, message: "請選歸屬" };
  if (!isDate(paidOn)) return { ok: false, message: "請選日期" };
  if (!amount || amount <= 0) return { ok: false, message: "請填大於 0 的金額" };
  const orderId = allocation === "case" ? str(form, "orderId") : "";
  if (allocation === "case" && !orderId) return { ok: false, message: "選了「歸某一個案件」就要指定是哪一案" };
  const status = str(form, "status") === "expected" ? "expected" : "paid";
  const hadCut = (before.company_expense_items ?? []).some((i: { label: string }) => i.label === "實際媒體費");
  const vendorCut = kind === "ad" && form.get("vendorCut") === "on";

  const after = { kind, vendor, paid_on: paidOn, amount, status, allocation, order_id: orderId || null, note };
  const label = `${before.vendor || kind} ${formatMoney(before.amount)}`;
  const needsNew = kind !== before.kind || vendor !== before.vendor || amount !== before.amount || vendorCut !== hadCut;

  if (!needsNew) {
    const patch = { paid_on: paidOn, status, allocation, order_id: orderId || null, note };
    if (Object.entries(patch).every(([k, v]) => (before as Record<string, unknown>)[k] === v)) return { ok: true, message: "沒有改到任何內容" };
    const { data, error } = await supabase.from("company_expenses").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: dbMsg(error, "資料庫拒絕這次修改") };
    await audit(r.ctx, "expense.edit", `修改支出 ${label}`, id, before, patch);
    return done(slug, "已儲存");
  }

  // 金額／類型／廠商改了：先作廢舊的，再記正確的一筆；新的寫不進去就還原
  const { data: voided, error: vErr } = await supabase.from("company_expenses").update({ status: "void", note: `${CORRECTED}${before.note}`.slice(0, 500) }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).neq("status", "void").select("id");
  if (vErr || !voided?.length) return { ok: false, message: dbMsg(vErr, "資料庫拒絕這次修改") };
  const { data: newId, error } = await supabase.rpc("add_company_expense", {
    p_tenant: r.ctx.tenant.id, p_kind: kind, p_vendor: vendor, p_paid_on: paidOn, p_amount: amount, p_status: status,
    p_allocation: allocation, p_order: orderId || null, p_subscription: before.subscription_id, p_note: note, p_vendor_cut: vendorCut,
  });
  if (error) {
    await supabase.from("company_expenses").update({ status: before.status, note: before.note }).eq("id", id).eq("tenant_id", r.ctx.tenant.id);
    return { ok: false, message: dbMsg(error, "資料庫拒絕這次修改，原本那筆沒有動") };
  }
  await audit(r.ctx, "expense.edit", `更正支出 ${label} → ${vendor || kind} ${formatMoney(amount)}（舊的那筆作廢，換成新的一筆）`, newId as string, { id, ...before }, after);
  return done(slug, "已更正");
}

export async function saveSubscription(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "subscription.save");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const amountRaw = str(form, "amount");
  const amount = amountRaw ? parseMoney(amountRaw) : null;
  if (amountRaw && (!amount || amount <= 0)) return { ok: false, message: "金額格式不正確" };
  const dayRaw = str(form, "chargeDay");
  const chargeDay = dayRaw ? Number(dayRaw) : null;
  if (chargeDay !== null && (!Number.isInteger(chargeDay) || chargeDay < 1 || chargeDay > 31)) return { ok: false, message: "扣款日要在 1 到 31 之間" };
  const cycle = str(form, "cycle") === "yearly" ? "yearly" : "monthly";
  const supabase = await createClient();
  if (id) {
    const patch: Record<string, unknown> = { amount, charge_day: chargeDay, cycle, note: str(form, "note").slice(0, 500), assumed: false };
    if (str(form, "status")) patch.status = str(form, "status") === "paused" ? "paused" : "active";
    const { data, error } = await supabase.from("company_subscriptions").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("name");
    if (error || !data?.length) return { ok: false, message: dbMsg(error, "資料庫拒絕這次修改") };
    await audit(r.ctx, "subscription.save", `修改訂閱 ${data[0].name}`, id, undefined, patch);
    return done(slug, "已儲存");
  }
  const name = str(form, "name");
  if (!name) return { ok: false, message: "請填訂閱名稱" };
  const { error } = await supabase.from("company_subscriptions").insert({
    tenant_id: r.ctx.tenant.id, name: name.slice(0, 60), vendor: str(form, "vendor").slice(0, 60), amount, cycle, charge_day: chargeDay,
    started_on: isDate(str(form, "startedOn")) ? str(form, "startedOn") : null, note: str(form, "note").slice(0, 500), created_by: r.ctx.user.id,
  });
  if (error) return { ok: false, message: dbMsg(error, "資料庫拒絕這次新增") };
  await audit(r.ctx, "subscription.save", `新增訂閱 ${name}`);
  return done(slug, "已新增");
}

/** 訂閱扣款了：記一筆已付的支出（金額＝訂閱金額，日期預設下一次扣款日或今天） */
export async function chargeSubscription(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "subscription.charge");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data: s } = await supabase.from("company_subscriptions").select("id, name, vendor, amount, charge_day, cycle, started_on, assumed").eq("id", str(form, "id")).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  if (!s) return { ok: false, message: "找不到這筆訂閱" };
  const amount = str(form, "amount") ? parseMoney(str(form, "amount")) : s.amount;
  if (!amount || amount <= 0) return { ok: false, message: "這筆訂閱還沒有金額，請先填上實際扣了多少" };
  const paidOn = isDate(str(form, "paidOn")) ? str(form, "paidOn") : today();
  const { data: dup } = await supabase.from("company_expenses").select("id").eq("tenant_id", r.ctx.tenant.id).eq("subscription_id", s.id).eq("paid_on", paidOn).neq("status", "void").limit(1);
  if (dup?.length) return { ok: false, message: `${paidOn} 這筆已經記過了` };
  const { data, error } = await supabase.rpc("add_company_expense", {
    p_tenant: r.ctx.tenant.id, p_kind: "subscription", p_vendor: s.vendor || s.name, p_paid_on: paidOn, p_amount: amount, p_subscription: s.id, p_note: s.name,
  });
  if (error) return { ok: false, message: dbMsg(error, "資料庫拒絕這次新增") };
  if (s.assumed && str(form, "amount")) await supabase.from("company_subscriptions").update({ amount, assumed: false }).eq("id", s.id);
  await audit(r.ctx, "subscription.charge", `訂閱 ${s.name} 扣款 ${formatMoney(amount)}（${paidOn}）`, data as string);
  return done(slug, "已記錄這次扣款");
}
