import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import { requireUser, type SessionUser } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import { mergeIndustryConfigs, parseIndustryConfig, type IndustryConfig, type Scale, type TenantIndustry } from "@/lib/industry/config";

export type ModuleInfo = { key: string; name: string; description: string; depends_on: string[]; sort_order: number; group_key: string; dev_status: string; stage_label: string };
export type { IndustryConfig } from "@/lib/industry/config";
export type Entitlement = { module_key: string; status: string; starts_on: string; expires_on: string | null };

export type TenantContext = {
  user: SessionUser;
  tenant: {
    id: string;
    slug: string;
    name: string;
    status: string;
    isPlatform: boolean; // 我們公司（tenant 0）
    industryKey: string;
    industryName: string;
    /**
     * 產業設定（主行業＋兼營合併後，用的是這家商家記錄的模板版本，不是最新版）。
     * 沒有設定的產業是空物件，畫面維持原樣；設定格式錯誤也退回空物件（D-055）。
     */
    industryConfig: IndustryConfig;
    /** 主行業與兼營業務（各自的細類與模板版本） */
    industries: TenantIndustry[];
    businessScale: Scale | null;
    contactPhone: string | null;
    contactEmail: string | null;
    primaryColor: string;
    logoUrl: string | null;
  };
  role: { key: string; name: string; rank: number };
  permissions: Set<string>;
  activeModules: Set<string>;
  modules: ModuleInfo[];
  entitlements: Entitlement[];
};

export const PERMISSION_LABELS: Record<string, string> = {
  "settings.manage": "商家設定管理",
  "staff.manage": "員工與權限管理",
  "audit.read": "查看操作紀錄",
  "revenue.manage": "合作夥伴與分潤設定",
  "integrations.manage": "串接管理",
};

/** 產業顯示名稱：選「其他」時顯示商家自訂的產業名稱。 */
export function industryLabel(key: string, custom: string | null | undefined, templateName: string | null | undefined): string {
  if (key === "other" && custom) return custom;
  return templateName ?? key;
}

export function logoPublicUrl(path: string | null): string | null {
  if (!path) return null;
  return `${process.env.NEXT_PUBLIC_SUPABASE_URL}/storage/v1/object/public/tenant-logos/${path}`;
}

type IndustryRow = {
  industry_key: string; kind: "primary" | "secondary"; subcategory: string | null; template_version: number;
  industry_template_versions: { config: unknown; industry_templates: { name: string } | { name: string }[] | null } | { config: unknown; industry_templates: { name: string } | { name: string }[] | null }[] | null;
};
const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x);

/**
 * 商家的產業設定：讀這家商家記錄的模板版本（不是最新版，D-062）。
 * 還沒有產業紀錄（例：資料庫還沒部署 F1）時，退回原本的做法：主行業＋模板目前的設定。
 */
function loadIndustries(primaryKey: string, legacy: { name: string; config: unknown } | null, rows: IndustryRow[] | null): TenantIndustry[] {
  const list: TenantIndustry[] = (rows ?? []).map((r) => {
    const ver = one(r.industry_template_versions);
    const parsed = parseIndustryConfig(ver?.config);
    if (!parsed.ok) console.error(`[industry] ${r.industry_key} 第 ${r.template_version} 版設定格式錯誤，改用預設畫面：${parsed.error}`);
    return { key: r.industry_key, name: one(ver?.industry_templates ?? null)?.name ?? r.industry_key, kind: r.kind, subcategory: r.subcategory, version: r.template_version, config: parsed.config };
  });
  if (!list.some((i) => i.kind === "primary")) {
    const parsed = parseIndustryConfig(legacy?.config);
    if (!parsed.ok) console.error(`[industry] ${primaryKey} 設定格式錯誤，改用預設畫面：${parsed.error}`);
    list.unshift({ key: primaryKey, name: legacy?.name ?? primaryKey, kind: "primary", subcategory: null, version: 1, config: parsed.config });
  }
  return list.sort((a, b) => (a.kind === b.kind ? a.key.localeCompare(b.key) : a.kind === "primary" ? -1 : 1));
}

/**
 * 載入「目前登入者 × 這家商家」的權限情境。
 * 只要不是這家商家的有效成員，一律回傳 null（頁面顯示「找不到頁面或沒有權限」），
 * 不透露這家商家是否存在。
 */
