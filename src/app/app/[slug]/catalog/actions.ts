"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { authorizeTenantAction, type TenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import { parseMoney, parsePercent, formatMoney } from "@/lib/pricing";
import { parseDeliverables } from "@/lib/deliverables";

/**
 * 商品與價格的伺服器動作。
 * 三道防線：① 這裡先檢查「角色可用商品與價格＋商家授權有效」 ② 以使用者身分寫入，資料庫 RLS 再擋一次
 * ③ 每次修改都寫操作紀錄（改價會記下改前、改後）。
 */

export type CatalogResult = { ok: boolean; message: string } | undefined;

const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const optDate = z.union([z.literal(""), z.iso.date("日期格式不正確")]);
const intIn = (min: number, max: number, label: string) =>
  z.coerce.number({ error: `${label}請輸入數字` }).int(`${label}請輸入整數`).min(min, `${label}不能小於 ${min}`).max(max, `${label}不能大於 ${max}`);

async function auth(form: FormData, action: string, needRevenue = false) {
  const slug = str(form, "slug");
  const r = await authorizeTenantAction(slug, { module: "catalog", ...(needRevenue ? { permission: "revenue.manage" } : {}) }, action);
  return { slug, r };
}

function audit(ctx: TenantContext, action: string, targetType: string, targetId: string, summary: string, before?: unknown, after?: unknown) {
  return writeAudit({ tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email, action, targetType, targetId, summary, before, after });
}

function done(slug: string, message: string): CatalogResult {
  revalidatePath(`/app/${slug}/catalog`, "layout");
  return { ok: true, message };
}

// ---------------------------------------------------------------------
// 商品
// ---------------------------------------------------------------------
const productSchema = z.object({
  name: z.string().min(1, "請輸入商品名稱").max(80, "商品名稱最多 80 字"),
  description: z.string().max(1000, "說明最多 1000 字"),
});

export async function createProduct(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.product");
  if (!r.ok) return { ok: false, message: r.message };
  const p = productSchema.extend({
    kind: z.enum(["single", "bundle"]),
    billing: z.enum(["one_time", "monthly", "yearly"]),
    serviceMonths: z.union([z.literal(""), intIn(1, 120, "服務期間")]),
  }).safeParse({ name: str(form, "name"), description: str(form, "description"), kind: str(form, "kind") || "single", billing: str(form, "billing") || "one_time", serviceMonths: str(form, "serviceMonths") });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const amount = parseMoney(str(form, "amount"));
  if (amount === null) return { ok: false, message: "請輸入正確的售價（例：39800）" };

  const supabase = await createClient();
  const { ctx } = r;
  const { data: product, error } = await supabase.from("products")
    .insert({ tenant_id: ctx.tenant.id, name: p.data.name, description: p.data.description, kind: p.data.kind, created_by: ctx.user.id })
    .select("id").single();
  if (error || !product) return { ok: false, message: "資料庫拒絕這次新增" };
  const plan = {
    tenant_id: ctx.tenant.id, product_id: product.id, name: "原價", billing: p.data.billing, amount, is_default: true,
    service_months: p.data.billing === "one_time" && p.data.serviceMonths !== "" ? p.data.serviceMonths : null,
  };
  await supabase.from("price_plans").insert(plan);
  await audit(ctx, "catalog.product", "product", product.id, `新增商品「${p.data.name}」，售價 ${formatMoney(amount)}`, null, { ...p.data, amount });
  revalidatePath(`/app/${slug}/catalog`, "layout");
  redirect(`/app/${slug}/catalog/${product.id}`);
}

export async function updateProduct(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.product");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const p = productSchema.extend({ status: z.enum(["active", "archived"]) })
    .safeParse({ name: str(form, "name"), description: str(form, "description"), status: str(form, "status") || "active" });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const deliverables = parseDeliverables(str(form, "deliverables"));
  if (deliverables === null) return { ok: false, message: "交付內容格式：「短影音 30、圖文 30」" };
  const requires = form.getAll("requires").map(String).filter((k) => r.ctx.modules.some((m) => m.key === k));
  const supabase = await createClient();
  const { data: before } = await supabase.from("products").select("name, description, status, requires_modules, deliverables").eq("id", id).maybeSingle();
  const after = { ...p.data, requires_modules: requires, deliverables };
  const { data, error } = await supabase.from("products").update(after).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "catalog.product", "product", id, `修改商品「${p.data.name}」${p.data.status === "archived" ? "（已封存）" : ""}`, before, after);
  return done(slug, p.data.status === "archived" ? "已封存。舊報價與案件不受影響。" : "已儲存");
}

