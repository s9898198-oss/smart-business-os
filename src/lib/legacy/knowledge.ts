import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { LEGACY_COMPANY, categoryFromTags } from "@/lib/knowledge/categories";

/**
 * 均祐企業的知識 → BOS 總平台「企業知識庫」（scripts/migrate/export_knowledge.py 匯出的檔案）。平台層資料，沒有商家之分。
 *   * 均祐企業的編號記在 legacy_ref：已經匯過的不動（在 BOS 改過的也不會被蓋掉）
 *   * 狀態、驗證程度、機密（只有平台負責人看得到）、標籤、來源、建立與確認時間照搬
 *   * 歷史版本：均祐企業的版本紀錄有兩種：剛建立時存一份「目前內容」，之後每次更正前存一份「改之前的內容」。
 *     跟目前內容一樣的那份不算歷史；其他都是舊版。均祐企業改內容時沒把條目版本號往上加，所以目前版本號要重算
 */
export function legacyHistory<V extends { version: number; snapshot: Record<string, unknown> }>(k: { version: number; title: string; content: string; versions: V[] }) {
  const same = (v: V) =>
    String(v.snapshot.content ?? k.content).trim() === k.content.trim() && String(v.snapshot.title ?? k.title).trim() === k.title.trim();
  const history = k.versions.filter((v) => !same(v)).sort((a, b) => a.version - b.version);
  const top = Math.max(0, ...history.map((v) => v.version));
  const current = history.length ? Math.max(k.version, top + 1) : Math.max(k.version, ...k.versions.map((v) => v.version));
  return { current, history };
}

const ts = z.string().max(40).nullable();
export const knowledgeFile = z.object({
  kind: z.literal("junyo-knowledge"), version: z.literal(1),
  counts: z.object({ items: z.number().int(), active: z.number().int(), draft: z.number().int(), retired: z.number().int(), owner_only: z.number().int(), tags: z.number().int(), versions: z.number().int() }).passthrough(),
  items: z.array(z.object({
    ref: z.string().min(1).max(100), code: z.string().max(60), title: z.string().trim().min(1).max(200), content: z.string().trim().min(1).max(8000),
    applies_when: z.string().max(1000), rationale: z.string().max(2000), outcome: z.string().max(2000),
    origin: z.enum(["user_decision", "user_idea", "user_experience", "ai_suggestion", "customer_reaction"]),
    status: z.enum(["draft", "active", "retired"]), verification: z.enum(["unverified", "observed", "verified"]),
    owner_only: z.boolean(), confidence: z.number().int().min(0).max(100).nullable(), version: z.number().int().min(1).max(10000),
    created_at: ts, updated_at: ts, approved_at: ts,
    tags: z.array(z.string().trim().min(1).max(40)).max(20),
    sources: z.array(z.object({ type: z.string().max(40), ref: z.string().max(300), date: z.string().max(30), excerpt: z.string().max(1000) })).max(20),
    versions: z.array(z.object({ version: z.number().int().min(1), snapshot: z.record(z.string(), z.unknown()), change_reason: z.string().max(300), at: ts })).max(200),
  })).max(5000),
});
export type KnowledgeFile = z.infer<typeof knowledgeFile>;
export type KnowledgeResult = {
  added: number; existed: number; versions: number;
  bos: { items: number; active: number; draft: number; retired: number; ownerOnly: number; tags: number; versions: number } | null;
};

const must =<T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };
const when = (s: string | null) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);

export async function importKnowledge(admin: SupabaseClient, userId: string, file: KnowledgeFile, dryRun: boolean): Promise<KnowledgeResult> {
  const out: KnowledgeResult = { added: 0, existed: 0, versions: 0, bos: null };
  const have = new Set((must(await admin.from("platform_knowledge_items").select("legacy_ref").neq("legacy_ref", "")) as { legacy_ref: string }[]).map((r) => r.legacy_ref));
  for (const k of file.items) {
    if (have.has(k.ref)) { out.existed++; continue; }
    const { current, history } = legacyHistory(k);
    out.added++;
    out.versions += history.length;
    if (dryRun) continue;
    const created = when(k.created_at) ?? new Date().toISOString();
    const row = must(await admin.from("platform_knowledge_items").insert({
      code: k.code, title: k.title, content: k.content, applies_when: k.applies_when, rationale: k.rationale, outcome: k.outcome,
      origin: k.origin, status: k.status, verification: k.verification, owner_only: k.owner_only, tags: [...new Set(k.tags)], sources: k.sources,
      company: LEGACY_COMPANY, category: categoryFromTags(k.tags),
      confidence: k.confidence, version: current, legacy_ref: k.ref, created_by: userId, updated_by: userId,
      approved_at: k.status === "active" ? (when(k.approved_at) ?? created) : when(k.approved_at), created_at: created, updated_at: when(k.updated_at) ?? created,
    }).select("id").single()) as { id: string };
    if (history.length) must(await admin.from("platform_knowledge_versions").insert(history.map((v) => ({
      item_id: row.id, version: v.version, snapshot: v.snapshot, change_reason: v.change_reason || "均祐企業的舊版本", changed_by: null, created_at: when(v.at) ?? created,
    }))).select("id"));
  }
  if (!dryRun) {
    // 對帳只算這個檔案裡的知識（平台層沒有商家之分，不能把別的來源算進來）
    type Row = { id: string; status: string; owner_only: boolean; tags: string[] };
    const refs = file.items.map((k) => k.ref);
    const rows: Row[] = [];
    for (let i = 0; i < refs.length; i += 200) rows.push(...(must(await admin.from("platform_knowledge_items").select("id, status, owner_only, tags").in("legacy_ref", refs.slice(i, i + 200))) as Row[]));
    const ids = rows.map((r) => r.id);
    let versions = 0;
    for (let i = 0; i < ids.length; i += 200) versions += (await admin.from("platform_knowledge_versions").select("id", { count: "exact", head: true }).in("item_id", ids.slice(i, i + 200))).count ?? 0;
    out.bos = {
      items: rows.length, active: rows.filter((r) => r.status === "active").length, draft: rows.filter((r) => r.status === "draft").length,
      retired: rows.filter((r) => r.status === "retired").length, ownerOnly: rows.filter((r) => r.owner_only).length,
      tags: rows.reduce((a, r) => a + r.tags.length, 0), versions,
    };
  }
  return out;
}
