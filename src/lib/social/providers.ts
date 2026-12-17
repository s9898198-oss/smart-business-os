/**
 * Post for Me、Buffer 的讀取介面（只讀）。
 *
 * 這個檔案只有「查詢」：Post for Me 只用 GET；Buffer 的 GraphQL 只送 query（不送 mutation）。
 * 建立、修改、刪除、重排貼文的函式刻意不寫，避免和均祐企業同時對外發文。
 * 寫法參考均祐企業的社群圖文工作室（server.py）實際在用的呼叫方式。
 */

export type FetchLike = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; text(): Promise<string> }>;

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

async function pfmGet(fetcher: FetchLike, key: string, path: string): Promise<Record<string, unknown>> {
  const res = await fetcher(PFM + path, { method: "GET", headers: { Authorization: `Bearer ${key}`, Accept: "application/json" } });
  if (res.status === 401 || res.status === 403) throw new ProviderError(`Post for Me 拒絕金鑰（${res.status}），請確認伺服器設定的 POSTFORME_API_KEY`);
  if (res.status === 429) throw new ProviderError("Post for Me 的 API 額度用完了（429），稍後會自動再試");
  if (!res.ok) throw new ProviderError(`Post for Me 回應錯誤 ${res.status}`);
  const body = await res.json();
  return (body && typeof body === "object" ? body : {}) as Record<string, unknown>;
}

async function pfmList(fetcher: FetchLike, key: string, path: string, max = 5000): Promise<Record<string, unknown>[]> {
  const out: Record<string, unknown>[] = [];
  let offset = 0;
  for (;;) {
    const sep = path.includes("?") ? "&" : "?";
    const page = await pfmGet(fetcher, key, `${path}${sep}limit=100&offset=${offset}`);
    const rows = Array.isArray(page.data) ? (page.data as Record<string, unknown>[]) : [];
    out.push(...rows);
    offset += rows.length;
    const total = Number((page.meta as { total?: number } | undefined)?.total ?? 0);
    if (!rows.length || offset >= total || offset >= max) break;
  }
  return out;
}

/** 讀回所有帳號、貼文；已處理完畢（processed）的貼文再補逐帳號結果。 */
export async function readPostForMe(key: string, fetcher: FetchLike = fetch as unknown as FetchLike): Promise<RemoteSnapshot> {
  const accounts = [...new Map((await pfmList(fetcher, key, "/social-accounts")).map((a) => [str(a.id, 200), a])).values()].map((a) => ({
    externalId: str(a.id, 200), platform: str(a.platform, 40), username: str(a.username, 200), status: str(a.status, 40), clientRef: str(a.external_id, 200),
  })).filter((a) => a.externalId);

  const posts: RemotePost[] = [];
  const seen = new Set<string>();
  for (const p of await pfmList(fetcher, key, "/social-posts")) {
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
      const results = await pfmList(fetcher, key, `/social-post-results?post_id=${encodeURIComponent(externalId)}`, 500);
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
        { edges?: { node?: { id?: string; text?: string; dueAt?: string; channelId?: string; status?: string } }[]; pageInfo?: { hasNextPage?: boolean; endCursor?: string } };
      for (const e of page.edges ?? []) {
        const n = e.node ?? {};
        if (!n.id || posts.some((x) => x.externalId === n.id)) continue;
        const raw = str(n.status, 40).toLowerCase();
        const status = BUFFER_STATUS[raw] ?? "unknown";
        posts.push({
          externalId: str(n.id, 200), caption: str(n.text, 4000), scheduledAt: str(n.dueAt, 40) || null, rawStatus: raw, status,
          targets: n.channelId ? [{ accountId: str(n.channelId, 200), result: status === "published" ? "success" : status === "failed" ? "failed" : "pending", platformPostId: "", platformUrl: "", error: status === "failed" ? "Buffer 回報 error（通常是頻道授權失效）" : "" }] : [],
        });
      }
      cursor = page.pageInfo?.endCursor ?? null;
      if (!page.pageInfo?.hasNextPage || !cursor) break;
    }
  }
  return { accounts, posts };
}