// ---------------------------------------------------------------------
// 價格方案
// ---------------------------------------------------------------------
export async function savePlan(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.price");
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({
    name: z.string().min(1, "請輸入方案名稱").max(60),
    billing: z.enum(["one_time", "monthly", "yearly"]),
    serviceMonths: z.union([z.literal(""), intIn(1, 120, "服務期間")]),
    giftDays: intIn(0, 3650, "贈送天數"),
    trialDays: intIn(0, 365, "試用天數"),
  }).safeParse({ name: str(form, "name"), billing: str(form, "billing"), serviceMonths: str(form, "serviceMonths"), giftDays: str(form, "giftDays") || "0", trialDays: str(form, "trialDays") || "0" });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const amount = parseMoney(str(form, "amount"));
  if (amount === null) return { ok: false, message: "請輸入正確的金額（例：39800）" };
  const id = str(form, "id");
  const productId = str(form, "productId");
  const isDefault = form.get("isDefault") === "on";
  const row = {
    name: p.data.name, billing: p.data.billing, amount,
    service_months: p.data.billing === "one_time" && p.data.serviceMonths !== "" ? p.data.serviceMonths : null,
    gift_days: p.data.giftDays, trial_days: p.data.trialDays, is_default: isDefault,
  };
  const supabase = await createClient();
  const tenantId = r.ctx.tenant.id;
  if (isDefault) {
    // 同一商品只能有一個預設價格：先把其他的取消預設
    let q = supabase.from("price_plans").update({ is_default: false }).eq("tenant_id", tenantId).eq("product_id", productId).eq("is_default", true);
    if (id) q = q.neq("id", id);
    await q;
  }
  if (id) {
    const { data: before } = await supabase.from("price_plans").select("name, billing, amount, service_months, gift_days, trial_days, is_default").eq("id", id).maybeSingle();
    const { data, error } = await supabase.from("price_plans").update(row).eq("id", id).eq("tenant_id", tenantId).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
    const priceNote = before && before.amount !== amount ? `，價格 ${formatMoney(before.amount)} → ${formatMoney(amount)}` : "";
    await audit(r.ctx, "catalog.price", "price_plan", id, `修改價格方案「${row.name}」${priceNote}`, before, row);
    return done(slug, before && before.amount !== amount ? "已改價。已成交的訂單仍維持當時的價格。" : "已儲存");
  }
  const { data, error } = await supabase.from("price_plans").insert({ ...row, tenant_id: tenantId, product_id: productId }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "catalog.price", "price_plan", data.id, `新增價格方案「${row.name}」${formatMoney(amount)}`, null, row);
  return done(slug, "已新增價格方案");
}

export async function setPlanStatus(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.price");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const status = str(form, "status") === "archived" ? "archived" : "active";
  const supabase = await createClient();
  const patch = status === "archived" ? { status, is_default: false } : { status };
  const { data, error } = await supabase.from("price_plans").update(patch).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id, name");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "catalog.price", "price_plan", id, `${status === "archived" ? "封存" : "恢復"}價格方案「${data[0].name}」`);
  return done(slug, status === "archived" ? "已封存" : "已恢復");
}

// ---------------------------------------------------------------------
// 組合內容
// ---------------------------------------------------------------------
export async function saveBundleItem(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.bundle");
  if (!r.ok) return { ok: false, message: r.message };
  const bundleId = str(form, "bundleId");
  const itemId = str(form, "id");
  const allocated = parseMoney(str(form, "allocated"));
  if (allocated === null) return { ok: false, message: "請輸入正確的拆帳金額" };
  const supabase = await createClient();
  if (itemId) {
    const { data, error } = await supabase.from("bundle_items").update({ allocated_amount: allocated }).eq("id", itemId).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
    await audit(r.ctx, "catalog.bundle", "bundle_item", itemId, `組合拆帳金額改為 ${formatMoney(allocated)}`);
    return done(slug, "已儲存");
  }
  const productId = str(form, "productId");
  if (!productId) return { ok: false, message: "請選擇要放進組合的商品" };
  const { data, error } = await supabase.from("bundle_items").insert({ tenant_id: r.ctx.tenant.id, bundle_id: bundleId, product_id: productId, allocated_amount: allocated }).select("id").single();
  if (error || !data) return { ok: false, message: error?.code === "23505" ? "這個商品已經在組合裡了" : "資料庫拒絕這次新增" };
  await audit(r.ctx, "catalog.bundle", "bundle_item", data.id, `組合加入商品，拆帳 ${formatMoney(allocated)}`);
  return done(slug, "已加入組合");
}

