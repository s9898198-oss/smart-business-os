"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction } from "@/lib/tenant";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { casesFile, importCases, type ImportResult } from "@/lib/legacy/cases";
import { migrationTenantSlug } from "@/lib/legacy/config";

/**
 * 均祐企業搬遷：案件與交付逐件紀錄。先預覽（不寫入），確認後才匯入。
 * 只有老闆、只限設定的那一家；寫入用伺服器金鑰，但每一步都先驗證身分與功能。
 */
async function authz(slug: string) {
  const r = await authorizeTenantAction(slug, { module: "order", permission: "settings.manage" }, "migrate.cases");
  if (!r.ok) return r;
  if (!r.ctx.activeModules.has("crm")) return { ok: false as const, message: "需要先開通「客戶」功能（案件要掛在客戶底下）" };
  if (!migrationTenantSlug() || migrationTenantSlug() !== r.ctx.tenant.slug) return { ok: false as const, message: "這家商家沒有設定均祐企業搬遷（伺服器設定 SOCIAL_SYNC_TENANT_SLUG）" };
  return r;
}

export async function runCasesImport(slug: string, data: unknown, dryRun: boolean): Promise<{ ok: boolean; message?: string; result?: ImportResult }> {
  const r = await authz(slug);
  if (!r.ok) return { ok: false, message: r.message };
  const p = casesFile.safeParse(data);
  if (!p.success) return { ok: false, message: `檔案格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const result = await importCases(createAdminClient(), r.ctx.tenant.id, r.ctx.user.id, p.data, dryRun);
    if (!dryRun) {
      await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "migrate.cases",
        summary: `匯入均祐企業案件：新增 ${result.created}、已存在 ${result.existed}、可能重複略過 ${result.duplicates}；新客戶 ${result.newCustomers}；交付紀錄新增 ${result.items.added}；社群帳號對應 ${result.links.linked}` });
      revalidatePath(`/app/${slug}`, "layout");
    }
    return { ok: true, result };
  } catch (e) {
    return { ok: false, message: `${dryRun ? "預覽" : "匯入"}失敗：${e instanceof Error ? e.message : String(e)}` };
  }
}
