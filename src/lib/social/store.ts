import type { SupabaseClient } from "@supabase/supabase-js";
import { ProviderError, summarize, type RemoteSnapshot } from "./providers";
import { foldRetries, type RetryAttempt } from "./retry";

const chunks = <T,>(xs: T[], n = 500): T[][] => Array.from({ length: Math.ceil(xs.length / n) }, (_, i) => xs.slice(i * n, i * n + n));

/**
 * 把平台讀回來的快照寫進 BOS（只有伺服器同步程式會呼叫，使用 service_role）。
 * 同一個平台、商家、原編號重跑只會更新同一筆，不會多出重複的帳號、貼文或投放結果。
 * 平台上找不到的帳號與貼文不刪除，只標記 missing_since 待查。
 * 平台突然回傳空清單（之前明明有貼文）時整批不寫入，保留上次的資料。
 * 曾經確認發布成功的結果，之後平台查不到（沒有回傳結果）時維持成功；平台明確說失敗才會改。
 */
export async function saveSnapshot(admin: SupabaseClient, tenantId: string, provider: "postforme" | "buffer", snap: RemoteSnapshot, cutoff: string): Promise<void> {
  const now = new Date().toISOString();
  const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };

  if (!snap.posts.length) {
    const { count, error } = await admin.from("social_posts").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("provider", provider).is("missing_since", null);
    if (error) throw new Error(error.message);
    if (count) throw new ProviderError(`平台回傳空的貼文清單（上次有 ${count} 篇），先保留上次的資料，請到發布平台確認`);
  }

  if (provider === "postforme") {
    const attempts: RetryAttempt[] = [];
    for (let offset = 0; ; offset += 500) {
      const page = must(await admin.from("social_post_retries").select("id, created_at, original_external_id, account_external_id, remote_id")
        .eq("tenant_id", tenantId).order("created_at").order("id").range(offset, offset + 499));
      attempts.push(...page);
      if (page.length < 500) break;
    }
    snap = { ...snap, posts: foldRetries(snap.posts, attempts) };
  }

  // 帳號：平台列出的＋貼文指到但平台沒列出的（先建一筆「狀態不明」）
  const listed = new Map(snap.accounts.map((a) => [a.externalId, a]));
  const referenced = new Set(snap.posts.flatMap((p) => p.targets.map((t) => t.accountId)));
  const listedRows = snap.accounts.map((a) => ({ tenant_id: tenantId, provider, external_id: a.externalId, platform: a.platform, username: a.username, status: a.status, client_ref: a.clientRef, last_synced_at: now, missing_since: null }));
  for (const part of chunks(listedRows)) must(await admin.from("social_accounts").upsert(part, { onConflict: "tenant_id,provider,external_id" }).select("id"));
  // 平台沒列出、但貼文指到的帳號：只在第一次建立佔位列，已存在的不蓋掉原本的平台與名稱
  const unlisted = [...referenced].filter((id) => !listed.has(id)).map((id) => ({ tenant_id: tenantId, provider, external_id: id, status: "unknown" }));
  for (const part of chunks(unlisted)) must(await admin.from("social_accounts").upsert(part, { onConflict: "tenant_id,provider,external_id", ignoreDuplicates: true }).select("id"));
  const accIds = new Map<string, string>();
  for (const part of chunks([...new Set([...listed.keys(), ...referenced])], 200)) {
    const rows = must(await admin.from("social_accounts").select("id, external_id").eq("tenant_id", tenantId).eq("provider", provider).in("external_id", part)) as { id: string; external_id: string }[];
    for (const r of rows) accIds.set(r.external_id, r.id);
  }
  must(await admin.from("social_accounts").update({ missing_since: now }).eq("tenant_id", tenantId).eq("provider", provider).lt("last_synced_at", cutoff).is("missing_since", null).select("id"));

  // 曾經確認發布成功、這次平台卻沒有回傳結果的：維持上次的成功結果
  const unsure = snap.posts.filter((p) => p.targets.some((t) => t.result === "unknown" || t.result === "pending")).map((p) => p.externalId);
  const confirmed = new Map<string, { platform_post_id: string; platform_url: string }>();
  for (const part of chunks(unsure, 100)) {
    const rows = must(await admin.from("social_post_targets")
      .select("platform_post_id, platform_url, social_posts!inner(external_id, provider), social_accounts!inner(external_id)")
      .eq("tenant_id", tenantId).eq("result", "success").eq("social_posts.provider", provider).in("social_posts.external_id", part)) as unknown as
      { platform_post_id: string; platform_url: string; social_posts: { external_id: string }; social_accounts: { external_id: string } }[];
    for (const r of rows) confirmed.set(JSON.stringify([r.social_posts.external_id, r.social_accounts.external_id]), r);
  }
  if (confirmed.size) snap = { ...snap, posts: snap.posts.map((p) => {
    let kept = false;
    const targets = p.targets.map((t) => {
      const ok = t.result === "unknown" || t.result === "pending" ? confirmed.get(JSON.stringify([p.externalId, t.accountId])) : undefined;
      if (!ok) return t;
      kept = true;
      return { ...t, result: "success" as const, platformPostId: ok.platform_post_id, platformUrl: ok.platform_url, error: "" };
    });
    return kept ? { ...p, targets, status: summarize(targets) } : p;
  }) };

  const postIds = new Map<string, string>();
  for (const part of chunks(snap.posts)) {
    const rows = must(await admin.from("social_posts").upsert(part.map((p) => ({
      tenant_id: tenantId, provider, external_id: p.externalId, caption: p.caption, scheduled_at: p.scheduledAt, raw_status: p.rawStatus, status: p.status, last_synced_at: now, missing_since: null,
    })), { onConflict: "tenant_id,provider,external_id" }).select("id, external_id")) as { id: string; external_id: string }[];
    for (const r of rows) postIds.set(r.external_id, r.id);
  }
  must(await admin.from("social_posts").update({ missing_since: now }).eq("tenant_id", tenantId).eq("provider", provider).lt("last_synced_at", cutoff).is("missing_since", null).select("id"));

  const targets = snap.posts.flatMap((p) => p.targets.map((t) => ({
    tenant_id: tenantId, post_id: postIds.get(p.externalId)!, account_id: accIds.get(t.accountId)!, result: t.result,
    platform_post_id: t.platformPostId, platform_url: t.platformUrl, error: t.error, last_synced_at: now,
  }))).filter((t) => t.post_id && t.account_id);
  for (const part of chunks(targets)) must(await admin.from("social_post_targets").upsert(part, { onConflict: "post_id,account_id" }).select("id"));
}
