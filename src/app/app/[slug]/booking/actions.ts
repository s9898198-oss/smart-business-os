"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { authorizeTenantAction, type TenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import type { FormResult } from "@/components/ui/action-form";
import { parseMoney } from "@/lib/pricing";
import { dayKey } from "@/components/ui/misc";
import { sendPendingBookingEmails } from "@/lib/booking-mail";

/**
 * 預約的伺服器動作。三道防線：這裡先檢查「角色可用預約＋授權有效（＋設定權限）」→ 以使用者身分呼叫資料庫函式（RLS、函式再擋）→ 寫操作紀錄。
 * 防撞期、可約時段一律由資料庫算，這裡不自己判斷。
 */
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const num = (f: FormData, k: string, d = 0) => { const n = Number(str(f, k)); return Number.isFinite(n) ? n : d; };

async function auth(form: FormData, action: string, opts: { setup?: boolean; module?: string } = {}) {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: opts.module ?? "booking", ...(opts.setup ? { permission: "booking.setup" } : {}) }, action);
  return { slug, r };
}
function audit(ctx: TenantContext, action: string, targetType: string, targetId: string, summary: string) {
  return writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action, targetType, targetId, summary });
}
const fail = (e: { message: string } | null, fallback: string): FormResult => ({ ok: false, message: e?.message && /[一-鿿]/.test(e.message) ? e.message : fallback });
function done(slug: string, message: string): FormResult {
  revalidatePath(`/app/${slug}`, "layout");
  return { ok: true, message };
}

// ---------------------------------------------------------------------
// 預約：建立、改期、確認／取消／未到
// ---------------------------------------------------------------------
export async function createBooking(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.create");
  if (!r.ok) return { ok: false, message: r.message };
  const services = str(form, "services").split(",").filter(Boolean);
  const customer = str(form, "customer");
  const name = str(form, "name"), phone = str(form, "phone");
  if (!customer && !name) return { ok: false, message: "請選顧客，或填寫新顧客的姓名" };
  const db = await createClient();
  const { data, error } = await db.rpc("book_appointment", {
    p_tenant: r.ctx.tenant.id, p_customer: customer || null, p_new_name: name, p_new_phone: phone, p_staff: str(form, "staff"),
    p_starts_at: str(form, "start"), p_services: services, p_note: str(form, "note").slice(0, 500), p_idem: str(form, "idem") || null,
    p_source: str(form, "source") || "staff", p_pending: false,
  });
  if (error) return fail(error, "建立失敗，請重新選擇時段");
  const res = data as { id: string; code: string; customer_match: string };
  await audit(r.ctx, "booking.create", "appointment", res.id, `建立預約 ${res.code}`);
  await sendPendingBookingEmails(r.ctx.tenant.id);
  revalidatePath(`/app/${slug}`, "layout");
  redirect(`/app/${slug}/booking?d=${dayKey(str(form, "start"))}&a=${res.id}${res.customer_match === "phone" ? "&matched=1" : ""}`);
}

export async function rescheduleBooking(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.reschedule");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const db = await createClient();
  const { error } = await db.rpc("reschedule_appointment", { p_id: id, p_staff: str(form, "staff"), p_starts_at: str(form, "start") });
  if (error) return fail(error, "改期失敗，原預約保留不變");
  await audit(r.ctx, "booking.reschedule", "appointment", id, "改期");
  await sendPendingBookingEmails(r.ctx.tenant.id);
  revalidatePath(`/app/${slug}`, "layout");
  redirect(`/app/${slug}/booking?d=${dayKey(str(form, "start"))}&a=${id}`);
}

export async function setBookingStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.status");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id"), status = str(form, "status");
  if (!["booked", "cancelled", "no_show"].includes(status)) return { ok: false, message: "狀態不正確" };
  const db = await createClient();
  const { error } = await db.rpc("set_appointment_status", { p_id: id, p_status: status, p_reason: str(form, "reason").slice(0, 200) });
  if (error) return fail(error, "更新失敗");
  await audit(r.ctx, "booking.status", "appointment", id, `預約狀態 → ${status}`);
  await sendPendingBookingEmails(r.ctx.tenant.id);
  return done(slug, status === "booked" ? "已確認預約" : status === "cancelled" ? "已取消，時段已釋出" : "已標記未到");
}

