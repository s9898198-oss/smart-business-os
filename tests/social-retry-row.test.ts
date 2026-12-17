import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { PostRow } from "@/app/app/[slug]/social/post-row";

vi.mock("@/app/app/[slug]/social/retry-action", () => ({ retryPost: vi.fn() }));
vi.mock("@/components/ui/action-form", () => ({ ActionForm: ({ submit }: { submit: string }) => createElement("button", {}, submit) }));

const post = { id: "post", provider: "postforme", caption: "車況先確認，再談買不買", scheduled_at: null, status: "partial", missing_since: null };
const failed = { account_id: "ig", result: "failed", error: "發布失敗", platform_url: "" };
const names = new Map([["ig", "IG 測試"], ["fb", "FB 測試"]]);

it("失敗旁只出現該帳號的重新發布按鈕", () => {
  const html = renderToStaticMarkup(createElement(PostRow, { p: post, targets: [failed, { ...failed, account_id: "fb", result: "success" }], accName: names, retrySlug: "test" }));
  expect(html).toContain("重新發布 · IG 測試");
  expect(html).not.toContain("重新發布 · FB 測試");
});
it("唯讀帳號與其他發布來源沒有重發按鈕", () => {
  for (const [provider, retrySlug] of [["buffer", "test"], ["postforme", undefined]]) {
    const html = renderToStaticMarkup(createElement(PostRow, { p: { ...post, provider: provider! }, targets: [failed], accName: names, retrySlug }));
    expect(html).not.toContain("重新發布");
  }
});
it("剛受理的重發顯示處理中，保留原始紀錄", () => {
  const t = { ...failed, last_synced_at: "2026-12-14T04:38:00Z", social_post_retries: [{ id: "one", created_at: "2026-12-17T08:00:00Z" }] };
  const html = renderToStaticMarkup(createElement(PostRow, { p: post, targets: [t], accName: names, retrySlug: "test" }));
  expect(html).toContain("重發處理中");
  expect(html).not.toContain("重新發布");
});