export async function removeBundleItem(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.bundle");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const supabase = await createClient();
  const { data, error } = await supabase.from("bundle_items").delete().eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id, product_id, allocated_amount");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "catalog.bundle", "bundle_item", id, "從組合移除商品", data[0]);
  return done(slug, "已移除");
}

// ---------------------------------------------------------------------
// 優惠
// ---------------------------------------------------------------------
export async function savePromotion(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.promotion");
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({
    name: z.string().min(1, "請輸入優惠名稱").max(60),
    kind: z.enum(["percent", "amount", "fixed_price"]),
    startsOn: optDate, endsOn: optDate,
  }).safeParse({ name: str(form, "name"), kind: str(form, "kind"), startsOn: str(form, "startsOn"), endsOn: str(form, "endsOn") });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const raw = str(form, "value");
  const value = p.data.kind === "percent" ? parsePercent(raw) : parseMoney(raw);
  if (!value) return { ok: false, message: p.data.kind === "percent" ? "折扣請輸入 0～100 的百分比（例：10 代表折 10%）" : "請輸入正確的金額" };
  if (p.data.startsOn && p.data.endsOn && p.data.startsOn > p.data.endsOn) return { ok: false, message: "結束日不能早於開始日" };
  const productId = str(form, "productId") || null;
  if (p.data.kind === "fixed_price" && !productId) return { ok: false, message: "優惠價一定要指定商品" };
  const row = { name: p.data.name, kind: p.data.kind, value, product_id: productId, starts_on: p.data.startsOn || null, ends_on: p.data.endsOn || null };
  const supabase = await createClient();
  const id = str(form, "id");
  if (id) {
    const { data: before } = await supabase.from("promotions").select("name, kind, value, product_id, starts_on, ends_on").eq("id", id).maybeSingle();
    const { data, error } = await supabase.from("promotions").update(row).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
    await audit(r.ctx, "catalog.promotion", "promotion", id, `修改優惠「${row.name}」`, before, row);
    return done(slug, "已儲存");
  }
  const { data, error } = await supabase.from("promotions").insert({ ...row, tenant_id: r.ctx.tenant.id }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "catalog.promotion", "promotion", data.id, `新增優惠「${row.name}」`, null, row);
  return done(slug, "已新增優惠");
}

export async function setPromotionStatus(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.promotion");
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const status = str(form, "status") === "archived" ? "archived" : "active";
  const supabase = await createClient();
  const { data, error } = await supabase.from("promotions").update({ status }).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("name");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await audit(r.ctx, "catalog.promotion", "promotion", id, `${status === "archived" ? "停止" : "恢復"}優惠「${data[0].name}」`);
  return done(slug, status === "archived" ? "已停止這個優惠" : "已恢復");
}

// ---------------------------------------------------------------------
// 成交後開通功能（只限我們公司 tenant 0）
// ---------------------------------------------------------------------
export async function saveProductModules(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "catalog.modules");
  if (!r.ok) return { ok: false, message: r.message };
  if (!r.ctx.tenant.isPlatform) return { ok: false, message: "只有我們公司的商品可以設定成交後開通功能" };
  const productId = str(form, "productId");
  const wanted = new Set(form.getAll("modules").map(String).filter((k) => r.ctx.modules.some((m) => m.key === k)));
  const supabase = await createClient();
  const { data: current } = await supabase.from("product_modules").select("module_key").eq("tenant_id", r.ctx.tenant.id).eq("product_id", productId);
  const have = new Set((current ?? []).map((x) => x.module_key));
  const add = [...wanted].filter((k) => !have.has(k));
  const remove = [...have].filter((k) => !wanted.has(k));
  if (add.length) {
    const { error } = await supabase.from("product_modules").insert(add.map((module_key) => ({ tenant_id: r.ctx.tenant.id, product_id: productId, module_key })));
    if (error) return { ok: false, message: "資料庫拒絕這次修改" };
  }
  if (remove.length) {
    await supabase.from("product_modules").delete().eq("tenant_id", r.ctx.tenant.id).eq("product_id", productId).in("module_key", remove);
  }
  await audit(r.ctx, "catalog.modules", "product", productId, `成交後開通功能：${[...wanted].join("、") || "無"}`, [...have], [...wanted]);
  return done(slug, "已儲存");
}