// ---------------------------------------------------------------------
// 服務項目
// ---------------------------------------------------------------------
const serviceSchema = z.object({
  name: z.string().min(1, "請輸入服務名稱").max(60),
  category: z.string().max(30),
  description: z.string().max(300),
  duration_min: z.number().int().min(5, "服務時間至少 5 分鐘").max(720),
  buffer_min: z.number().int().min(0).max(240),
});

export async function saveService(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.service", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const p = serviceSchema.safeParse({ name: str(form, "name"), category: str(form, "category"), description: str(form, "description"), duration_min: num(form, "duration_min"), buffer_min: num(form, "buffer_min") });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const price = parseMoney(str(form, "price") || "0");
  if (price === null || price < 0) return { ok: false, message: "價格格式不正確" };
  const id = str(form, "id");
  const row = { ...p.data, price, is_addon: form.get("is_addon") === "on", online: form.get("online") === "on" };
  const db = await createClient();
  const q = id ? db.from("booking_services").update(row).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id").single()
    : db.from("booking_services").insert({ ...row, tenant_id: r.ctx.tenant.id }).select("id").single();
  const { data, error } = await q;
  if (error || !data) return fail(error, "儲存失敗");
  // 誰會做：不勾＝所有人都能做
  const staff = form.getAll("staff").map(String).filter(Boolean);
  await db.from("service_staff").delete().eq("service_id", data.id);
  if (staff.length) {
    const { error: e2 } = await db.from("service_staff").insert(staff.map((s) => ({ tenant_id: r.ctx.tenant.id, service_id: data.id, staff_id: s })));
    if (e2) return fail(e2, "服務已儲存，但服務人員設定失敗");
  }
  const resource = str(form, "resource");
  await db.from("service_resources").delete().eq("service_id", data.id);
  if (resource) await db.from("service_resources").insert({ tenant_id: r.ctx.tenant.id, service_id: data.id, resource_id: resource });
  await audit(r.ctx, "booking.service", "booking_service", data.id, `${id ? "修改" : "新增"}服務 ${p.data.name}`);
  return done(slug, id ? "已更新服務" : "已新增服務");
}

export async function archiveService(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.service", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const db = await createClient();
  const archived = str(form, "restore") !== "1";
  const { error } = await db.from("booking_services").update({ status: archived ? "archived" : "active" }).eq("id", str(form, "id")).eq("tenant_id", r.ctx.tenant.id);
  if (error) return fail(error, "更新失敗");
  return done(slug, archived ? "已下架，既有預約不受影響" : "已重新上架");
}

export async function saveResource(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.resource", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const name = str(form, "name").slice(0, 40);
  if (!name) return { ok: false, message: "請輸入名稱，例如：美睫床" };
  const db = await createClient();
  const { error } = await db.from("booking_resources").insert({ tenant_id: r.ctx.tenant.id, name, capacity: Math.max(1, Math.min(20, num(form, "capacity", 1))) });
  if (error) return fail(error, "新增失敗");
  return done(slug, "已新增共用設備");
}

// ---------------------------------------------------------------------
// 人員、班表、休假、營業時間、預約規則
// ---------------------------------------------------------------------
export async function saveStaff(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.staff", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const name = str(form, "display_name").slice(0, 40);
  if (!name) return { ok: false, message: "請輸入稱呼" };
  const id = str(form, "id");
  const row = { display_name: name, title: str(form, "title").slice(0, 30), user_id: str(form, "user_id") || null, accepts_online: form.get("accepts_online") === "on" };
  const db = await createClient();
  const { error } = id ? await db.from("staff_members").update(row).eq("id", id).eq("tenant_id", r.ctx.tenant.id)
    : await db.from("staff_members").insert({ ...row, tenant_id: r.ctx.tenant.id });
  if (error) return fail(error, error.code === "23505" ? "這個帳號已經是服務人員了" : "儲存失敗");
  await audit(r.ctx, "booking.staff", "staff_member", id || name, `${id ? "修改" : "新增"}服務人員 ${name}`);
  return done(slug, id ? "已更新" : "已新增服務人員");
}

