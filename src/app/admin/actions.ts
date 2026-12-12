"use server";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePlatformAdmin } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { createInvitation } from "@/lib/invitations";
import { todayTaipei } from "@/components/ui/misc";
import { DEV_STATUS, MODULE_CATEGORIES, canGrantModule } from "@/lib/module-catalog";

export type AdminState = { error?: string; ok?: string; link?: string; mailed?: boolean; mailError?: string } | undefined;

const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

async function uploadLogo(tenantId: string, file: File | null): Promise<{ path: string | null; error?: string }> {
  if (!file || file.size === 0) return { path: null };
  const ext = LOGO_TYPES[file.type];
  if (!ext) return { path: null, error: "標誌只接受 PNG、JPG 或 WebP 圖片" };
  if (file.size > 512 * 1024) return { path: null, error: "標誌檔案請小於 500 KB" };
  const path = `${tenantId}/logo-${Date.now()}.${ext}`;
  const { error } = await createAdminClient().storage.from("tenant-logos").upload(path, file, { contentType: file.type, upsert: false });
  if (error) return { path: null, error: "標誌上傳失敗" };
  return { path };
}

function oneYearLater() {
  const d = new Date(todayTaipei());
  d.setFullYear(d.getFullYear() + 1);
  return d.toISOString().slice(0, 10);
}