// ---------------------------------------------------------------------
// 合作夥伴與分潤
// ---------------------------------------------------------------------
export async function savePartner(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "partner.update", true);
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({ name: z.string().min(1, "請輸入合作夥伴名稱").max(60), contact: z.string().max(200), status: z.enum(["active", "archived"]) })
    .safeParse({ name: str(form, "name"), contact: str(form, "contact"), status: str(form, "status") || "active" });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const supabase = await createClient();
  const id = str(form, "id");
  if (id) {
    const { data, error } = await supabase.from("partners").update(p.data).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
    await audit(r.ctx, "partner.update", "partner", id, `修改合作夥伴「${p.data.name}」`, null, p.data);
    return done(slug, "已儲存");
  }
  const { data, error } = await supabase.from("partners").insert({ ...p.data, tenant_id: r.ctx.tenant.id }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "partner.update", "partner", data.id, `新增合作夥伴「${p.data.name}」`, null, p.data);
  return done(slug, "已新增合作夥伴");
}

export async function saveShareRule(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "revenue_share.update", true);
  if (!r.ok) return { ok: false, message: r.message };
  const p = z.object({
    shareType: z.enum(["percent", "fixed"]),
    effectiveFrom: z.iso.date("請輸入開始日"),
    effectiveTo: optDate,
    note: z.string().max(200),
  }).safeParse({ shareType: str(form, "shareType"), effectiveFrom: str(form, "effectiveFrom"), effectiveTo: str(form, "effectiveTo"), note: str(form, "note") });
  if (!p.success) return { ok: false, message: p.error.issues[0].message };
  const raw = str(form, "value");
  const value = p.data.shareType === "percent" ? parsePercent(raw) : parseMoney(raw);
  if (!value) return { ok: false, message: p.data.shareType === "percent" ? "比例請輸入 0～100（例：50 代表 50%）" : "請輸入正確的金額" };
  if (p.data.effectiveTo && p.data.effectiveTo < p.data.effectiveFrom) return { ok: false, message: "結束日不能早於開始日" };
  const row = { share_type: p.data.shareType, value, effective_from: p.data.effectiveFrom, effective_to: p.data.effectiveTo || null, note: p.data.note };
  const supabase = await createClient();
  const id = str(form, "id");
  if (id) {
    const { data: before } = await supabase.from("revenue_share_rules").select("share_type, value, effective_from, effective_to, note").eq("id", id).maybeSingle();
    const { data, error } = await supabase.from("revenue_share_rules").update(row).eq("id", id).eq("tenant_id", r.ctx.tenant.id).select("id");
    if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
    await audit(r.ctx, "revenue_share.update", "revenue_share_rule", id, "修改分潤規則", before, row);
    return done(slug, "已儲存。已成交的訂單仍依當時的分潤計算。");
  }
  const productId = str(form, "productId");
  const partnerId = str(form, "partnerId");
  if (!partnerId) return { ok: false, message: "請選擇合作夥伴" };
  const { data, error } = await supabase.from("revenue_share_rules").insert({ ...row, tenant_id: r.ctx.tenant.id, product_id: productId, partner_id: partnerId }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await audit(r.ctx, "revenue_share.update", "revenue_share_rule", data.id, "新增分潤規則", null, { ...row, product_id: productId, partner_id: partnerId });
  return done(slug, "已新增分潤規則");
}

// ---------------------------------------------------------------------
// 合作夥伴邀請（2-5）：寄邀請連結，合作夥伴自己設定密碼，登入後只看得到分給自己的案件與分潤
export async function invitePartner(_: CatalogResult, form: FormData): Promise<CatalogResult> {
  const { slug, r } = await auth(form, "partner.invite", true);
  if (!r.ok) return { ok: false, message: r.message };
  const id = str(form, "id");
  const email = z.email("Email 格式不正確").max(200).safeParse(str(form, "email").toLowerCase());
  if (!email.success) return { ok: false, message: email.error.issues[0].message };
  const supabase = await createClient();
  const { data: p } = await supabase.from("partners").select("id, name, status").eq("id", id).eq("tenant_id", r.ctx.tenant.id).maybeSingle();
  if (!p) return { ok: false, message: "找不到這位合作夥伴" };
  if (p.status !== "active") return { ok: false, message: "合作夥伴已停用，請先改回合作中" };
  const { createInvitation } = await import("@/lib/invitations");
  const res = await createInvitation({ tenantId: r.ctx.tenant.id, tenantName: r.ctx.tenant.name, email: email.data, partnerId: p.id, invitedBy: r.ctx.user.id });
  await audit(r.ctx, "partner.invite", "partner", p.id, `邀請 ${email.data} 成為合作夥伴「${p.name}」的登入帳號`);
  revalidatePath(`/app/${slug}/catalog/partners`);
  return { ok: true, message: res.mailed ? `邀請信已寄到 ${email.data}（72 小時內有效）` : `信沒有寄出，請把這個連結傳給對方：${res.link}` };
}
