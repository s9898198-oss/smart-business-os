"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { authorizeTenantAction } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { writeAudit } from "@/lib/audit";
import type { FormResult } from "@/components/ui/action-form";
import { ORIGIN_LABEL, VERIFY_LABEL, parseTags } from "./labels";

/** 知識庫：以使用者身分寫入，RLS 再檢查一次（要「管理知識庫」權限，預設只有老闆） */
const str = (f: FormData, k: string, max = 8000) => String(f.get(k) ?? "").trim().slice(0, max);
const auth = (slug: string, action: string) => authorizeTenantAction(slug, { module: "knowledge", permission: "knowledge.manage" }, action);

function fields(form: FormData) {
  const origin = str(form, "origin");
  const verification = str(form, "verification");
  return {
    title: str(form, "title", 200), content: str(form, "content"), applies_when: str(form, "appliesWhen", 1000),
    rationale: str(form, "rationale", 2000), outcome: str(form, "outcome", 2000), tags: parseTags(str(form, "tags", 1000)),
    origin: origin in ORIGIN_LABEL ? origin : "user_decision", verification: verification in VERIFY_LABEL ? verification : "unverified",
    owner_only: form.get("ownerOnly") === "on",
  };
}

export async function addKnowledge(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug", 100);
  const r = await auth(slug, "knowledge.add");
  if (!r.ok) return { ok: false, message: r.message };
  const f = fields(form);
  if (!f.title || !f.content) return { ok: false, message: "標題和內容都要填" };
  const status = form.get("active") === "on" ? "active" : "draft";
  const supabase = await createClient();
  const { data, error } = await supabase.from("knowledge_items").insert({ tenant_id: r.ctx.tenant.id, ...f, status, created_by: r.ctx.user.id, updated_by: r.ctx.user.id }).select("id").single();
  if (error || !data) return { ok: false, message: "資料庫拒絕這次新增" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "knowledge.add", targetType: "knowledge", targetId: data.id, summary: `新增知識「${f.title}」` });
  revalidatePath(`/app/${slug}/knowledge`);
  redirect(`/app/${slug}/knowledge/${data.id}`);
}

export async function saveKnowledge(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug", 100);
  const id = str(form, "id", 100);
  const r = await auth(slug, "knowledge.edit");
  if (!r.ok) return { ok: false, message: r.message };
  const f = fields(form);
  if (!f.title || !f.content) return { ok: false, message: "標題和內容都要填" };
  const supabase = await createClient();
  const { data: before } = await supabase.from("knowledge_items").select("title, version").eq("tenant_id", r.ctx.tenant.id).eq("id", id).maybeSingle();
  if (!before) return { ok: false, message: "找不到這條知識" };
  const { data: v, error } = await supabase.rpc("update_knowledge", {
    p_id: id, p_title: f.title, p_content: f.content, p_applies_when: f.applies_when, p_rationale: f.rationale, p_outcome: f.outcome,
    p_tags: f.tags, p_origin: f.origin, p_verification: f.verification, p_owner_only: f.owner_only, p_reason: str(form, "reason", 300),
  });
  if (error) return { ok: false, message: "資料庫拒絕這次修改" };
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "knowledge.edit", targetType: "knowledge", targetId: id,
    summary: `修改知識「${f.title}」${v !== before.version ? `（第 ${before.version} 版 → 第 ${v} 版）` : "（內容沒變）"}` });
  revalidatePath(`/app/${slug}/knowledge`, "layout");
  return { ok: true, message: v !== before.version ? `已儲存，舊內容留成第 ${before.version} 版` : "內容沒有變" };
}

export async function setKnowledgeStatus(_: FormResult, form: FormData): Promise<FormResult> {
  const slug = str(form, "slug", 100);
  const id = str(form, "id", 100);
  const status = str(form, "status", 20);
  if (!["active", "retired", "draft"].includes(status)) return { ok: false, message: "狀態不對" };
  const r = await auth(slug, "knowledge.status");
  if (!r.ok) return { ok: false, message: r.message };
  const supabase = await createClient();
  const { data, error } = await supabase.from("knowledge_items").update({ status, updated_by: r.ctx.user.id }).eq("tenant_id", r.ctx.tenant.id).eq("id", id).select("title");
  if (error || !data?.length) return { ok: false, message: "資料庫拒絕這次修改" };
  const label = status === "active" ? "確認生效" : status === "retired" ? "停用" : "改回待確認";
  await writeAudit({ tenantId: r.ctx.tenant.id, actorId: r.ctx.user.id, actorEmail: r.ctx.user.email, action: "knowledge.status", targetType: "knowledge", targetId: id, summary: `知識「${data[0].title}」${label}` });
  revalidatePath(`/app/${slug}/knowledge`, "layout");
  return { ok: true, message: `已${label}` };
}
