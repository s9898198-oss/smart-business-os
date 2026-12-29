/**
 * Post for Me、Buffer 的讀取介面（只讀）。
 *
 * 這個檔案只有「查詢」：Post for Me 只用 GET；Buffer 的 GraphQL 只送 query（不送 mutation）。
 * 建立、修改、刪除、重排貼文的函式刻意不寫，避免和均祐企業同時對外發文。
 * 寫法參考均祐企業的社群圖文工作室（server.py）實際在用的呼叫方式。
 */

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; headers?: { get(name: string): string | null }; json(): Promise<unknown>; text(): Promise<string> }>;

export type RemoteAccount = { externalId: string; platform: string; username: string; status: string; clientRef: string };
export type RemoteTarget = { accountId: string; result: "pending" | "success" | "failed" | "unknown"; platformPostId: string; platformUrl: string; error: string };
export type RemotePost = {
  externalId: string; clientRef?: string; caption: string; scheduledAt: string | null; rawStatus: string;
  status: "draft" | "scheduled" | "processing" | "published" | "partial" | "failed" | "unknown";
  targets: RemoteTarget[];
};
export type RemoteSnapshot = { accounts: RemoteAccount[]; posts: RemotePost[] };

export class ProviderError extends Error {}

const str = (v: unknown, max = 4000) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v)).slice(0, max);

// ---------------------------------------------------------------------
// Post for Me
// ---------------------------------------------------------------------
const PFM = "https://api.postforme.dev/v1";

// 官方限制：每秒 5 次、每分鐘 40 次。超過會回 429，並用 Retry-After 告訴我們要等幾秒。
const PFM_RETRIES = 2;
const PFM_MAX_WAIT = 60;
export type Sleep = (ms: number) => Promise<void>;
const realSleep: Sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Retry-After 可能是秒數或日期；沒有或看不懂就等滿一分鐘（每分鐘額度一定重新計算） */
function retryAfterSeconds(value: string | null | undefined): number {
  const v = (value ?? "").trim();
  if (/^\d+(\.\d+)?$/.test(v)) return Math.max(1, Math.ceil(Number(v)));
  const at = v ? Date.parse(v) : NaN;
  return Number.isNaN(at) ? PFM_MAX_WAIT : Math.max(1, Math.ceil((at - Date.now()) / 1000));
}

async function pfmGet(fetcher: FetchLike, key: string, path: string, sleep: Sleep): Promise<Record<string, unknown>> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetcher(PFM + path, { method: "GET", headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
    if (res.status === 401 || res.status === 403) throw new ProviderError(`Post for Me 拒絕金鑰（${res.status}），請確認伺服器設定的 POSTFORME_API_KEY`);
    if (res.status === 429) {
      const wait = retryAfterSeconds(res.headers?.get("retry-after"));
      if (attempt >= PFM_RETRIES || wait > PFM_MAX_WAIT) throw new ProviderError("Post for Me 查詢太頻繁，暫時被限制（429），稍後會自動再試");
      await sleep(wait * 1000);
      continue;
    }
    if (!res.ok) throw new ProviderError(`Post for Me 回應錯誤 ${res.status}`);
    const body = await res.json();
    return (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
  }
}

async function pfmList(fetcher: FetchLike, key: string, path: string, sleep: Sleep, max = 20000): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let offset = 0;
  for (;;) {
    const page = await pfmGet(fetcher, key, `${path}?limit=100&offset=${offset}`, sleep);
    // 沒讀完整就停下來：少掉的貼文不能當成「平台上找不到」
    if (!Array.isArray(page.data)) throw new ProviderError("Post for Me 回傳的清單不完整，先保留上次的資料");
    const rows = page.data as Record<string, unknown>[];
    out.push(...rows);
    offset += rows.length;
    const meta = (page.meta as { total?: number } | undefined)?.total;
    const total = Number(meta ?? NaN);
    if (Number.isNaN(total) ? rows.length < 100 : offset >= total) break;
    if (!rows.length || offset >= max) throw new ProviderError(`Post for Me 的清單沒有讀完（${offset}／${Number.isNaN(total) ? "?" : total}），先保留上次的資料`);
  }
  return out;
}

/**
 * 一次讀回所有逐帳號結果，依貼文編號分組。
 * 以前每篇已發布的貼文各查一次，累積到 38 篇就超過每分鐘 40 次的限制，整批同步失敗（2026-12-26）。
 * 這個清單的 offset／limit／total 算的是「貼文」不是結果筆數，所以固定每頁前進 100。
 */
