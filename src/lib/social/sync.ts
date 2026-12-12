import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ProviderError, readBuffer, readPostForMe, type FetchLike, type RemoteSnapshot } from "./providers";
import { saveSnapshot } from "./store";

export type Provider = "postforme" | "buffer";
export type SyncTrigger = "manual" | "auto" | "cron";

/**
 * 社群排程只讀同步只開給「我們公司」那一家（金鑰是我們自己的 Post for Me／Buffer 帳號）。
 * 伺服器設定：SOCIAL_SYNC_TENANT_SLUG（例：shawn-media-test）、POSTFORME_API_KEY、BUFFER_API_KEY。
 */
export function socialConfig() {
  return {
    tenantSlug: process.env.SOCIAL_SYNC_TENANT_SLUG ?? "",
    keys: { postforme: process.env.POSTFORME_API_KEY ?? "", buffer: process.env.BUFFER_API_KEY ?? "" } as Record<Provider, string>,
  };
}

export async function syncProvider(admin: SupabaseClient, tenantId: string, provider: Provider, trigger: SyncTrigger, fetcher?: FetchLike): Promise<{ ok: boolean; error?: string; accounts: number; posts: number }> {
  const key = socialConfig().keys[provider];
  const { data: run } = await admin.from("social_sync_runs").insert({ tenant_id: tenantId, provider, trigger }).select("id, started_at").single();
  const finish = (patch: Record<string, unknown>) => admin.from("social_sync_runs").update({ finished_at: new Date().toISOString(), ...patch }).eq("id", run!.id);
  if (!key) {
    await finish({ ok: false, error: "伺服器還沒設定金鑰" });
    return { ok: false, error: "伺服器還沒設定金鑰", accounts: 0, posts: 0 };
  }
  try {
    const snap: RemoteSnapshot = provider === "postforme" ? await readPostForMe(key, fetcher) : await readBuffer(key, fetcher);
    await saveSnapshot(admin, tenantId, provider, snap, run!.started_at as string);
    // 綁了帳號的案件：交付數字跟著重算（圖文＝服務期內的貼文）
    await admin.rpc("refresh_tenant_delivery", { p_tenant: tenantId });
    await finish({ ok: true, accounts: snap.accounts.length, posts: snap.posts.length });
    return { ok: true, accounts: snap.accounts.length, posts: snap.posts.length };
  } catch (e) {
    const msg = e instanceof ProviderError ? e.message : `同步失敗：${e instanceof Error ? e.message : String(e)}`.slice(0, 1000);
    await finish({ ok: false, error: msg });
    return { ok: false, error: msg, accounts: 0, posts: 0 };
  }
}

/** 距離上次同步超過 minutes 分鐘才跑（開頁面時自動更新用） */
export async function isStale(admin: SupabaseClient, tenantId: string, provider: Provider, minutes = 10): Promise<boolean> {
  const { data } = await admin.from("social_sync_runs").select("started_at").eq("tenant_id", tenantId).eq("provider", provider).order("started_at", { ascending: false }).limit(1).maybeSingle();
  return !data || Date.now() - new Date(data.started_at as string).getTime() > minutes * 60_000;
}
