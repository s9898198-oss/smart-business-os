import { summarize, type FetchLike, type RemotePost, type RemoteTarget } from "./providers";

export const retryRef = (id: string) => `bos-retry-${id}`;
export type RetryAttempt = { id: string; created_at: string; original_external_id: string; account_external_id: string; remote_id: string | null };
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isAccount = (value: unknown, id: string) => value === id || (isObject(value) && value.id === id);
const api = "https://api.postforme.dev/v1";

async function get(key: string, path: string, fetcher: FetchLike) {
  const res = await fetcher(api + path, { method: "GET", headers: { Authorization: `Bearer ${key}` } });
  if (!res.ok) throw new Error("無法向 Post for Me 確認貼文，請稍後再試。");
  const data = await res.json();
  if (!isObject(data)) throw new Error("Post for Me 未回傳有效的貼文資料。");
  return data;
}

/** Check the actual provider result just before reserving an attempt. The client supplies no content or destination. */
export async function prepareRetry(key: string, original: string, account: string, platform: string, previous: RetryAttempt | null, fetcher: FetchLike = fetch) {
  let source = original;
  if (previous) {
    if (previous.remote_id) source = previous.remote_id;
    else {
      const ref = retryRef(previous.id);
      const found = await get(key, `/social-posts?external_id=${encodeURIComponent(ref)}&limit=2`, fetcher);
      const matches = Array.isArray(found.data) ? found.data.filter(p => isObject(p) && p.external_id === ref) : [];
      if (matches.length !== 1 || typeof matches[0].id !== "string") throw new Error("上一筆重發仍待平台確認，請先在 Post for Me 核對。");
      source = matches[0].id;
    }
  }
  const remote = await get(key, `/social-posts/${encodeURIComponent(source)}`, fetcher);
  if (remote.id !== source || remote.status !== "processed" || !Array.isArray(remote.social_accounts)
    || !remote.social_accounts.some(a => isAccount(a, account))
    || (previous && (remote.external_id !== retryRef(previous.id) || remote.social_accounts.length !== 1))) {
    throw new Error("這個帳號的發布結果尚未確認，請更新同步狀態。");
  }
  const results = await get(key, `/social-post-results?post_id=${encodeURIComponent(source)}&social_account_id=${encodeURIComponent(account)}&limit=100`, fetcher);
  const rows = results.data;
  if (!Array.isArray(rows) || !rows.length || !isObject(results.meta) || results.meta.total !== rows.length
    || !rows.every(r => isObject(r) && r.social_account_id === account && r.post_id === source && r.success === false
      && !(isObject(r.platform_data) && (r.platform_data.id || r.platform_data.url)))) {
    throw new Error("平台未確認此帳號發布失敗，請核對最新結果。");
  }
  if (typeof remote.caption !== "string" || !("media" in remote) || (remote.media != null && !Array.isArray(remote.media))
    || (remote.account_configurations != null && !Array.isArray(remote.account_configurations))
    || (remote.platform_configurations != null && !isObject(remote.platform_configurations))) {
    throw new Error("無法完整取得原貼文的內容與發布設定。");
  }
  const overrides = remote.account_configurations?.filter((c: unknown) => isObject(c) && c.social_account_id === account);
  const config = remote.platform_configurations?.[platform];
  const personal = overrides?.[0]?.configuration;
  const media = personal?.media ?? (isObject(config) ? config.media : null) ?? remote.media;
  if (platform === "instagram" && (!Array.isArray(media) || !media.length || media.some(m => !isObject(m) || !m.url))) {
    throw new Error("無法取得這篇 IG 貼文的原始素材，請到 Post for Me 確認。");
  }
  return { source, body: { social_accounts: [account], caption: remote.caption, media: remote.media,
    account_configurations: overrides ?? null, platform_configurations: config ? { [platform]: config } : null } };
}

export async function sendRetry(key: string, attempt: string, body: Awaited<ReturnType<typeof prepareRetry>>["body"], fetcher: FetchLike = fetch) {
  const res = await fetcher(api + "/social-posts", { method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ...body, external_id: retryRef(attempt) }) });
  if ([400, 401, 402, 403, 404, 422, 429].includes(res.status)) return { rejected: true as const, status: res.status };
  if (!res.ok) throw new Error("重發結果待確認");
  const data = await res.json();
  if (!isObject(data) || typeof data.id !== "string" || !data.id) throw new Error("重發結果待確認");
  return { rejected: false as const, id: data.id };
}

/** Keep the original schedule and delivery count. Only replace the result for the retried account. */
export function foldRetries(posts: RemotePost[], attempts: RetryAttempt[]): RemotePost[] {
  if (!attempts.length) return posts;
  const byRef = new Map(attempts.map(a => [retryRef(a.id), a]));
  const byId = new Map(attempts.filter(a => a.remote_id).map(a => [a.remote_id, a]));
  const copies = new Map<string, RemotePost[]>();
  const originals = posts.filter(post => {
    const attempt = byRef.get(post.clientRef ?? "") ?? byId.get(post.externalId);
    if (!attempt) return true;
    const group = copies.get(attempt.id) ?? [];
    group.push(post);
    copies.set(attempt.id, group);
    return false;
  });
  const latest = new Map<string, RetryAttempt>();
  for (const attempt of attempts) {
    const pair = JSON.stringify([attempt.original_external_id, attempt.account_external_id]);
    if (!latest.has(pair) || latest.get(pair)!.created_at < attempt.created_at) latest.set(pair, attempt);
  }
  return originals.map(post => {
    let retried = false;
    const targets = post.targets.map(t => {
      const attempt = latest.get(JSON.stringify([post.externalId, t.accountId]));
      if (!attempt || t.result === "success") return t;
      retried = true;
      const children = copies.get(attempt.id);
      const child = children?.length === 1 ? children[0] : undefined;
      if (child?.targets.length === 1 && child.targets[0].accountId === t.accountId) return child.targets[0];
      return { ...t, result: "unknown", error: "重發結果待確認", platformPostId: "", platformUrl: "" } satisfies RemoteTarget;
    });
    if (!retried) return post;
    const status = targets.some(t => t.result === "pending") && targets.every(t => ["pending", "success"].includes(t.result))
      ? "processing" : summarize(targets);
    return { ...post, status, targets };
  });
}
