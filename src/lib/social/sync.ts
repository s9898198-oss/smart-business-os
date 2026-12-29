import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { ProviderError, readBuffer, readPostForMe, type FetchLike, type RemoteSnapshot } from "./providers";
import { saveSnapshot } from "./store";

export type Provider = "postforme" | "buffer";
export type SyncTrigger = "manual" | "auto" | "cron";
export const PROVIDERS: Provider[] = ["postforme", "buffer"];
export const PROVIDER_LABEL: Record<Provider, string> = { postforme: "Post for Me", buffer: "Buffer" };

/**
 * 社群排程只讀同步只開給「我們公司」那一家（金鑰是我們自己的 Post for Me／Buffer 帳號）。
 * 伺服器設定：SOCIAL_SYNC_TENANT_SLUG（例：shawn-media-test）、POSTFORME_API_KEY、BUFFER_API_KEY。
 * 每個平台還要商家自己打開「同步」（social_provider_settings）；沒打開的平台一律不打 API。
 */
export function socialConfig() {
  return {
    tenantSlug: process.env.SOCIAL_SYNC_TENANT_SLUG ?? "",
    keys: { postforme: process.env.POSTFORME_API_KEY ?? "", buffer: process.env.BUFFER_API_KEY ?? "" } as Record<Provider, string>,
  };
}

/** 這家商家打開同步的平台（沒有設定＝關） */
export async function enabledProviders(admin: SupabaseClient, tenantId: string): Promise<Set<Provider>> {
  const { data, error } = await admin.from("social_provider_settings").select("provider, sync_enabled").eq("tenant_id", tenantId);
  if (error) throw new Error(error.message);
  return new Set((data ?? []).filter((r) => r.sync_enabled).map((r) => r.provider as Provider));
}

export type SyncResult = { ok: boolean; skipped?: "off" | "no_key" | "fresh"; error?: string; accounts: number; posts: number };

export async function syncProvider(admin: SupabaseClient, tenantId: string, provider: Provider, trigger: SyncTrigger, fetcher?: FetchLike, key = socialConfig().keys[provider]): Promise<SyncResult> {
  // 最後一道關卡：商家沒打開這個平台，就不打 API、也不留同步紀錄
  if (!(await enabledProviders(admin, tenantId)).has(provider)) return { ok: false, skipped: "off", accounts: 0, posts: 0 };
  const { data: run } = await admin.from("social_sync_runs").insert({ tenant_id: tenantId, provider, trigger }).select("id, started_at").single();
  const finish = (patch: Record<string, unknown>) => admin.from("social_sync_runs").update({ finished_at: new Date().toISOString(), ...patch }).eq("id", run!.id);
  if (!key) {
    await finish({ ok: false, error: "伺服器還沒設定金鑰" });
    return { ok: false, skipped: "no_key", error: "伺服器還沒設定金鑰", accounts: 0, posts: 0 };
  }
  try {
    const snap: RemoteSnapshot = provider === "postforme" ? await readPostForMe(key, fetcher) : await readBuffer(key, fetcher);
    await saveSnapshot(admin, tenantId, provider, snap, run!.started_at as string);
    // 綁了帳號的案件：交付數字跟著重算（圖文＝服務期內的貼文）
    const { error: refreshError } = await admin.rpc("refresh_tenant_delivery", { p_tenant: tenantId });
    if (refreshError) throw new Error(refreshError.message);
    await finish({ ok: true, accounts: snap.accounts.length, posts: snap.posts.length });
    return { ok: true, accounts: snap.accounts.length, posts: snap.posts.length };
  } catch (e) {
    const msg = e instanceof ProviderError ? e.message : `連線出錯：${e instanceof Error ? e.message : String(e)}`.slice(0, 1000);
    await finish({ ok: false, error: msg });
    return { ok: false, error: msg, accounts: 0, posts: 0 };
  }
}

/**
 * 同步這家商家所有打開的平台。各平台分開跑、互不影響：一個出錯（額度用完、金鑰錯、網路斷）不會擋到其他平台。
 * staleMinutes：只同步距離上次超過這麼久的（開頁面自動更新用）。
 */
export async function syncEnabled(admin: SupabaseClient, tenantId: string, trigger: SyncTrigger, opts: { staleMinutes?: number; fetchers?: Partial<Record<Provider, FetchLike>>; keys?: Partial<Record<Provider, string>> } = {}): Promise<Partial<Record<Provider, SyncResult>>> {
  const on = await enabledProviders(admin, tenantId);
  const keys = { ...socialConfig().keys, ...opts.keys };
  const out: Partial<Record<Provider, SyncResult>> = {};
  await Promise.all(PROVIDERS.map(async (p) => {
    if (!on.has(p)) { out[p] = { ok: false, skipped: "off", accounts: 0, posts: 0 }; return; }
    if (!keys[p]) { out[p] = { ok: false, skipped: "no_key", error: "伺服器還沒設定金鑰", accounts: 0, posts: 0 }; return; }
    try {
      if (opts.staleMinutes && !(await isStale(admin, tenantId, p, opts.staleMinutes))) { out[p] = { ok: true, skipped: "fresh", accounts: 0, posts: 0 }; return; }
      out[p] = await syncProvider(admin, tenantId, p, trigger, opts.fetchers?.[p], keys[p]);
    } catch (e) {
      out[p] = { ok: false, error: `連線出錯：${e instanceof Error ? e.message : String(e)}`.slice(0, 1000), accounts: 0, posts: 0 };
    }
  }));
  return out;
}

/**
 * 距離上次同步超過 minutes 分鐘才跑（開頁面時自動更新用）。
 * Buffer 上次是額度用完（429）的話，至少隔 6 小時才再自動試，避免一直打、把額度耗得更兇。
 * Post for Me 的限制是每分鐘計算，過一分鐘就恢復，照一般間隔重試即可。
 */
export async function isStale(admin: SupabaseClient, tenantId: string, provider: Provider, minutes = 10): Promise<boolean> {
  const { data } = await admin.from("social_sync_runs").select("started_at, ok, error").eq("tenant_id", tenantId).eq("provider", provider).order("started_at", { ascending: false }).limit(1).maybeSingle();
  if (!data) return true;
  const wait = provider === "buffer" && data.ok === false && String(data.error ?? "").includes("429") ? Math.max(minutes, 360) : minutes;
  return Date.now() - new Date(data.started_at as string).getTime() > wait * 60_000;
}
