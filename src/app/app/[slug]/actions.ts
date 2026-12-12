"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authorizeTenantAction } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { createInvitation } from "@/lib/invitations";

export type ActionResult = { ok: boolean; message: string; link?: string; mailed?: boolean; data?: unknown } | undefined;

const phoneSchema = z.string().trim().regex(/^[0-9+\-() #]{6,20}$/, "電話格式不正確");

/**
 * 修改商家聯絡電話。
 * 「商家設定」頁與「權限測試」頁呼叫的都是這一個伺服器功能。
 */
export async function updateContactPhone(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const auth = await authorizeTenantAction(slug, { permission: "settings.manage" }, "tenant.update");
  if (!auth.ok) return { ok: false, message: auth.message };
  const phone = phoneSchema.safeParse(form.get("phone"));
  if (!phone.success) return { ok: false, message: phone.error.issues[0].message };
  const { ctx } = auth;
  // 第一道防線：以使用者身分寫入，資料庫 RLS 會再檢查一次權限
  const supabase = await createClient();
  const { data, error } = await supabase.from("tenants").update({ contact_phone: phone.data }).eq("id", ctx.tenant.id).select("contact_phone");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({
    tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "tenant.update", targetType: "tenant", targetId: ctx.tenant.id,
    summary: `聯絡電話改為 ${phone.data}`, before: { contact_phone: ctx.tenant.contactPhone }, after: { contact_phone: phone.data },
  });
  revalidatePath(`/app/${slug}`, "layout");
  return { ok: true, message: `成功：聯絡電話已改為 ${phone.data}` };
}

const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export async function updateSettings(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const auth = await authorizeTenantAction(slug, { permission: "settings.manage" }, "tenant.update");
  if (!auth.ok) return { ok: false, message: auth.message };
  const { ctx } = auth;
  const parsed = z.object({
    name: z.string().trim().min(1, "請輸入商家名稱").max(80),
    phone: z.union([z.literal(""), phoneSchema]),
    email: z.union([z.literal(""), z.email("Email 格式不正確")]),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "主色格式不正確").optional(),
  }).safeParse({ name: form.get("name"), phone: String(form.get("phone") ?? "").trim(), email: String(form.get("email") ?? "").trim(), color: form.get("color") ?? undefined });
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0].message };

  const supabase = await createClient();
  const after = { name: parsed.data.name, contact_phone: parsed.data.phone || null, contact_email: parsed.data.email || null };
  const { data, error } = await supabase.from("tenants").update(after).eq("id", ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };

  // 主色、標誌只有平台自己的工作區能在這裡改（業主 12/13：商家不需要這個功能；商家的由平台後台設定）
  const canBrand = ctx.tenant.isPlatform;
  const branding: { primary_color?: string; logo_path?: string } = canBrand && parsed.data.color ? { primary_color: parsed.data.color } : {};
  const file = canBrand ? (form.get("logo") as File | null) : null;
  if (file && file.size > 0) {
    const ext = LOGO_TYPES[file.type];
    if (!ext || file.size > 512 * 1024) return { ok: false, message: "標誌只接受 500 KB 以內的 PNG、JPG 或 WebP" };
    const path = `${ctx.tenant.id}/logo-${Date.now()}.${ext}`;
    const { error: upErr } = await createAdminClient().storage.from("tenant-logos").upload(path, file, { contentType: file.type });
    if (upErr) return { ok: false, message: "標誌上傳失敗" };
    branding.logo_path = path;
  }
  if (Object.keys(branding).length) await supabase.from("tenant_branding").update(branding).eq("tenant_id", ctx.tenant.id);
  await writeAudit({
    tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "tenant.update", targetType: "tenant", targetId: ctx.tenant.id,
    summary: "修改商家設定",
    before: { name: ctx.tenant.name, contact_phone: ctx.tenant.contactPhone, contact_email: ctx.tenant.contactEmail, ...(branding.primary_color ? { primary_color: ctx.tenant.primaryColor } : {}) },
    after: { ...after, ...branding },
  });
  revalidatePath(`/app/${slug}`, "layout");
  return { ok: true, message: "已儲存" };
}

export async function createTestRecord(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const moduleKey = String(form.get("module"));
  const auth = await authorizeTenantAction(slug, { module: moduleKey }, "test_record.create");
  if (!auth.ok) return { ok: false, message: auth.message };
  const content = String(form.get("content") ?? "").trim();
  if (!content || content.length > 200) return { ok: false, message: "內容請輸入 1～200 個字" };
  const { ctx } = auth;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("module_test_records")
    .insert({ tenant_id: ctx.tenant.id, module_key: moduleKey, content, created_by: ctx.user.id })
    .select("public_code")
    .single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await writeAudit({
    tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "test_record.create", targetType: "test_record", targetId: data.public_code,
    summary: `新增測試資料 ${data.public_code}「${content}」`,
  });
  revalidatePath(`/app/${slug}/${moduleKey}`);
  return { ok: true, message: `已新增 ${data.public_code}` };
}

export async function readTestRecords(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const moduleKey = String(form.get("module"));
  const auth = await authorizeTenantAction(slug, { module: moduleKey }, "test_record.read");
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = await createClient();
  const { data } = await supabase.from("module_test_records").select("public_code, content, created_at").eq("tenant_id", auth.ctx.tenant.id).eq("module_key", moduleKey).order("created_at");
  return { ok: true, message: `成功：讀到 ${data?.length ?? 0} 筆測試資料`, data };
}