const tenantSchema = z.object({
  name: z.string().trim().min(1, "請輸入商家名稱").max(80),
  slug: z.string().trim().toLowerCase().regex(/^[a-z0-9]([a-z0-9-]{1,38}[a-z0-9])$/, "代號只能用小寫英文、數字和連字號（-），3～40 個字，不能用 - 開頭或結尾"),
  industry: z.string().min(1, "請選擇產業"),
  industryCustom: z.string().trim().max(40, "自訂產業名稱最多 40 個字").optional(),
  color: z.string().regex(/^#[0-9a-fA-F]{6}$/, "主色格式不正確"),
});

export async function createTenant(_: AdminState, form: FormData): Promise<AdminState> {
  const user = await requirePlatformAdmin();
  const parsed = tenantSchema.safeParse({
    name: form.get("name"), slug: form.get("slug"), industry: form.get("industry"), color: form.get("color") || "#171717",
    industryCustom: String(form.get("industryCustom") ?? ""),
  });
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  const industryCustom = parsed.data.industry === "other" ? parsed.data.industryCustom || "" : "";
  if (parsed.data.industry === "other" && !industryCustom) return { error: "選擇「其他」時，請輸入產業名稱" };
  const modules = form.getAll("modules").map(String);
  const { data: catalog } = await createAdminClient().from("modules").select("key, name, depends_on, dev_status");
  for (const key of modules) {
    const m = catalog?.find((c) => c.key === key);
    if (!m) return { error: "選擇的功能不存在" };
    if (!canGrantModule(m.dev_status)) return { error: `「${m.name}」還沒上架，不能開通。請先到「功能目錄」把它改成已上架或測試中` };
    for (const dep of m.depends_on as string[]) {
      if (!modules.includes(dep)) return { error: `「${m.name}」需要同時開通「${catalog?.find((c) => c.key === dep)?.name ?? dep}」` };
    }
  }

  // 以平台管理員本人身分寫入（資料庫 RLS 會再確認一次是平台管理員＋已通過兩步驟驗證）
  const supabase = await createClient();
  const { data: tenant, error } = await supabase
    .from("tenants")
    .insert({ name: parsed.data.name, slug: parsed.data.slug, industry_key: parsed.data.industry, industry_custom: industryCustom || null, created_by: user.id })
    .select("id, slug")
    .single();
  if (error || !tenant) {
    return { error: error?.code === "23505" ? "這個代號已經被使用，請換一個" : "建立商家失敗，請再試一次" };
  }
  const logo = await uploadLogo(tenant.id, form.get("logo") as File | null);
  const admin = createAdminClient();
  await admin.from("tenant_branding").insert({ tenant_id: tenant.id, primary_color: parsed.data.color, logo_path: logo.path });
  if (modules.length) {
    const expires = oneYearLater();
    // 多來源授權（D-035）：建立商家時開通＝每個功能一筆「手動開通」來源，有效狀態由資料庫統一計算
    for (const k of modules) {
      const { error: entErr } = await supabase.rpc("set_manual_entitlement", { p_tenant: tenant.id, p_module: k, p_enabled: true, p_expires: expires, p_note: "建立商家時開通" });
      if (entErr) return { error: "商家已建立，但功能開通失敗：" + entErr.message };
    }
  }
  await writeAudit({
    tenantId: tenant.id, actorId: user.id, actorEmail: user.email, action: "tenant.create", targetType: "tenant", targetId: tenant.id,
    summary: `新增商家「${parsed.data.name}」（${parsed.data.slug}），開通：${modules.map((k) => catalog?.find((c) => c.key === k)?.name).join("、") || "無"}`,
    after: { ...parsed.data, industryCustom: industryCustom || undefined, modules },
  });
  redirect(`/admin/tenants/${tenant.id}?created=1${logo.error ? `&logo_error=1` : ""}`);
}

export async function updateEntitlement(_: AdminState, form: FormData): Promise<AdminState> {
  const user = await requirePlatformAdmin();
  const tenantId = String(form.get("tenantId"));
  const moduleKey = String(form.get("moduleKey"));
  const enabled = form.get("enabled") === "on";
  const expiresOn = String(form.get("expiresOn") ?? "") || null;
  const note = String(form.get("note") ?? "").trim().slice(0, 200) || null;
  if (expiresOn && !/^\d{4}-\d{2}-\d{2}$/.test(expiresOn)) return { error: "到期日格式不正確" };

  const supabase = await createClient();
  const { data: before } = await supabase.from("tenant_entitlements").select("status, expires_on, note").eq("tenant_id", tenantId).eq("module_key", moduleKey).maybeSingle();
  const { data: mod } = await supabase.from("modules").select("name, depends_on, dev_status").eq("key", moduleKey).single();
  if (!mod) return { error: "功能不存在" };

  if (enabled && !canGrantModule(mod.dev_status)) {
    // 還沒上架（或已停售）的功能不能「新開」給商家；這家商家以前就有的（續約、改到期日）不受影響
    const { count } = await supabase.from("entitlement_sources").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("module_key", moduleKey);
    if (!before && !count) return { error: `「${mod.name}」${DEV_STATUS[mod.dev_status]?.label ?? "尚未上架"}，不能開通給新的商家。請先到「功能目錄」上架` };
  }

  if (enabled) {
    for (const dep of mod.depends_on as string[]) {
      const { data: d } = await supabase.from("tenant_entitlements").select("status").eq("tenant_id", tenantId).eq("module_key", dep).maybeSingle();
      if (!d || d.status === "suspended") return { error: `「${mod.name}」需要先開通相依的功能` };
    }
  }
  // 多來源授權（D-035）：開關只管「手動開通」這一筆來源，買斷、訂閱等其他來源不受影響；有效期限由資料庫依所有來源計算
  const { error } = await supabase.rpc("set_manual_entitlement", { p_tenant: tenantId, p_module: moduleKey, p_enabled: enabled, p_expires: expiresOn, p_note: note });
  if (error) return { error: "儲存失敗：" + error.message };
  const after = { manual: enabled ? "active" : "cancelled", expires_on: expiresOn, note };
  await writeAudit({
    tenantId, actorId: user.id, actorEmail: user.email, action: "entitlement.update", targetType: "module", targetId: moduleKey,
    summary: `「${mod.name}」${enabled ? "開通" : "關閉"}，到期日 ${expiresOn ?? "無"}${before?.expires_on !== expiresOn && before ? `（原本 ${before.expires_on ?? "無"}）` : ""}`,
    before: before ?? null, after,
  });
  revalidatePath(`/admin/tenants/${tenantId}`);
  return { ok: "已儲存" };
}

export async function inviteToTenant(_: AdminState, form: FormData): Promise<AdminState> {
  const user = await requirePlatformAdmin();
  const tenantId = String(form.get("tenantId"));
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const roleKey = String(form.get("role") ?? "owner");
  if (!z.email().safeParse(email).success) return { error: "Email 格式不正確" };
  const supabase = await createClient();
  const { data: tenant } = await supabase.from("tenants").select("id, name").eq("id", tenantId).single();
  const { data: role } = await supabase.from("roles").select("id, name").is("tenant_id", null).eq("key", roleKey).single();
  if (!tenant || !role) return { error: "商家或角色不存在" };
  const inv = await createInvitation({ tenantId, tenantName: tenant.name, email, roleId: role.id, roleName: role.name, invitedBy: user.id });
  await writeAudit({
    tenantId, actorId: user.id, actorEmail: user.email, action: "invitation.create", targetType: "invitation", targetId: inv.invitationId,
    summary: `邀請 ${email} 成為「${role.name}」${inv.mailed ? "，邀請信已寄出" : `，邀請信未寄出（${inv.mailError}）`}`,
  });
  revalidatePath(`/admin/tenants/${tenantId}`);
  return { ok: inv.mailed ? `邀請信已寄到 ${email}` : `邀請已建立，但信沒有寄出：${inv.mailError}。請複製下面的連結傳給對方。`, link: inv.link, mailed: inv.mailed };
}

export async function revokeInvitation(form: FormData) {
  const user = await requirePlatformAdmin();
  const id = String(form.get("invitationId"));
  const admin = createAdminClient();
  const { data } = await admin.from("invitations").update({ revoked_at: new Date().toISOString() }).eq("id", id).is("accepted_at", null).select("tenant_id, email").single();
  if (data) {
    await writeAudit({ tenantId: data.tenant_id, actorId: user.id, actorEmail: user.email, action: "invitation.revoke", targetType: "invitation", targetId: id, summary: `取消寄給 ${data.email} 的邀請` });
    revalidatePath(`/admin/tenants/${data.tenant_id}`);
  }
}

export async function setTenantStatus(form: FormData) {
  const user = await requirePlatformAdmin();
  const tenantId = String(form.get("tenantId"));
  const status = String(form.get("status"));
  if (!["active", "suspended"].includes(status)) return;
  const admin = createAdminClient();
  const { data: before } = await admin.from("tenants").select("status, name").eq("id", tenantId).single();
  await admin.from("tenants").update({ status }).eq("id", tenantId);
  await writeAudit({
    tenantId, actorId: user.id, actorEmail: user.email, action: "tenant.status", targetType: "tenant", targetId: tenantId,
    summary: `商家「${before?.name}」${status === "suspended" ? "停用" : "恢復啟用"}`, before: { status: before?.status }, after: { status },
  });
  revalidatePath(`/admin/tenants/${tenantId}`);
}

// =====================================================================
// 功能目錄（D-047）：平台先上架功能，才能替商家開通
// =====================================================================
export type CatalogState = { ok: boolean; message: string } | undefined;

const moduleInfoSchema = z.object({
  name: z.string().trim().min(1, "請輸入功能名稱").max(40, "功能名稱最多 40 個字"),
  description: z.string().trim().max(200, "說明最多 200 個字"),
  category: z.string().refine((v) => v in MODULE_CATEGORIES, "分類不正確"),
  devStatus: z.string().refine((v) => v in DEV_STATUS, "狀態不正確"),
  stageLabel: z.string().trim().max(20, "預計階段最多 20 個字"),
});

function readModuleInfo(form: FormData) {
  return moduleInfoSchema.safeParse({
    name: String(form.get("name") ?? ""), description: String(form.get("description") ?? ""),
    category: String(form.get("category") ?? ""), devStatus: String(form.get("devStatus") ?? ""), stageLabel: String(form.get("stageLabel") ?? ""),
  });
}

export async function updateModuleInfo(_: CatalogState, form: FormData): Promise<CatalogState> {
  const user = await requirePlatformAdmin();
  const key = String(form.get("key") ?? "");
  const parsed = readModuleInfo(form);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0].message };
  const supabase = await createClient();
  const { data: before } = await supabase.from("modules").select("name, description, category, dev_status, stage_label").eq("key", key).maybeSingle();
  if (!before) return { ok: false, message: "功能不存在" };
  const d = parsed.data;
  const { error } = await supabase.rpc("update_module_info", { p_key: key, p_name: d.name, p_description: d.description, p_category: d.category, p_dev_status: d.devStatus, p_stage_label: d.stageLabel });
  if (error) return { ok: false, message: "儲存失敗：" + error.message };
  const statusChanged = before.dev_status !== d.devStatus;
  await writeAudit({
    tenantId: null, actorId: user.id, actorEmail: user.email, action: "module.update", targetType: "module", targetId: key,
    summary: `修改功能「${d.name}」${statusChanged ? `，狀態 ${DEV_STATUS[before.dev_status]?.label ?? before.dev_status} → ${DEV_STATUS[d.devStatus].label}` : ""}`,
    before, after: { name: d.name, description: d.description, category: d.category, dev_status: d.devStatus, stage_label: d.stageLabel },
  });
  revalidatePath("/admin/modules");
  return { ok: true, message: "已儲存" };
}

