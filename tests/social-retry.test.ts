import { describe, expect, it, vi } from "vitest";
import { foldRetries, prepareRetry, retryRef, sendRetry } from "@/lib/social/retry";
import type { FetchLike, RemotePost, RemoteTarget } from "@/lib/social/providers";

const attempt = { id: "a1", created_at: "2026-12-17T01:00:00Z", original_external_id: "original", account_external_id: "ig", remote_id: null };
const target = (id: string, result: RemoteTarget["result"]): RemoteTarget =>
  ({ accountId: id, result, error: "", platformPostId: "", platformUrl: "" });
const original: RemotePost = { externalId: "original", scheduledAt: "2026-12-14T04:38:00Z", caption: "貼文", rawStatus: "processed",
  status: "partial", targets: [target("fb", "success"), target("ig", "failed")] };
const child: RemotePost = { ...original, externalId: "child", clientRef: retryRef("a1"), targets: [target("ig", "success")] };
const raw = { id: "original", status: "processed", caption: "完整文案", social_accounts: [{ id: "fb" }, { id: "ig" }],
  media: [{ url: "https://example.org/test.mp4", thumbnail_timestamp_ms: 3000 }],
  platform_configurations: { instagram: { placement: "reels" }, facebook: { placement: "feed" } },
  account_configurations: [{ social_account_id: "ig", configuration: { caption: "IG 文案" } }, { social_account_id: "fb", configuration: {} }] };
const failure = { social_account_id: "ig", post_id: "original", success: false, platform_data: {} };
const response = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body, text: async () => "" });
function provider(results = [failure], post: unknown = raw): FetchLike {
  return async url => url.includes("/social-post-results?") ? response({ data: results, meta: { total: results.length } }) : response(post);
}

describe("社群貼文重發", () => {
  it("保留完整文案、原素材及目標帳號設定，僅送出這一個帳號", async () => {
    const prepared = await prepareRetry("key", "original", "ig", "instagram", null, provider());
    const send = vi.fn<FetchLike>().mockResolvedValue(response({ id: "child" }));
    expect(await sendRetry("key", "a1", prepared.body, send)).toEqual({ rejected: false, id: "child" });
    expect(send).toHaveBeenCalledTimes(1);
    expect(JSON.parse(send.mock.calls[0][1]!.body!)).toEqual({ caption: raw.caption, media: raw.media,
      social_accounts: ["ig"], account_configurations: [raw.account_configurations[0]], platform_configurations: { instagram: raw.platform_configurations.instagram },
      external_id: retryRef("a1") });
  });
  it.each([
    [failure, { ...failure, success: true }], [], [{ ...failure, social_account_id: "fb" }],
    [{ ...failure, platform_data: { id: "published" } }], [{ ...failure, post_id: "other" }],
  ].map(rows => ({ rows })))("擋下混合成功、待查或不相符的紀錄 %#", async ({ rows }) => {
    await expect(prepareRetry("key", "original", "ig", "instagram", null, provider(rows))).rejects.toThrow();
  });
  it("素材資料缺失時擋下送出", async () => {
    const { media: omitted, ...incomplete } = raw;
    expect(omitted).toHaveLength(1);
    await expect(prepareRetry("key", "original", "ig", "instagram", null, provider([failure], incomplete))).rejects.toThrow();
  });
  it("失聯後以同一追蹤碼找回已送出的重發，確認再次失敗才開放下一次重發", async () => {
    const copy = { ...raw, id: "child", external_id: retryRef("a1"), social_accounts: [{ id: "ig" }] };
    const fetcher: FetchLike = async url => url.includes("?external_id") ? response({ data: [copy] })
      : url.includes("social-post-results?") ? response({ data: [{ ...failure, post_id: "child" }], meta: { total: 1 } }) : response(copy);
    expect((await prepareRetry("key", "original", "ig", "instagram", attempt, fetcher)).source).toBe("child");
    await expect(prepareRetry("key", "original", "ig", "instagram", attempt, async () => response({ data: [] }))).rejects.toThrow();
  });
  it("平台拒絕與可能已收到的逾時分開處理", async () => {
    const { body } = await prepareRetry("key", "original", "ig", "instagram", null, provider());
    expect(await sendRetry("key", "a1", body, async () => response({}, 422))).toEqual({ rejected: true, status: 422 });
    await expect(sendRetry("key", "a1", body, async () => response({}, 504))).rejects.toThrow();
  });
  it("更新原來的失敗列，成功帳號、原排程及交付篇數都保留", () => {
    const folded = foldRetries([original, child], [attempt]);
    expect(folded).toEqual([{ ...original, status: "published", targets: [original.targets[0], child.targets[0]] }]);
  });
  it("最新重發處理中、查無對應結果、再次失敗時各自標示", () => {
    const newer = { ...attempt, id: "a2", created_at: "2026-12-17T02:00:00Z" };
    expect(foldRetries([original, child], [newer, attempt])[0].targets[1].result).toBe("unknown");
    for (const [result, status] of [["pending", "processing"], ["failed", "partial"]] as const) {
      const latest = { ...child, externalId: "second", clientRef: retryRef("a2"), targets: [target("ig", result)] };
      expect(foldRetries([original, child, latest], [newer, attempt])).toHaveLength(1);
      expect(foldRetries([original, child, latest], [newer, attempt])[0].status).toBe(status);
    }
  });
});