export const getTenantContext = cache(async (slug: string): Promise<TenantContext | null> => {
  const user = await requireUser(`/app/${slug}`);
  const supabase = await createClient();

  // RLS：只查得到自己有成員身分的商家
  const { data: t } = await supabase
    .from("tenants")
    .select("id, slug, name, status, is_platform, industry_key, industry_custom, contact_phone, contact_email, industry_templates(name, config), tenant_branding(primary_color, logo_path)")
    .eq("slug", slug)
    .maybeSingle();
  if (!t) return null;

  const [{ data: m }, { data: access }, { data: modules }, { data: ents }, profile, scale] = await Promise.all([
    supabase.from("memberships").select("status, roles(key, name, rank)").eq("tenant_id", t.id).eq("user_id", user.id).maybeSingle(),
    supabase.rpc("my_tenant_access", { p_tenant: t.id }),
    supabase.from("modules").select("key, name, description, depends_on, sort_order, group_key, dev_status, stage_label").order("sort_order"),
    supabase.from("tenant_entitlements").select("module_key, status, starts_on, expires_on").eq("tenant_id", t.id),
    // 產業與模板版本（F1）；資料表還沒建立時查詢會失敗，下面退回原本讀模板最新設定的方式
    supabase.from("tenant_industries").select("industry_key, kind, subcategory, template_version, industry_template_versions(config, industry_templates(name))").eq("tenant_id", t.id),
    supabase.from("tenants").select("business_scale").eq("id", t.id).maybeSingle(),
  ]);
  const ind = (Array.isArray(t.industry_templates) ? t.industry_templates[0] : t.industry_templates) as { name: string; config: unknown } | null;
  const industries = loadIndustries(t.industry_key, ind, profile.error ? null : profile.data);
  const a = access as { is_member: boolean; permissions: string[]; active_modules: string[] } | null;
  if (!m || m.status !== "active" || !a?.is_member) return null;

  const role = (Array.isArray(m.roles) ? m.roles[0] : m.roles) as { key: string; name: string; rank: number };
  const br = (Array.isArray(t.tenant_branding) ? t.tenant_branding[0] : t.tenant_branding) as { primary_color: string; logo_path: string | null } | null;

  return {
    user,
    tenant: {
      id: t.id,
      slug: t.slug,
      name: t.name,
      status: t.status,
      isPlatform: !!t.is_platform,
      industryKey: t.industry_key,
      industryName: industryLabel(t.industry_key, t.industry_custom, ind?.name),
      industryConfig: mergeIndustryConfigs(industries),
      industries,
      businessScale: ((scale.error ? null : (scale.data as { business_scale?: string } | null)?.business_scale) ?? null) as Scale | null,
      contactPhone: t.contact_phone,
      contactEmail: t.contact_email,
      primaryColor: br?.primary_color ?? "#171717",
      logoUrl: logoPublicUrl(br?.logo_path ?? null),
    },
    role,
    permissions: new Set(a.permissions),
    activeModules: new Set(a.active_modules),
    modules: (modules ?? []) as ModuleInfo[],
    entitlements: (ents ?? []) as Entitlement[],
  };
});

export type Denied = { ok: false; code: "not_found" | "forbidden" | "module_inactive"; message: string };
export type Allowed = { ok: true; ctx: TenantContext };

/**
 * 伺服器端權限檢查（三道防線的第二道）。每個會改資料的伺服器動作都必須先呼叫。
 * 被拒絕時會寫入操作紀錄（result = denied）。
 */
export async function authorizeTenantAction(
  slug: string,
  need: { permission?: string; module?: string },
  action: string,
): Promise<Allowed | Denied> {
  const ctx = await getTenantContext(slug);
  if (!ctx) {
    return { ok: false, code: "not_found", message: "找不到頁面或沒有權限" };
  }
  if (need.permission && !ctx.permissions.has(need.permission)) {
    const label = PERMISSION_LABELS[need.permission] ?? need.permission;
    await writeAudit({
      tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email,
      action, result: "denied", summary: `被拒絕：缺少「${label}」權限（角色：${ctx.role.name}）`,
    });
    return { ok: false, code: "forbidden", message: `沒有權限（伺服器拒絕）。缺少的權限：${label}` };
  }
  if (need.module) {
    const mod = ctx.modules.find((x) => x.key === need.module);
    const canUse = ctx.activeModules.has(need.module) && ctx.permissions.has(`module.${need.module}`);
    if (!canUse) {
      await writeAudit({
        tenantId: ctx.tenant.id, actorId: ctx.user.id, actorEmail: ctx.user.email,
        action, result: "denied", summary: `被拒絕：「${mod?.name ?? need.module}」功能未開通或已到期`,
      });
      return { ok: false, code: "module_inactive", message: `功能未開通或已到期（伺服器拒絕）：${mod?.name ?? need.module}` };
    }
  }
  return { ok: true, ctx };
}