export async function readStaffList(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const auth = await authorizeTenantAction(slug, { permission: "staff.manage" }, "membership.read");
  if (!auth.ok) return { ok: false, message: auth.message };
  const supabase = await createClient();
  const { data } = await supabase.from("memberships").select("id").eq("tenant_id", auth.ctx.tenant.id);
  return { ok: true, message: `成功：這家商家共有 ${data?.length ?? 0} 位成員` };
}

export async function inviteStaff(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const auth = await authorizeTenantAction(slug, { permission: "staff.manage" }, "invitation.create");
  if (!auth.ok) return { ok: false, message: auth.message };
  const { ctx } = auth;
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!z.email().safeParse(email).success) return { ok: false, message: "Email 格式不正確" };
  const supabase = await createClient();
  const { data: role } = await supabase.from("roles").select("id, name, rank").is("tenant_id", null).eq("key", String(form.get("role"))).single();
  if (!role) return { ok: false, message: "角色不存在" };
  if (role.rank > ctx.role.rank) return { ok: false, message: "不能邀請比自己權限高的角色" };
  const inv = await createInvitation({ tenantId: ctx.tenant.id, tenantName: ctx.tenant.name, email, roleId: role.id, roleName: role.name, invitedBy: ctx.user.id });
  await writeAudit({
    tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "invitation.create", targetType: "invitation", targetId: inv.invitationId,
    summary: `邀請 ${email} 成為「${role.name}」${inv.mailed ? "，邀請信已寄出" : `，邀請信未寄出（${inv.mailError}）`}`,
  });
  revalidatePath(`/app/${slug}/staff`);
  return { ok: true, mailed: inv.mailed, link: inv.link, message: inv.mailed ? `邀請信已寄到 ${email}` : `邀請已建立，但信沒有寄出：${inv.mailError}。請複製連結傳給對方。` };
}

async function loadMember(tenantId: string, membershipId: string) {
  const admin = createAdminClient();
  const { data } = await admin.from("memberships").select("id, user_id, status, role_id, roles(key, name, rank), profiles:user_id(email)").eq("id", membershipId).eq("tenant_id", tenantId).maybeSingle();
  return data;
}

async function activeOwnerCount(tenantId: string) {
  const { data } = await createAdminClient().from("memberships").select("id, roles!inner(key)").eq("tenant_id", tenantId).eq("status", "active").eq("roles.key", "owner");
  return data?.length ?? 0;
}

export async function changeMemberRole(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const auth = await authorizeTenantAction(slug, { permission: "staff.manage" }, "membership.role");
  if (!auth.ok) return { ok: false, message: auth.message };
  const { ctx } = auth;
  const m = await loadMember(ctx.tenant.id, String(form.get("membershipId")));
  if (!m) return { ok: false, message: "找不到這位成員" };
  if (m.user_id === ctx.user.id) return { ok: false, message: "不能修改自己的角色" };
  const supabase = await createClient();
  const { data: role } = await supabase.from("roles").select("id, key, name, rank").is("tenant_id", null).eq("key", String(form.get("role"))).single();
  if (!role) return { ok: false, message: "角色不存在" };
  const cur = (Array.isArray(m.roles) ? m.roles[0] : m.roles) as { key: string; name: string; rank: number };
  if (role.rank > ctx.role.rank || cur.rank > ctx.role.rank) return { ok: false, message: "不能調整比自己權限高的角色" };
  if (cur.key === "owner" && role.key !== "owner" && (await activeOwnerCount(ctx.tenant.id)) <= 1) return { ok: false, message: "每家商家至少要保留一位老闆" };
  await createAdminClient().from("memberships").update({ role_id: role.id }).eq("id", m.id).eq("tenant_id", ctx.tenant.id);
  const email = (Array.isArray(m.profiles) ? m.profiles[0] : m.profiles as { email: string } | null)?.email;
  await writeAudit({
    tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "membership.role", targetType: "membership", targetId: m.id,
    summary: `${email} 的角色由「${cur.name}」改為「${role.name}」`, before: { role: cur.key }, after: { role: role.key },
  });
  revalidatePath(`/app/${slug}/staff`);
  return { ok: true, message: "角色已更新" };
}

export async function setMemberStatus(_: ActionResult, form: FormData): Promise<ActionResult> {
  const slug = String(form.get("slug"));
  const auth = await authorizeTenantAction(slug, { permission: "staff.manage" }, "membership.status");
  if (!auth.ok) return { ok: false, message: auth.message };
  const { ctx } = auth;
  const m = await loadMember(ctx.tenant.id, String(form.get("membershipId")));
  if (!m) return { ok: false, message: "找不到這位成員" };
  if (m.user_id === ctx.user.id) return { ok: false, message: "不能停用自己" };
  const status = form.get("status") === "disabled" ? "disabled" : "active";
  const cur = (Array.isArray(m.roles) ? m.roles[0] : m.roles) as { key: string; rank: number };
  if (cur.rank > ctx.role.rank) return { ok: false, message: "不能調整比自己權限高的成員" };
  if (status === "disabled" && cur.key === "owner" && (await activeOwnerCount(ctx.tenant.id)) <= 1) return { ok: false, message: "每家商家至少要保留一位老闆" };
  await createAdminClient().from("memberships").update({ status }).eq("id", m.id).eq("tenant_id", ctx.tenant.id);
  const email = (Array.isArray(m.profiles) ? m.profiles[0] : m.profiles as { email: string } | null)?.email;
  await writeAudit({
    tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action: "membership.status", targetType: "membership", targetId: m.id,
    summary: `${status === "disabled" ? "停用" : "恢復"} ${email}`, before: { status: m.status }, after: { status },
  });
  revalidatePath(`/app/${slug}/staff`);
  return { ok: true, message: status === "disabled" ? "已停用，對方無法再進入這家商家" : "已恢復" };
}
