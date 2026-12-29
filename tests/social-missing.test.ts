/**
 * 平台上找不到的貼文怎麼算篇數（業主 2026-12-30）：
 * 已發布後消失照算、排程消失列待核對、空清單／同步失敗保留上次數字、重新出現自動恢復。
 * 交付進度（資料庫）和案件提醒（畫面）每一步都要一樣。全部是假資料，不連真的平台。
 */
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { readBuffer, readPostForMe, type FetchLike } from "@/lib/social/providers";
import { syncProvider } from "@/lib/social/sync";
import { loadCaseSocial } from "@/lib/social/case-posts";
import { caseAlert, postState } from "@/lib/social/alerts";

type P = { id: string; status: string; scheduled_at: string; social_accounts: string[] };
type Remote = { posts: P[]; results: { id: string; post_id: string; social_account_id: string; success: boolean }[]; total?: number; fail?: number; noData?: boolean };
let remote: Remote;
const methods = new Set<string>();
const api: FetchLike = async (url, init) => {
  methods.add(init?.method ?? "GET");
  const u = new URL(url);
  const off = Number(u.searchParams.get("offset") ?? 0);
  const reply = (body: unknown, status = 200) => ({ ok: status === 200, status, json: async () => body, text: async () => "" });
  const page = (rows: unknown[], total = rows.length) => reply({ data: rows.slice(off, off + 100), meta: { total } });
  if (u.pathname.endsWith("/social-accounts")) return page([{ id: "ig", platform: "instagram", username: "ig", status: "connected" }, { id: "fb", platform: "facebook", username: "fb", status: "connected" }]);
  if (u.pathname.endsWith("/social-posts")) return remote.fail ? reply({}, remote.fail) : remote.noData ? reply({ message: "ok" }) : page(remote.posts, remote.total);
  return page(remote.results);
};
const DONE: P = { id: "done", status: "processed", scheduled_at: "2026-12-10T03:00:00Z", social_accounts: ["ig", "fb"] };
const NEXT: P = { id: "next", status: "scheduled", scheduled_at: "2027-02-08T03:00:00Z", social_accounts: ["ig", "fb"] };
const OK = [{ id: "r1", post_id: "done", social_account_id: "ig", success: true }, { id: "r2", post_id: "done", social_account_id: "fb", success: true }];
const normal = (): Remote => ({ posts: [DONE, NEXT], results: OK });

let owner: SupabaseClient, t: string, order: string, user: string;
const sync = () => syncProvider(admin, t, "postforme", "manual", api, "k");
/** [交付已排, 交付完成, 畫面已排, 畫面已發布, 還差, 待核對] */
async function numbers() {
  const { data: d } = await admin.from("order_deliverables").select("scheduled_qty, done_qty").eq("order_id", order).single();
  const a = (await loadCaseSocial(owner, t, [{ id: order, service_end_on: "2027-03-09", due_on: null, deliverables: [{ label: "圖文", target_qty: 2 }] }])).get(order)!.alert;
  return [d!.scheduled_qty, d!.done_qty, a.planned, a.published, a.shortfall, a.missing];
}

beforeAll(async () => {
  const o = await makeUser("miss-owner");
  user = o.id;
  t = (await admin.from("tenants").insert({ name: "miss", slug: uniq("miss"), industry_key: "marketing_social" }).select("id").single()).data!.id;
  await admin.from("tenant_entitlements").insert(["crm", "order", "social"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) })));
  await admin.from("memberships").insert({ tenant_id: t, user_id: o.id, role_id: await roleId("owner") });
  owner = await signIn(o, false);
  const c = (await admin.from("customers").insert({ tenant_id: t, name: "玩具店" }).select("id").single()).data!.id;
  order = (await admin.from("orders").insert({ tenant_id: t, customer_id: c, title: "方案三", signed_on: "2026-11-14", work_days: 25, day_mode: "calendar", service_months: 3 }).select("id").single()).data!.id;
  await admin.from("order_deliverables").insert({ tenant_id: t, order_id: order, label: "圖文", target_qty: 2 });
  await admin.from("social_provider_settings").insert({ tenant_id: t, provider: "postforme", sync_enabled: true, updated_by: o.id });
  remote = normal();
  await sync();
  await admin.from("social_accounts").update({ order_id: order }).eq("tenant_id", t);
});