async function pfmResults(fetcher: FetchLike, key: string, processed: number, sleep: Sleep): Promise<Map<string, Record<string, unknown>[]>> {
  const byPost = new Map<string, Record<string, unknown>[]>();
  const seen = new Set<string>();
  let total = processed;
  for (let offset = 0; offset < total && offset < 20000; offset += 100) {
    const page = await pfmGet(fetcher, key, `/social-post-results?limit=100&offset=${offset}`, sleep);
    for (const r of Array.isArray(page.data) ? (page.data as Record<string, unknown>[]) : []) {
      const post = str(r.post_id, 200);
      const id = str(r.id, 200);
      if (!post || (id && seen.has(id))) continue;   // 翻頁時剛好有新結果，同一筆可能出現兩次
      if (id) seen.add(id);
      byPost.set(post, [...(byPost.get(post) ?? []), r]);
    }
    total = Math.max(total, Number((page.meta as { total?: number } | undefined)?.total ?? 0));
  }
  return byPost;
}

/** 讀回所有帳號、貼文；已處理完畢（processed）的貼文再對上逐帳號結果。 */
export async function readPostForMe(key: string, fetcher: FetchLike = fetch as unknown as FetchLike, sleep: Sleep = realSleep): Promise<RemoteSnapshot> {
  const accounts = [...new Map((await pfmList(fetcher, key, "/social-accounts", sleep)).map((a) => [str(a.id, 200), a])).values()].map((a) => ({
    externalId: str(a.id, 200), platform: str(a.platform, 40), username: str(a.username, 200), status: str(a.status, 40), clientRef: str(a.external_id, 200),
  })).filter((a) => a.externalId);

  const posts: RemotePost[] = [];
  const seen = new Set<string>();
  // 先讀貼文、再讀結果：貼文顯示處理完畢時，結果一定已經在清單裡
  const remotePosts = await pfmList(fetcher, key, "/social-posts", sleep);
  const processed = new Set(remotePosts.filter((p) => p.status === "processed").map((p) => str(p.id, 200))).size;
  const resultsByPost = processed ? await pfmResults(fetcher, key, processed, sleep) : new Map<string, Record<string, unknown>[]>();
  for (const p of remotePosts) {
    const externalId = str(p.id, 200);
    if (!externalId || seen.has(externalId)) continue;   // 翻頁時資料剛好變動，同一篇可能出現兩次
    seen.add(externalId);
    const raw = str(p.status, 40);
    const accs = Array.isArray(p.social_accounts) ? (p.social_accounts as unknown[]) : [];
    const accountIds = [...new Set(accs.map((x) => str(x && typeof x === "object" ? (x as { id?: unknown }).id : x, 200)).filter(Boolean))];
    let targets: RemoteTarget[] = accountIds.map((id) => ({ accountId: id, result: "pending" as const, platformPostId: "", platformUrl: "", error: "" }));
    let status: RemotePost["status"] = raw === "draft" ? "draft" : raw === "scheduled" ? "scheduled" : raw === "processing" ? "processing" : raw === "processed" ? "unknown" : "unknown";
    if (raw === "processed") {
      // processed 只代表處理完畢，成功或失敗要看每個帳號的結果
      const results = resultsByPost.get(externalId) ?? [];
      const byAcc = new Map<string, RemoteTarget>();
      for (const r of results) {
        const acc = str(r.social_account_id, 200);
        if (!acc) continue;
        const pd = (r.platform_data ?? {}) as { id?: unknown; url?: unknown };
        const err = r.error === null || r.error === undefined ? "" : typeof r.error === "string" ? r.error : JSON.stringify(r.error);
        byAcc.set(acc, { accountId: acc, result: r.success === true ? "success" : r.success === false ? "failed" : "unknown", platformPostId: str(pd.id, 200), platformUrl: str(pd.url, 1000), error: err.slice(0, 1000) });
      }
      targets = [...new Set([...accountIds, ...byAcc.keys()])].map((id) => byAcc.get(id) ?? { accountId: id, result: "unknown", platformPostId: "", platformUrl: "", error: "平台沒有回傳這個帳號的結果，待核對" });
      status = summarize(targets);
    }
    posts.push({ externalId, clientRef: str(p.external_id, 200), caption: str(p.caption, 4000), scheduledAt: str(p.scheduled_at, 40) || null, rawStatus: raw, status, targets });
  }
  return { accounts, posts };
}