export async function archiveStaff(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.staff", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const db = await createClient();
  const { error } = await db.from("staff_members").update({ status: str(form, "restore") === "1" ? "active" : "archived" }).eq("id", str(form, "id")).eq("tenant_id", r.ctx.tenant.id);
  if (error) return fail(error, "更新失敗");
  return done(slug, "已更新");
}

/** 一位人員一週的班表：每天一段（空白＝休息）。整週覆蓋。 */
export async function saveShifts(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.shift", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const staff = str(form, "staff");
  const rows: { tenant_id: string; staff_id: string; weekday: number; start_time: string; end_time: string }[] = [];
  for (let d = 0; d < 7; d++) {
    const a = str(form, `s${d}`), b = str(form, `e${d}`);
    if (!a && !b) continue;
    if (!a || !b || b <= a) return { ok: false, message: `${["週日", "週一", "週二", "週三", "週四", "週五", "週六"][d]}的上下班時間不正確` };
    rows.push({ tenant_id: r.ctx.tenant.id, staff_id: staff, weekday: d, start_time: a, end_time: b });
  }
  const db = await createClient();
  const { error: e1 } = await db.from("staff_shifts").delete().eq("tenant_id", r.ctx.tenant.id).eq("staff_id", staff);
  if (e1) return fail(e1, "儲存失敗");
  if (rows.length) { const { error } = await db.from("staff_shifts").insert(rows); if (error) return fail(error, "儲存失敗"); }
  await audit(r.ctx, "booking.shift", "staff_member", staff, "更新班表");
  return done(slug, "已儲存班表（已有的預約不受影響）");
}

export async function addTimeOff(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.timeoff", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const day = str(form, "day"), a = str(form, "start") || "00:00", b = str(form, "end") || "23:59";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || b <= a) return { ok: false, message: "請填寫正確的日期與時間" };
  const db = await createClient();
  const { error } = await db.from("staff_time_off").insert({
    tenant_id: r.ctx.tenant.id, staff_id: str(form, "staff"), kind: str(form, "kind") === "extra" ? "extra" : "off",
    starts_at: new Date(`${day}T${a}:00+08:00`).toISOString(), ends_at: new Date(`${day}T${b}:00+08:00`).toISOString(), note: str(form, "note").slice(0, 60),
  });
  if (error) return fail(error, "新增失敗");
  return done(slug, "已加入。已經約在這段時間的預約不會自動取消，請到預約總表確認。");
}

export async function deleteTimeOff(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.timeoff", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const db = await createClient();
  const { error } = await db.from("staff_time_off").delete().eq("id", str(form, "id")).eq("tenant_id", r.ctx.tenant.id);
  if (error) return fail(error, "刪除失敗");
  return done(slug, "已刪除");
}

export async function saveHours(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.hours", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const rows: { tenant_id: string; weekday: number; open_time: string; close_time: string }[] = [];
  for (let d = 0; d < 7; d++) {
    const a = str(form, `o${d}`), b = str(form, `c${d}`);
    if (!a && !b) continue;
    if (!a || !b || b <= a) return { ok: false, message: "營業時間不正確" };
    rows.push({ tenant_id: r.ctx.tenant.id, weekday: d, open_time: a, close_time: b });
  }
  const db = await createClient();
  const { error: e1 } = await db.from("business_hours").delete().eq("tenant_id", r.ctx.tenant.id);
  if (e1) return fail(e1, "儲存失敗");
  if (rows.length) { const { error } = await db.from("business_hours").insert(rows); if (error) return fail(error, "儲存失敗"); }
  return done(slug, rows.length ? "已儲存營業時間" : "已清除營業時間（只看各人員班表）");
}

