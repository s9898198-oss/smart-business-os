"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePlatformAdmin, type SessionUser } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { writeAudit } from "@/lib/audit";
import type { FormResult } from "@/components/ui/action-form";
import { knowledgeFile, importKnowledge, type KnowledgeResult } from "@/lib/legacy/knowledge";
import { ORIGIN_LABEL, VERIFY_LABEL, parseTags } from "./labels";
import { knFiles, prepareFiles, verifyFiles, type KnVerify } from "@/lib/knowledge/files";

/**
 * 企業知識庫（總平台）：只有平台負責人可以新增、修改、確認、停用、匯入。
 * 以使用者身分寫入，RLS 再檢查一次；商家身分沒有任何規則可以通過。
 */
const BASE = "/admin/knowledge";
const str = (f: FormData, k: string, max = 8000) => String(f.get(k) ?? "").trim().slice(0, max);

async function owner(action: string): Promise<{ ok: true; user: SessionUser } | { ok: false; message: string }> {
  const user = await requirePlatformAdmin();
  const supabase = await createClient();
  const { data } = await supabase.rpc("is_platform_owner");
  if (data === true) return { ok: true, user };
  await writeAudit({ tenantId: null, actorId: user.id, actorEmail: user.email, action, result: "denied", summary: "企業知識庫：不是平台負責人" });
  return { ok: false, message: "只有平台負責人可以修改企業知識庫" };
}

function fields(form: FormData) {
  const origin = str(form, "origin");
  const verification = str(form, "verification");
  return {
    title: str(form, "title", 200), content: str(form, "content"), applies_when: str(form, "appliesWhen", 1000),
    rationale: str(form, "rationale", 2000), outcome: str(form, "outcome", 2000), tags: parseTags(str(form, "tags", 1000)),
    origin: origin in ORIGIN_LABEL ? origin : "user_decision", verification: verification in VERIFY_LABEL ? verification : "unverified",
    owner_only: form.get("ownerOnly") === "on",
    company: str(form, "company", 80), category: str(form, "category", 40),
  };
}

export async function addKnowledge(_: FormResult, form: FormData): Promise<FormResult> {
  const r = await owner("knowledge.add");
  if (!r.ok) return { ok: false, message: r.message };
  const f = fields(form);
  if (!f.title || !f.content) return { ok: false, message: "標題和內容都要填" };
  const status = form.get("active") === "on" ? "active" : "draft";
  const supabase = await createClient();
  const { data, error } = await supabase.from("platform_knowledge_items").insert({ ...f, status, created_by: r.user.id, updated_by: r.user.id }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await writeAudit({ tenantId: null, actorId: r.user.id, actorEmail: r.user.email, action: "knowledge.add", targetType: "knowledge", targetId: data.id, summary: `企業知識庫新增「${f.title}」` });
  revalidatePath(BASE);
  redirect(`${BASE}/${data.id}`);
}

export async function saveKnowledge(_: FormResult, form: FormData): Promise<FormResult> {
  const id = str(form, "id", 100);
  const r = await owner("knowledge.edit");
  if (!r.ok) return { ok: false, message: r.message };
  const f = fields(form);
  if (!f.title || !f.content) return { ok: false, message: "標題和內容都要填" };
  const supabase = await createClient();
  const { data: before } = await supabase.from("platform_knowledge_items").select("title, version").eq("id", id).maybeSingle();
  if (!before) return { ok: false, message: "找不到這條知識" };
  const { data: v, error } = await supabase.rpc("update_platform_knowledge", {
    p_id: id, p_title: f.title, p_content: f.content, p_applies_when: f.applies_when, p_rationale: f.rationale, p_outcome: f.outcome,
    p_tags: f.tags, p_origin: f.origin, p_verification: f.verification, p_owner_only: f.owner_only, p_reason: str(form, "reason", 300),
    p_company: f.company, p_category: f.category,
  });
  if (error) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({ tenantId: null, actorId: r.user.id, actorEmail: r.user.email, action: "knowledge.edit", targetType: "knowledge", targetId: id,
    summary: `企業知識庫修改「${f.title}」${v !== before.version ? `（第 ${before.version} 版 → 第 ${v} 版）` : "（內容沒變）"}` });
  revalidatePath(BASE, "layout");
  return { ok: true, message: v !== before.version ? `已儲存，舊內容留成第 ${before.version} 版` : "內容沒有變" };
}

export async function setKnowledgeStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const id = str(form, "id", 100);
  const status = str(form, "status", 20);
  if (!["active", "retired", "draft"].includes(status)) return { ok: false, message: "狀態不對" };
  const r = await owner("knowledge.status");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data, error } = await supabase.from("platform_knowledge_items").update({ status, updated_by: r.user.id }).eq("id", id).select("title");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  const label = status === "active" ? "確認生效" : status === "retired" ? "停用" : "改回待確認";
  await writeAudit({ tenantId: null, actorId: r.user.id, actorEmail: r.user.email, action: "knowledge.status", targetType: "knowledge", targetId: id, summary: `企業知識庫「${data[0].title}」${label}` });
  revalidatePath(BASE, "layout");
  return { ok: true, message: `已${label}` };
}