/** 逐帳號結果 → 整篇狀態：全成功＝已發布、全失敗＝失敗、混合＝部分失敗、沒有結果＝待核對 */
export function summarize(targets: RemoteTarget[]): RemotePost["status"] {
  if (!targets.length || targets.some((t) => t.result === "unknown" || t.result === "pending")) return targets.some((t) => t.result === "failed") ? "partial" : "unknown";
  const ok = targets.filter((t) => t.result === "success").length;
  if (ok === targets.length) return "published";
  if (ok === 0) return "failed";
  return "partial";
}

// ---------------------------------------------------------------------
// Buffer（GraphQL，只送 query）
// ---------------------------------------------------------------------
async function bufferQuery(fetcher: FetchLike, key: string, query: string): Promise<Record<string, unknown>> {
  if (!/^\s*query\b/.test(query)) throw new ProviderError("只允許查詢");
  const res = await fetcher("https://api.buffer.com", { method: "POST", headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" }, body: JSON.stringify({ query }) });
  if (res.status === 401 || res.status === 403) throw new ProviderError(`Buffer 拒絕金鑰（${res.status}），請確認伺服器設定的 BUFFER_API_KEY 有 account:read 權限`);
  if (res.status === 429) throw new ProviderError("Buffer 的 API 額度用完了（429）。可以先在這頁暫停 Buffer 同步，資料會保留");
  if (!res.ok) throw new ProviderError(`Buffer 回應錯誤 ${res.status}`);
  const body = (await res.json()) as { data?: Record<string, unknown>; errors?: { message?: string }[] };
  if (body.errors?.length || !body.data) throw new ProviderError(`Buffer 未完成查詢：${(body.errors ?? []).map((e) => e.message).join("；").slice(0, 300)}`);
  return body.data;
}

const BUFFER_STATUS: Record<string, RemotePost["status"]> = { sent: "published", error: "failed", draft: "draft", needs_approval: "scheduled", scheduled: "scheduled", sending: "processing" };

export async function readBuffer(key: string, fetcher: FetchLike = fetch as unknown as FetchLike): Promise<RemoteSnapshot> {
  const acct = await bufferQuery(fetcher, key, "query { account { organizations { id name } } }");
  const orgs = (((acct.account ?? {}) as { organizations?: { id: string }[] }).organizations ?? []);
  const accounts: RemoteAccount[] = [];
  const posts: RemotePost[] = [];
  for (const org of orgs) {
    const ch = await bufferQuery(fetcher, key, `query { channels(input: { organizationId: ${JSON.stringify(org.id)} }) { id name service } }`);
    for (const c of (ch.channels ?? []) as { id: string; name?: string; service?: string }[]) {
      accounts.push({ externalId: str(c.id, 200), platform: str(c.service, 40), username: str(c.name, 200), status: "connected", clientRef: "" });
    }
    let cursor: string | null = null;
    for (let i = 0; i < 100; i++) {
      const after: string = cursor ? `, after: ${JSON.stringify(cursor)}` : "";
      const page = (await bufferQuery(fetcher, key, `query { posts(first: 100, input: { organizationId: ${JSON.stringify(org.id)} }${after}) { edges { node { id text dueAt channelId status } } pageInfo { hasNextPage endCursor } } }`)).posts as
        undefined | { edges?: { node?: { id?: string; text?: string; dueAt?: string; channelId?: string; status?: string } }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string } };
      // 沒讀完整就停下來：少掉的貼文不能當成「平台上找不到」
      if (!Array.isArray(page?.edges)) throw new ProviderError("Buffer 回傳的貼文清單不完整，先保留上次的資料");
      for (const e of page.edges) {
        const n = e.node ?? {};
        if (!n.id || posts.some((x) => x.externalId === n.id)) continue;
        const raw = str(n.status, 40).toLowerCase();
        const status = BUFFER_STATUS[raw] ?? "unknown";
        posts.push({
          externalId: str(n.id, 200), caption: str(n.text, 4000), scheduledAt: str(n.dueAt, 40) || null, rawStatus: raw, status,
          targets: n.channelId ? [{ accountId: str(n.channelId, 200), result: status === "published" ? "success" : status === "failed" ? "failed" : "pending", platformPostId: "", platformUrl: "", error: status === "failed" ? "Buffer 回報 error（通常是頻道授權失效）" : "" }] : [],
        });
      }
      if (!page.pageInfo?.hasNextPage) break;
      cursor = page.pageInfo.endCursor ?? null;
      if (!cursor || i === 99) throw new ProviderError("Buffer 的貼文清單沒有讀完，先保留上次的資料");
    }
  }
  return { accounts, posts };
}