export async function registerModule(_: CatalogState, form: FormData): Promise<CatalogState> {
  const user = await requirePlatformAdmin();
  const key = String(form.get("key") ?? "").trim().toLowerCase();
  if (!/^[a-z][a-z0-9_]{1,29}$/.test(key)) return { ok: false, message: "功能代號只能用小寫英文、數字和底線，英文開頭，2～30 個字" };
  const parsed = readModuleInfo(form);
  if (!parsed.success) return { ok: false, message: parsed.error.issues[0].message };
  const dependsOn = form.getAll("dependsOn").map(String).filter(Boolean);
  const roles = form.getAll("roles").map(String).filter((r) => r === "manager" || r === "staff");
  const d = parsed.data;
  const supabase = await createClient();
  const { error } = await supabase.rpc("register_module", {
    p_key: key, p_name: d.name, p_description: d.description, p_category: d.category, p_dev_status: d.devStatus,
    p_stage_label: d.stageLabel, p_depends_on: dependsOn, p_roles: roles,
  });
  if (error) return { ok: false, message: error.code === "23505" ? "這個功能代號已經存在" : "新增失敗：" + error.message };
  await writeAudit({
    tenantId: null, actorId: user.id, actorEmail: user.email, action: "module.register", targetType: "module", targetId: key,
    summary: `新增功能「${d.name}」（${key}），狀態：${DEV_STATUS[d.devStatus].label}`,
    after: { key, ...d, depends_on: dependsOn, roles: ["owner", ...roles] },
  });
  revalidatePath("/admin/modules");
  return { ok: true, message: `已新增「${d.name}」` };
}
