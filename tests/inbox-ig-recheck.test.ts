import { describe, expect, it } from "vitest";
import { readMeta, type MetaFetch } from "@/lib/inbox/meta";

const latestRun = "2026-12-17T10:36:00Z";
const previousDay = Date.parse(latestRun) - 24 * 60 * 60_000;
const since = { instagram: latestRun, facebook: latestRun };

function conversation(id: string, updated: string) {
  return {
    id, updated_time: updated, participants: { data: [{ id: "shop" }, { id: "customer-" + id }] },
    messages: { data: [{ id: "message-" + id, from: { id: "customer-" + id }, created_time: updated }] },
  };
}

const fetcher: MetaFetch = async (url) => {
  const { pathname, searchParams } = new URL(url);
  let body;
  if (pathname.endsWith("/me")) {
    body = { id: "page", instagram_business_account: { id: "shop" } };
  } else if (searchParams.has("folder") || searchParams.has("after")) {
    body = { data: [conversation("morning", "2026-12-17T01:15:00Z")] };
  } else {
    body = {
      data: [conversation("older", "2026-12-15T01:00:00Z"), conversation("afternoon", "2026-12-17T09:11:00Z")],
      paging: { cursors: { after: "second" }, next: "next" },
    };
  }
  return { ok: true, status: 200, json: async () => body };
};

describe("手動補抓 IG", () => {
  it("收件匣先取編號，只讀範圍內的新對話，驗明 IG 帳號再寫入", async () => {
    const when = "2026-12-17T09:11:00Z";
    const ids: string[] = [];
    const source: MetaFetch = async url => {
      const { pathname, searchParams } = new URL(url);
      const id = pathname.split("/").pop()!;
      let body: unknown;
      if (id === "me") {
        body = { id: "page", instagram_business_account: { id: "shop" } };
      } else if (id === "conversations") {
        const folder = searchParams.get("folder");
        if (folder === "inbox") {
          expect(searchParams.get("fields")).toBe("id,updated_time");
          expect(searchParams.get("limit")).toBe("5");
          body = { data: ["existing", "new", "another", "old"].map(id => ({ id, updated_time: id === "old" ? "2026-12-01T01:00:00Z" : when })) };
        } else body = { data: folder ? [] : [conversation("existing", when)] };
      } else {
        ids.push(id);
        const detail = conversation(id, when);
        if (id === "another") detail.participants.data[0].id = "different-shop";
        body = detail;
      }
      return { ok: true, status: 200, json: async () => body };
    };
    const result = await readMeta("test", { fetcher: source, since, platforms: ["instagram"], instagramRecheckFrom: previousDay });
    expect(ids).toEqual(["new", "another"]);
    expect(result.threads.map(t => t.conversationId)).toEqual(["existing", "new"]);
    expect(result.notes.join(" ")).toContain("無法確認所屬 IG 帳號 1 串");
  });

  it("其他資料夾可補回參與者不全的對話，來源統計依對話去重", async () => {
    const event = conversation("example", "2026-12-17T09:11:00Z");
    const incomplete = { ...event, participants: { data: [{ id: "shop" }] } };
    const source: MetaFetch = async url => {
      const { pathname, searchParams } = new URL(url);
      const folder = searchParams.get("folder");
      const body = pathname.endsWith("/me")
        ? { id: "page", instagram_business_account: { id: "shop", username: "example_shop" } }
        : { data: folder === "page_done" ? [event] : folder ? [] : [incomplete, { ...incomplete, id: "no-contact" }] };
      return { ok: true, status: 200, json: async () => body };
    };
    const result = await readMeta("test", { fetcher: source, since, platforms: ["instagram"], instagramRecheckFrom: previousDay });
    expect(result.threads.map(t => t.conversationId)).toEqual(["example"]);
    expect(result.notes.join(" ")).toContain("@example_shop");
    expect(result.notes.join(" ")).toContain("預設 2、other 0、inbox 0、page_done 1");
    expect(result.notes.join(" ")).toContain("範圍內共 2 串，缺少對方資料而略過 1 串");
    expect(result.notes.join(" ")).not.toContain("customer-example");
  });

  it("自動同步維持增量範圍，手動可以找到較早的來訊，資料夾重複只讀一次", async () => {
    const automatic = await readMeta("test", { fetcher, since });
    expect(automatic.threads).toHaveLength(0);
    const manual = await readMeta("test", { fetcher, since, instagramRecheckFrom: previousDay });
    expect(manual.threads.map(t => [t.platform, t.conversationId, t.messages[0].direction]))
      .toEqual([["instagram", "afternoon", "in"], ["instagram", "morning", "in"]]);
  });

  it.each([null, "2026-12-14T10:00:00Z"])("第一次同步或上次同步較早時，仍保留原本的讀取範圍 (%s)", async (instagram) => {
    const result = await readMeta("test", {
      fetcher, since: { instagram }, platforms: ["instagram"], instagramRecheckFrom: previousDay,
    });
    expect(result.threads.map(t => t.conversationId)).toEqual(["older", "afternoon", "morning"]);
  });
});
