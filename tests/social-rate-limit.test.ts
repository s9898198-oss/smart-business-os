/**
 * Post for Me 每分鐘 40 次的限制（2026-12-26 起整批同步失敗，已發布的貼文一直停在「已排程」）。
 * 用會真的計次的假平台重現；不連網路、不需要資料庫。
 */
import { describe, expect, it } from "vitest";
import { readPostForMe, type FetchLike } from "@/lib/social/providers";

function platform(processed: number, scheduled: number, opts: { perMinute?: number; resultsPerPost?: number; missing?: string } = {}) {
  const { perMinute = 40, resultsPerPost = 1, missing } = opts;
  let clock = 0;
  const hits: number[] = [];
  const urls: string[] = [];
  const waits: number[] = [];
  const accounts = Array.from({ length: resultsPerPost }, (_, i) => ({ id: `acc${i}`, platform: "instagram", username: `a${i}`, status: "connected" }));
  const posts = Array.from({ length: processed + scheduled }, (_, i) => ({ id: `p${i}`, caption: `第 ${i} 篇`, status: i < processed ? "processed" : "scheduled", scheduled_at: "2026-12-26T04:38:00Z", social_accounts: accounts.map((a) => ({ id: a.id })) }));
  const fetcher: FetchLike = async (url, init) => {
    expect(init?.method).toBe("GET");
    const u = new URL(url);
    urls.push(u.pathname + u.search);
    const reply = (status: number, body: unknown, retry?: string) => ({ ok: status === 200, status, headers: { get: (n: string) => (n.toLowerCase() === "retry-after" ? retry ?? null : null) }, json: async () => body, text: async () => "" });
    const recent = hits.filter((t) => t > clock - 60_000);
    if (recent.length >= perMinute) return reply(429, {}, String(Math.ceil((recent[0] + 60_000 - clock) / 1000)));
    hits.push(clock);
    const offset = Number(u.searchParams.get("offset")), limit = Number(u.searchParams.get("limit"));
    if (u.pathname.endsWith("/social-accounts")) return reply(200, { data: accounts.slice(offset, offset + limit), meta: { total: accounts.length } });
    if (u.pathname.endsWith("/social-posts")) return reply(200, { data: posts.slice(offset, offset + limit), meta: { total: posts.length } });
    // 平台規則：結果清單只含 processed，offset／limit／total 都是算貼文
    const only = u.searchParams.get("post_id");
    const done = posts.filter((p) => p.status === "processed" && (!only || p.id === only));
    const rows = done.slice(offset, offset + limit).filter((p) => p.id !== missing).flatMap((p) => accounts.map((a) => ({ id: `${p.id}-${a.id}`, post_id: p.id, social_account_id: a.id, success: true, error: null, platform_data: { id: "x", url: `https://example.com/${p.id}/${a.id}` } })));
    return reply(200, { data: rows, meta: { total: done.length } });
  };
  return { fetcher, urls, waits, sleep: async (ms: number) => { waits.push(ms); clock += ms; } };
}

describe("Post for Me 請求次數限制", () => {
  it.each([[37, 114], [38, 113], [45, 106], [150, 0]])("已發布 %i 篇、排程 %i 篇：不會撞到每分鐘 40 次", async (done, waiting) => {
    const api = platform(done, waiting);
    const snap = await readPostForMe("k", api.fetcher, api.sleep);
    expect(snap.posts.filter((p) => p.status === "published")).toHaveLength(done);
    expect(snap.posts.filter((p) => p.status === "scheduled")).toHaveLength(waiting);
    expect(api.urls.length).toBeLessThanOrEqual(5);
    expect(api.waits).toEqual([]);
  });

  it("一篇投 3 個帳號、超過一頁：翻頁算貼文不算結果，每篇的 3 個結果都對得上", async () => {
    const api = platform(150, 0, { resultsPerPost: 3 });
    const snap = await readPostForMe("k", api.fetcher, api.sleep);
    expect(snap.posts.every((p) => p.status === "published" && p.targets.length === 3 && p.targets.every((t) => t.platformUrl.includes(`/${p.externalId}/`)))).toBe(true);
  });

  it("處理完畢但清單沒有結果：標成待核對，不當成已發布", async () => {
    const api = platform(5, 0, { missing: "p2" });
    const snap = await readPostForMe("k", api.fetcher, api.sleep);
    expect(snap.posts.find((p) => p.externalId === "p2")!.status).toBe("unknown");
    expect(snap.posts.filter((p) => p.status === "published")).toHaveLength(4);
  });

  it("真的遇到 429：照平台說的秒數等完再繼續，不會整批作廢", async () => {
    const api = platform(5, 5, { perMinute: 2 });
    const snap = await readPostForMe("k", api.fetcher, api.sleep);
    expect(snap.posts).toHaveLength(10);
    expect(api.waits).toEqual([60_000]);
  });

  it("一直 429 或要等太久：停止並說明，不會無限重試", async () => {
    let n = 0;
    const always = (retry: string): FetchLike => async () => { n++; return { ok: false, status: 429, headers: { get: () => retry }, json: async () => ({}), text: async () => "" }; };
    await expect(readPostForMe("k", always("1"), async () => {})).rejects.toThrow("429");
    expect(n).toBe(3);
    n = 0;
    await expect(readPostForMe("k", always("3600"), async () => {})).rejects.toThrow("429");
    expect(n).toBe(1);
  });
});
