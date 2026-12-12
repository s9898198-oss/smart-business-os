import type { SupabaseClient } from "@supabase/supabase-js";

export type InboxMessage = { externalId: string; direction: "in" | "out"; body: string; sentAt: string; bySystem?: boolean };
export type InboxThread = {
  platform: "facebook" | "instagram"; contactExternalId: string; contactName: string; conversationId?: string;
  messages: InboxMessage[];
  // 只有匯入舊資料時才帶：追蹤狀態（同步新訊息時不會蓋掉在 BOS 改過的狀態）
  legacy?: { ref: string; stage?: string; quotedAt?: string | null; handoffAt?: string | null; followedUp?: boolean; note?: string };
};

const chunks = <T,>(xs: T[], n = 500): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));
const STAGES = new Set(["open", "later", "won", "lost", "stop"]);
const iso = (v: string | null | undefined) => { if (!v) return null; const d = new Date(v); return Number.isNaN(d.getTime()) ? null : d.toISOString(); };

/**
 * 寫入對話與訊息（伺服器專用，service_role）。
 * 同一平台的同一則訊息（mid）只記一次：重送、亂序、匯入與同步重疊都不會重複。
 * 回傳實際新增的訊息數。
 */
export async function saveThreads(admin: SupabaseClient, tenantId: string, source: "legacy" | "meta", threads: InboxThread[]): Promise<{ threads: number; read: number; added: number }> {
  const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };
  const valid = threads.filter((t) => (t.platform === "facebook" || t.platform === "instagram") && t.contactExternalId);
  const ids = new Map<string, string>();

  // 先確保對話存在（不覆寫已有的追蹤狀態）；名稱與對話編號有新的才更新
  for (const part of chunks(valid)) {
    must(await admin.from("inbox_threads").upsert(part.map((t) => ({
      tenant_id: tenantId, platform: t.platform, contact_external_id: t.contactExternalId.slice(0, 100),
    })), { onConflict: "tenant_id,platform,contact_external_id", ignoreDuplicates: true }).select("id"));
    const rows = must(await admin.from("inbox_threads").select("id, platform, contact_external_id, contact_name, conversation_id").eq("tenant_id", tenantId)
      .in("contact_external_id", part.map((t) => t.contactExternalId.slice(0, 100)))) as { id: string; platform: string; contact_external_id: string; contact_name: string; conversation_id: string }[];
    for (const r of rows) ids.set(`${r.platform}:${r.contact_external_id}`, r.id);
    for (const t of part) {
      const row = rows.find((r) => r.platform === t.platform && r.contact_external_id === t.contactExternalId.slice(0, 100));
      if (!row) continue;
      const patch: Record<string, unknown> = {};
      if (t.contactName && t.contactName !== row.contact_name) patch.contact_name = t.contactName.slice(0, 200);
      if (t.conversationId && t.conversationId !== row.conversation_id) patch.conversation_id = t.conversationId.slice(0, 200);
      if (t.legacy) {
        patch.legacy_ref = t.legacy.ref.slice(0, 100);
        if (t.legacy.stage && STAGES.has(t.legacy.stage)) patch.stage = t.legacy.stage;
        if (t.legacy.quotedAt !== undefined) patch.quoted_at = iso(t.legacy.quotedAt);
        if (t.legacy.handoffAt !== undefined) patch.handoff_at = iso(t.legacy.handoffAt);
        if (t.legacy.followedUp !== undefined) patch.followed_up = !!t.legacy.followedUp;
        if (t.legacy.note) patch.note = t.legacy.note.slice(0, 2000);
      }
      if (Object.keys(patch).length) must(await admin.from("inbox_threads").update(patch).eq("id", row.id).select("id"));
    }
  }

  let read = 0, added = 0;
  const touched = new Set<string>();
  const msgs = valid.flatMap((t) => {
    const threadId = ids.get(`${t.platform}:${t.contactExternalId.slice(0, 100)}`);
    if (!threadId) return [];
    return t.messages.filter((m) => m.externalId && iso(m.sentAt)).map((m) => ({
      tenant_id: tenantId, thread_id: threadId, platform: t.platform, external_id: m.externalId.slice(0, 300),
      direction: m.direction === "out" ? "out" : "in", body: (m.body ?? "").slice(0, 8000), sent_at: iso(m.sentAt)!, by_system: !!m.bySystem, source,
    }));
  });
  // 同一批裡重複的 mid 先去掉
  const uniq = [...new Map(msgs.map((m) => [`${m.platform}:${m.external_id}`, m])).values()];
  read = msgs.length;
  for (const part of chunks(uniq)) {
    const rows = must(await admin.from("inbox_messages").upsert(part, { onConflict: "tenant_id,platform,external_id", ignoreDuplicates: true }).select("thread_id")) as { thread_id: string }[];
    added += rows.length;
    for (const r of rows) touched.add(r.thread_id);
  }
  for (const id of touched) must(await admin.rpc("inbox_refresh_thread", { p_thread: id }));
  return { threads: valid.length, read, added };
}