/** 從均祐企業匯入：先預覽（不寫入），確認後才匯入；已匯過的不動 */
export async function runKnowledgeImport(data: unknown, dryRun: boolean): Promise<{ ok: boolean; message?: string; result?: KnowledgeResult }> {
  const r = await owner("migrate.knowledge");
  if (!r.ok) return { ok: false, message: r.message };
  const p = knowledgeFile.safeParse(data);
  if (!p.success) return { ok: false, message: `檔案格式不對：${p.error.issues[0]?.path.join(".")} ${p.error.issues[0]?.message}` };
  try {
    const result = await importKnowledge(createAdminClient(), r.user.id, p.data, dryRun);
    if (!dryRun) {
      await writeAudit({ tenantId: null, actorId: r.user.id, actorEmail: r.user.email, action: "migrate.knowledge",
        summary: `匯入均祐企業知識到企業知識庫：新增 ${result.added}、已存在 ${result.existed}、歷史版本 ${result.versions}` });
      revalidatePath(BASE, "layout");
    }
    return { ok: true, result };
  } catch (e) {
    return { ok: false, message: `${dryRun ? "預覽" : "匯入"}失敗：${e instanceof Error ? e.message : String(e)}` };
  }
}

/** 附件：先建好待上傳紀錄、發上傳權杖（瀏覽器直接傳到私有空間）；已經傳過一樣的檔案就略過 */
export async function prepareKnowledgeUpload(itemId: string, files: unknown): Promise<{ ok: boolean; message?: string; skipped?: string[]; uploads?: { id: string; name: string; path: string; token: string }[] }> {
  const r = await owner("knowledge.file");
  if (!r.ok) return { ok: false, message: r.message };
  const p = knFiles.safeParse(files);
  if (!p.success) return { ok: false, message: `檔案不對：${p.error.issues[0]?.message ?? ""}（一次最多 20 個、每個最多 50 MB）` };
  const supabase = await createClient();
  const { data: item } = await supabase.from("platform_knowledge_items").select("id").eq("id", itemId).maybeSingle();
  if (!item) return { ok: false, message: "找不到這條知識" };
  try {
    return { ok: true, ...(await prepareFiles(createAdminClient(), itemId, r.user.id, p.data)) };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** 附件：伺服器讀回來重算 SHA-256，一致才算已核對 */
export async function verifyKnowledgeUpload(itemId: string, ids: string[]): Promise<{ ok: boolean; message?: string; results?: KnVerify[] }> {
  const r = await owner("knowledge.file");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data: item } = await supabase.from("platform_knowledge_items").select("id, title").eq("id", itemId).maybeSingle();
  if (!item) return { ok: false, message: "找不到這條知識" };
  const results = await verifyFiles(createAdminClient(), itemId, (Array.isArray(ids) ? ids : []).map(String));
  const ok = results.filter((x) => x.result === "verified");
  if (ok.length) await writeAudit({ tenantId: null, actorId: r.user.id, actorEmail: r.user.email, action: "knowledge.file", targetType: "knowledge", targetId: itemId,
    summary: `企業知識庫「${item.title}」加了附件：${ok.map((x) => x.name).join("、").slice(0, 300)}` });
  revalidatePath(`${BASE}/${itemId}`);
  return { ok: true, results };
}

/** 附件：拿掉（不刪檔，只是不再顯示） */
export async function removeKnowledgeFile(_: FormResult, form: FormData): Promise<FormResult> {
  const id = str(form, "id", 100), itemId = str(form, "itemId", 100);
  const r = await owner("knowledge.file.remove");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data: f } = await supabase.from("platform_knowledge_files").select("id, name").eq("id", id).eq("item_id", itemId).is("removed_at", null).maybeSingle();
  if (!f) return { ok: false, message: "找不到這個附件" };
  const { error } = await createAdminClient().from("platform_knowledge_files").update({ removed_at: new Date().toISOString() }).eq("id", id);
  if (error) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({ tenantId: null, actorId: r.user.id, actorEmail: r.user.email, action: "knowledge.file.remove", targetType: "knowledge", targetId: itemId, summary: `企業知識庫拿掉附件「${f.name}」（檔案保留）` });
  revalidatePath(`${BASE}/${itemId}`);
  return { ok: true, message: "已拿掉（檔案還留在儲存空間）" };
}