describe("平台上找不到的貼文", () => {
  beforeEach(async () => {
    remote = normal();
    expect((await sync()).ok).toBe(true);
    expect(await numbers()).toEqual([2, 1, 2, 1, 0, 0]);
  });

  it("排程那篇消失 → 待核對、不算已排、還差 1 篇；重新出現 → 自動恢復，不重複計數", async () => {
    remote.posts = [DONE];
    expect((await sync()).ok).toBe(true);
    expect(await numbers()).toEqual([1, 1, 1, 1, 1, 1]);
    remote = normal();
    await sync(); await sync();
    expect(await numbers()).toEqual([2, 1, 2, 1, 0, 0]);
    expect((await admin.from("social_posts").select("id", { count: "exact", head: true }).eq("tenant_id", t)).count).toBe(2);
  });

  it("已發布那篇消失（客人刪文）→ 照算已發布與已完成；重新出現也不會變兩篇", async () => {
    remote.posts = [NEXT]; remote.results = [];
    expect((await sync()).ok).toBe(true);
    expect(await numbers()).toEqual([2, 1, 2, 1, 0, 0]);
    remote = normal();
    await sync();
    expect(await numbers()).toEqual([2, 1, 2, 1, 0, 0]);
  });

  it("已發布那篇還在，但平台查不到結果 → 維持成功；平台明確說失敗才會改", async () => {
    remote.results = [];
    expect((await sync()).ok).toBe(true);
    expect(await numbers()).toEqual([2, 1, 2, 1, 0, 0]);
    expect((await admin.from("social_posts").select("status").eq("tenant_id", t).eq("external_id", "done").single()).data!.status).toBe("published");
    remote.results = OK.map((r) => ({ ...r, success: false }));
    await sync();
    expect(await numbers()).toEqual([1, 0, 1, 0, 1, 0]);
  });

  it.each([
    ["空清單", { posts: [], results: [] }, "空的貼文清單"],
    ["平台錯誤 500", { ...normal(), fail: 500 }, "500"],
    ["清單沒讀完", { posts: [DONE], results: OK, total: 2 }, "沒有讀完"],
    ["回傳內容沒有清單", { ...normal(), noData: true }, "不完整"],
  ])("%s → 這次同步記為失敗並說明，數字維持上次", async (_name, bad, message) => {
    remote = bad as Remote;
    const r = await sync();
    expect(r.ok).toBe(false);
    expect(r.error).toContain(message);
    expect(await numbers()).toEqual([2, 1, 2, 1, 0, 0]);
    expect((await admin.from("social_posts").select("id").eq("tenant_id", t).not("missing_since", "is", null)).data).toEqual([]);
  });

  it("用其他方式交付的圖文，兩邊一樣加進去", async () => {
    const { data } = await owner.from("delivery_items").insert({ tenant_id: t, order_id: order, kind: "post", title: "用 LINE 傳的圖文", delivered_on: "2026-12-05", how: "other", created_by: user }).select("id").single();
    expect(await numbers()).toEqual([3, 2, 3, 2, 0, 0]);
    await owner.from("delivery_items").delete().eq("id", data!.id);
  });

  it("全程只查詢，不會建立、補發或刪除貼文", () => expect([...methods]).toEqual(["GET"]));
});

describe("算法細節", () => {
  const p = (status: string, results: string[], missing = false) => ({ id: "x", scheduled_at: "2027-01-01T03:00:00Z", status, missing_since: missing ? "2027-01-02T00:00:00Z" : null, targets: results.map((result) => ({ result })) });
  it("整篇部分失敗，但這個案件的帳號成功 → 算已發布、不報失敗；反過來 → 不算、報失敗", () => {
    const c = { id: "c", service_end_on: null, due_on: null, target: 1 };
    expect(caseAlert(c, [p("partial", ["success"])])).toMatchObject({ planned: 1, published: 1, failed: 0, shortfall: 0 });
    expect(caseAlert(c, [p("partial", ["failed"])])).toMatchObject({ planned: 0, published: 0, failed: 1, shortfall: 1 });
  });
  it("草稿、失敗的消失不算待核對", () => {
    expect([postState(p("draft", ["pending"], true)), postState(p("failed", ["failed"], true)), postState(p("unknown", ["unknown"], true))]).toEqual([null, null, "missing"]);
  });
});

describe("清單沒讀完整就停下來", () => {
  it("Post for Me 超過一頁、後面突然變空", async () => {
    remote = { posts: Array.from({ length: 100 }, (_, i) => ({ ...NEXT, id: `n${i}` })), results: [], total: 150 };
    await expect(readPostForMe("k", api)).rejects.toThrow("沒有讀完");
  });
  it("Buffer 說還有下一頁卻沒給位置", async () => {
    const buffer: FetchLike = async (_u, init) => {
      const q = init?.body ?? "";
      const data = q.includes("organizations") ? { account: { organizations: [{ id: "o" }] } } : q.includes("channels") ? { channels: [] } : { posts: { edges: [], pageInfo: { hasNextPage: true } } };
      return { ok: true, status: 200, json: async () => ({ data }), text: async () => "" };
    };
    await expect(readBuffer("k", buffer)).rejects.toThrow("沒有讀完");
  });
});
