import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { readMeta, type MetaFetch } from "./meta";
import { saveThreads } from "./store";

/** 粉專私訊同步只開給設定的那一家（伺服器設定 INBOX_SYNC_TENANT_SLUG、META_PAGE_TOKEN） */
export function inboxConfig() {
  return { tenantSlug: process.env.INBOX_SYNC_TENANT_SLUG ?? process.env.SOCIAL_SYNC_TENANT_SLUG ?? "", token: process.env.META_PAGE_TOKEN ?? "" };
}

/** 錯誤訊息存進資料庫前，把權杖遮掉（以防網路錯誤把網址帶出來） */
const clean = (s: string) => s.replace(/access_token=[^&\s"]+/g, "access_token=***");

/** 讀 Meta 新訊息（只讀），每個平台各記一筆同步紀錄；某個平台失敗時它的水位不往前，下次補抓 */
export type MetaPlatform = "facebook" | "instagram";
export const META_PLATFORMS: MetaPlatform[] = ["facebook", "instagram"];

/** FB、IG 哪些打開同步（沒有設定＝關） */
export async function metaEnabled(admin: SupabaseClient, tenantId: string): Promise<MetaPlatform[]> {
  const { data, error } = await admin.from("social_provider_settings").select("provider, sync_enabled").eq("tenant_id", tenantId).in("provider", META_PLATFORMS);
  if (error) throw new Error(error.message);
  return META_PLATFORMS.filter((p) => (data ?? []).some((r) => r.provider === p && r.sync_enabled));
}

export async function syncMeta(admin: SupabaseClient, tenantId: string, fetcher?: MetaFetch, mode: "incremental" | "manual" = "incremental"): Promise<{ ok: boolean; skipped?: boolean; message?: string; error?: string }> {
  const { token } = inboxConfig();
  const on = await metaEnabled(admin, tenantId);
  // FB、IG 都暫停：不打 Meta 的 API，也不留同步紀錄
  if (!on.length) return { ok: false, skipped: true, error: "FB、IG 都暫停同步了" };
  const started = new Date().toISOString();
  const since: Record<string, string | null> = {};
  for (const p of on) {
    const { data } = await admin.from("inbox_sync_runs").select("started_at").eq("tenant_id", tenantId).eq("source", "meta").eq("platform", p).eq("ok", true).order("started_at", { ascending: false }).limit(1).maybeSingle();
    since[p] = (data?.started_at as string | undefined) ?? null;
  }
  if (!token) {
    await admin.from("inbox_sync_runs").insert({ tenant_id: tenantId, source: "meta", platform: "", ok: false, finished_at: started, error: "伺服器還沒設定 META_PAGE_TOKEN" });
    return { ok: false, error: "伺服器還沒設定 META_PAGE_TOKEN" };
  }
  try {
    const instagramRecheckFrom = mode === "manual" ? Date.parse(started) - 24 * 60 * 60_000 : undefined;
    const r = await readMeta(token, { since, fetcher, platforms: on, instagramRecheckFrom });
    const out: string[] = [];
    for (const p of on) {
      const label = p === "facebook" ? "FB" : "IG";
      const err = clean(r.errors.filter((e) => e.startsWith(label)).join("；"));
      const mine = r.threads.filter((t) => t.platform === p);
      const saved = err && !mine.length ? { threads: 0, read: 0, added: 0 } : await saveThreads(admin, tenantId, "meta", mine);
      const note = [...r.notes.filter((n) => n.startsWith(label)), r.capped.includes(p) ? "對話太多，這次沒讀完" : ""].filter(Boolean).join("；");
      await admin.from("inbox_sync_runs").insert({
        tenant_id: tenantId, source: "meta", platform: p, started_at: started, finished_at: new Date().toISOString(),
        ok: !err, threads: saved.threads, messages_read: saved.read, messages_added: saved.added, error: err.slice(0, 1000), note: clean(note).slice(0, 1000),
      });
      const partial = mode === "manual" && note ? `（${clean(note)}）` : "";
      out.push(`${label} ${err ? `失敗：${err}` : `${saved.threads} 串、新增 ${saved.added} 則${partial}`}`);
    }
    return { ok: !r.errors.length, message: out.join("；") };
  } catch (e) {
    const msg = clean(e instanceof Error ? e.message : String(e));
    await admin.from("inbox_sync_runs").insert({ tenant_id: tenantId, source: "meta", platform: "", started_at: started, finished_at: new Date().toISOString(), ok: false, error: msg.slice(0, 1000) });
    return { ok: false, error: msg };
  }
}

export async function metaStale(admin: SupabaseClient, tenantId: string, minutes = 2) {
  const { data } = await admin.from("inbox_sync_runs").select("started_at, ok, error").eq("tenant_id", tenantId).eq("source", "meta").order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return true;
  // Meta 說呼叫太頻繁（限流）時，至少隔 1 小時才再自動試
  const limited = data.ok === false && /\(#(4|17|32|613)\)|rate limit|too many calls/i.test(String(data.error ?? ""));
  return Date.now() - new Date(data.started_at as string).getTime() > (limited ? Math.max(minutes, 60) : minutes) * 60_000;
}
