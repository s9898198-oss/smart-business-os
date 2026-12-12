"use server";
import { revalidatePath } from "next/cache";
import { authorizeTenantAction } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import type { FormResult } from "@/components/ui/action-form";
import { batchStats, planWorks, signUploads, verifyFiles, worksManifest, type BatchStats, type PlanResult, type VerifyResult } from "@/lib/works/files";

/**
 * 作品檔案：要能用「社群行銷」（老闆、店長）。檔案不經過這裡，瀏覽器拿一次性權杖直接傳到私有儲存空間；
 * 這裡只負責權限、建紀錄、發權杖、讀回來核對。
 */
const auth = (slug: string, action: string) => authorizeTenantAction(slug, { module: "social" }, action);
type Res<T> = { ok: true; data: T } | { ok: false; message: string };
const fail = (e: unknown) => ({ ok: false as const, message: e instanceof Error ? e.message : String(e) });

/** 預覽（dryRun）或建立紀錄；一次一批，避免超過伺服器動作的大小上限 */
export async function planWorksUpload(slug: string, manifest: unknown, dryRun: boolean): Promise<Res<PlanResult>> {
  const r = await auth(slug, "works.upload");
  if (!r.ok) return { ok: false, message: r.message };
  const p = worksManifest.safeParse(manifest);
  if (!p.success) return { ok: false, message: `清單格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const data = await planWorks(createAdminClient(), r.ctx.tenant.id, r.ctx.user.id, p.data, dryRun);
    return { ok: true, data };
  } catch (e) { return fail(e); }
}

export async function signWorkUploads(slug: string, ids: string[]): Promise<Res<Awaited<ReturnType<typeof signUploads>>>> {
  const r = await auth(slug, "works.upload");
  if (!r.ok) return { ok: false, message: r.message };
  if (!Array.isArray(ids) || ids.length > 20 || ids.some((x) => typeof x !== "string")) return { ok: false, message: "一次最多 20 個檔案" };
  try { return { ok: true, data: await signUploads(createAdminClient(), r.ctx.tenant.id, ids) }; } catch (e) { return fail(e); }
}

export async function verifyWorkUploads(slug: string, items: { id: string; thumb: boolean }[]): Promise<Res<VerifyResult[]>> {
  const r = await auth(slug, "works.upload");
  if (!r.ok) return { ok: false, message: r.message };
  if (!Array.isArray(items) || items.length > 10) return { ok: false, message: "一次最多核對 10 個檔案" };
  const list = items.filter((i) => i && typeof i.id === "string").map((i) => ({ id: i.id, thumb: !!i.thumb }));
  try { return { ok: true, data: await verifyFiles(createAdminClient(), r.ctx.tenant.id, list) }; } catch (e) { return fail(e); }
}

/** 全部傳完：對帳數字＋記一筆操作紀錄 */
export async function finishWorksUpload(slug: string, batchIds: string[], picked: { files: number; bytes: number; skipped: number }): Promise<Res<BatchStats[]>> {
  const r = await auth(slug, "works.upload");
  if (!r.ok) return { ok: false, message: r.message };
  try {
    const stats = await batchStats(createAdminClient(), r.ctx.tenant.id, (batchIds ?? []).filter((x) => typeof x === "string").slice(0, 60));
    const v = stats.reduce((a, s) => a + s.verified, 0);
    const bad = stats.reduce((a, s) => a + s.mismatch + s.pending, 0);
    await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "works.upload", result: bad ? "failed" : "success",
      summary: `上傳作品 ${stats.length} 批：資料夾 ${Number(picked?.files) || 0} 檔，BOS 已核對 ${v} 檔${bad ? `，還有 ${bad} 檔沒對上` : ""}${picked?.skipped ? `；略過系統檔 ${picked.skipped}` : ""}` });
    revalidatePath(`/app/${slug}/social/works`, "layout");
    return { ok: true, data: stats };
  } catch (e) { return fail(e); }
}

/** 一批作品掛到哪個案件（以使用者身分寫入，RLS 再檢查；案件一定要同一家） */
export async function setBatchOrder(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = String(form.get("slug") ?? "");
  const id = String(form.get("id") ?? "");
  const orderId = String(form.get("orderId") ?? "") || null;
  const r = await auth(slug, "works.link");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data: before } = await supabase.from("work_batches").select("brand, folder, order_id").eq("tenant_id", r.ctx.tenant.id).eq("id", id).maybeSingle();
  if (!before) return { ok: false, message: "找不到這批作品" };
  const { data, error } = await supabase.from("work_batches").update({ order_id: orderId }).eq("tenant_id", r.ctx.tenant.id).eq("id", id).select("id");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "works.link", targetType: "work_batch", targetId: id,
    summary: `作品 ${before.brand}/${before.folder} ${orderId ? "掛到案件" : "取消掛案件"}`, before: { order_id: before.order_id }, after: { order_id: orderId } });
  revalidatePath(`/app/${slug}/social/works`, "layout");
  return { ok: true, message: "已儲存" };
}