export async function saveSettings(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.settings", { setup: true });
  if (!r.ok) return { ok: false, message: r.message };
  const row = {
    slot_step_min: [5, 10, 15, 20, 30, 60].includes(num(form, "slot_step_min")) ? num(form, "slot_step_min") : 15,
    min_notice_min: Math.max(0, Math.min(10080, num(form, "min_notice_min", 60))),
    max_days_ahead: Math.max(1, Math.min(365, num(form, "max_days_ahead", 60))),
    change_cutoff_hours: Math.max(0, Math.min(168, num(form, "change_cutoff_hours", 24))),
    online_requires_confirm: form.get("online_requires_confirm") === "on",
    address: str(form, "address").slice(0, 120), rules_text: str(form, "rules_text").slice(0, 1000),
    ...(form.has("public_toggle") ? { public_enabled: form.get("public_enabled") === "on" } : {}),
  };
  const db = await createClient();
  const { error } = await db.from("booking_settings").upsert({ tenant_id: r.ctx.tenant.id, ...row }, { onConflict: "tenant_id" });
  if (error) return fail(error, "儲存失敗");
  await audit(r.ctx, "booking.settings", "booking_settings", r.ctx.tenant.id, "更新預約規則");
  return done(slug, "已儲存");
}

// ---------------------------------------------------------------------
// 線上預約連結（B2）
// ---------------------------------------------------------------------
export async function createLink(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.link", { setup: true, module: "booking_page" });
  if (!r.ok) return { ok: false, message: r.message };
  const label = str(form, "label").slice(0, 60);
  if (!label) return { ok: false, message: "請替這個連結取個名字，例如：IG 短影音｜短甲選色" };
  const db = await createClient();
  const { data, error } = await db.from("booking_links").insert({
    tenant_id: r.ctx.tenant.id, label, channel: str(form, "channel") || "direct", campaign: str(form, "campaign").slice(0, 60),
    content_title: str(form, "content_title").slice(0, 80), content_url: str(form, "content_url").slice(0, 300),
    service_ids: form.getAll("services").map(String).filter(Boolean), staff_id: str(form, "staff") || null, created_by: r.ctx.user.id,
  }).select("id").single();
  if (error || !data) return fail(error, "建立失敗");
  await audit(r.ctx, "booking.link", "booking_link", data.id, `建立預約連結 ${label}`);
  return done(slug, "已建立連結，可以複製貼到貼文、限動或私訊");
}

export async function archiveLink(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.link", { setup: true, module: "booking_page" });
  if (!r.ok) return { ok: false, message: r.message };
  const db = await createClient();
  const { error } = await db.from("booking_links").update({ status: str(form, "restore") === "1" ? "active" : "archived" }).eq("id", str(form, "id")).eq("tenant_id", r.ctx.tenant.id);
  if (error) return fail(error, "更新失敗");
  return done(slug, "已更新");
}

export async function markNotificationsRead(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.notify");
  if (!r.ok) return { ok: false, message: r.message };
  const db = await createClient();
  await db.from("booking_notifications").update({ read_at: new Date().toISOString() }).eq("tenant_id", r.ctx.tenant.id).eq("audience", "shop").is("read_at", null);
  return done(slug, "已全部標為已讀");
}

/** 開關線上預約頁。第一次打開時自動建立一條「店家預約頁」通用連結。 */
export async function setPublicEnabled(_: FormResult, form: FormData): Promise<FormResult> {
  const { slug, r } = await auth(form, "booking.public", { setup: true, module: "booking_page" });
  if (!r.ok) return { ok: false, message: r.message };
  const on = str(form, "on") === "1";
  const db = await createClient();
  const { error } = await db.from("booking_settings").upsert({ tenant_id: r.ctx.tenant.id, public_enabled: on }, { onConflict: "tenant_id" });
  if (error) return fail(error, "更新失敗");
  if (on) {
    const { count } = await db.from("booking_links").select("id", { count: "exact", head: true }).eq("tenant_id", r.ctx.tenant.id);
    if (!count) await db.from("booking_links").insert({ tenant_id: r.ctx.tenant.id, label: "店家預約頁", channel: "direct", created_by: r.ctx.user.id });
  }
  await audit(r.ctx, "booking.public", "booking_settings", r.ctx.tenant.id, on ? "開放線上預約" : "關閉線上預約");
  return done(slug, on ? "線上預約已開放" : "線上預約已關閉，所有連結暫時無法預約");
}
