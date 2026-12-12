"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction } from "@/lib/tenant";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import { casesFile, importCases, type ImportResult } from "@/lib/legacy/cases";
import { migrationTenantSlug } from "@/lib/legacy/config";
import { expensesFile, importExpenses, type ExpensesResult } from "@/lib/legacy/expenses";
import { knowledgeFile, importKnowledge, type KnowledgeResult } from "@/lib/legacy/knowledge";

/**
 * 均祐企業搬遷：案件與交付逐件紀錄。先預覽（不寫入），確認後才匯入。
 * 只有老闆、只限設定的那一家；寫入用伺服器金鑰，但每一步都先驗證身分與功能。
 */
async function authz(slug: string, action = "migrate.cases") {
  const r = await authorizeTenantAction(slug, { module: "order", permission: "settings.manage" }, action);
  if (!r.ok) return r;
  if (!r.ctx.activeModules.has("crm")) return { ok: false as const, message: "需要先開通「客戶」功能（案件要掛在客戶底下）" };
  if (!migrationTenantSlug() || migrationTenantSlug() !== r.ctx.tenant.slug) return { ok: false as const, message: "這家商家沒有設定均祐企業搬遷（伺服器設定 SOCIAL_SYNC_TENANT_SLUG）" };
  return r;
}

export async function runCasesImport(slug: string, data: unknown, dryRun: boolean, recordPayments = false): Promise<{ ok: boolean; message?: string; result?: ImportResult }> {
  const r = await authz(slug);
  if (!r.ok) return { ok: false, message: r.message };
  const p = casesFile.safeParse(data);
  if (!p.success) return { ok: false, message: `檔案格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const result = await importCases(createAdminClient(), r.ctx.tenant.id, r.ctx.user.id, p.data, dryRun, { recordPayments: !!recordPayments });
    if (!dryRun) {
      await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "migrate.cases",
        summary: `匯入均祐企業案件：新增 ${result.created}、已存在 ${result.existed}、可能重複略過 ${result.duplicates}；新客戶 ${result.newCustomers}；交付紀錄新增 ${result.items.added}；社群帳號對應 ${result.links.linked}；補記收款 ${result.payments}` });
      revalidatePath(`/app/${slug}`, "layout");
    }
    return { ok: true, result };
  } catch (e) {
    return { ok: false, message: `${dryRun ? "預覽" : "匯入"}失敗：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 公司費用與訂閱：一樣先預覽、再匯入 */
export async function runExpensesImport(slug: string, data: unknown, dryRun: boolean): Promise<{ ok: boolean; message?: string; result?: ExpensesResult }> {
  const r = await authz(slug, "migrate.expenses");
  if (!r.ok) return { ok: false, message: r.message };
  if (!r.ctx.permissions.has("revenue.manage")) return { ok: false, message: "需要「合作夥伴與分潤設定」權限" };
  const p = expensesFile.safeParse(data);
  if (!p.success) return { ok: false, message: `檔案格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const result = await importExpenses(createAdminClient(), r.ctx.tenant.id, r.ctx.user.id, p.data, dryRun);
    if (!dryRun) {
      await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "migrate.expenses",
        summary: `匯入均祐企業公司費用：訂閱新增 ${result.subscriptions.added}、支出新增 ${result.payments.added}（已存在 ${result.payments.existed}、明細對不起來 ${result.payments.bad.length}）` });
      revalidatePath(`/app/${slug}`, "layout");
    }
    return { ok: true, result };
  } catch (e) {
    return { ok: false, message: `${dryRun ? "預覽" : "匯入"}失敗：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 知識庫：一樣先預覽、再匯入 */
export async function runKnowledgeImport(slug: string, data: unknown, dryRun: boolean): Promise<{ ok: boolean; message?: string; result?: KnowledgeResult }> {
  const r = await authorizeTenantAction(slug, { module: "knowledge", permission: "knowledge.manage" }, "migrate.knowledge");
  if (!r.ok) return { ok: false, message: r.message };
  if (!r.ctx.permissions.has("settings.manage")) return { ok: false, message: "只有老闆可以匯入" };
  if (!migrationTenantSlug() || migrationTenantSlug() !== r.ctx.tenant.slug) return { ok: false, message: "這家商家沒有設定均祐企業搬遷（伺服器設定 SOCIAL_SYNC_TENANT_SLUG）" };
  const p = knowledgeFile.safeParse(data);
  if (!p.success) return { ok: false, message: `檔案格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const result = await importKnowledge(createAdminClient(), r.ctx.tenant.id, r.ctx.user.id, p.data, dryRun);
    if (!dryRun) {
      await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "migrate.knowledge",
        summary: `匯入均祐企業知識：新增 ${result.added}、已存在 ${result.existed}、歷史版本 ${result.versions}` });
      revalidatePath(`/app/${slug}`, "layout");
    }
    return { ok: true, result };
  } catch (e) {
    return { ok: false, message: `${dryRun ? "預覽" : "匯入"}失敗：${e instanceof Error ? e.message : String(e)}` };
  }
}
