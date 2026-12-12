/**
 * 社群排程（只讀）：Post for Me／Buffer 讀回 → 存進 BOS → 綁案件 → 提醒。
 * 不連真的平台：用假的回應模擬（含一篇投兩個帳號、一個成功一個失敗）。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { readBuffer, readPostForMe, summarize, type FetchLike } from "@/lib/social/providers";
import { saveSnapshot } from "@/lib/social/store";
import { caseAlert, postTarget } from "@/lib/social/alerts";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, orderA: string, orderB: string;

const calls: { url: string; method: string; body?: string }[] = [];
function fakeFetch(routes: Record<string, unknown>): FetchLike {
  return async (url, init) => {
    calls.push({ url, method: init?.method ?? "GET", body: init?.body });
    const key = Object.keys(routes).find((k) => url.includes(k) || (init?.body ?? "").includes(k));
    if (!key) return { ok: false, status: 404, json: async () => ({}), text: async () => "" };
    return { ok: true, status: 200, json: async () => routes[key], text: async () => JSON.stringify(routes[key]) };
  };
}

const pfmRoutes = (extraPosts: unknown[] = []) => ({
  "/social-accounts": { data: [{ id: "spc_toy", platform: "instagram", username: "bugu_planet", status: "connected", external_id: "" }, { id: "spc_car", platform: "instagram", username: "b263097", status: "connected" }], meta: { total: 2 } },
  "/social-post-results?post_id=sp_done": { data: [
    { social_account_id: "spc_toy", success: true, error: null, platform_data: { id: "ig_1", url: "https://instagram.com/p/1" } },
    { social_account_id: "spc_car", success: false, error: { message: "token expired" }, platform_data: {} },
  ], meta: { total: 2 } },
  "/social-posts": { data: [
    { id: "sp_done", caption: "第一篇", status: "processed", scheduled_at: "2026-12-10T11:10:00Z", social_accounts: [{ id: "spc_toy" }, { id: "spc_car" }] },
    { id: "sp_next", caption: "第二篇", status: "scheduled", scheduled_at: "2027-02-08T11:10:00Z", social_accounts: [{ id: "spc_toy" }] },
    { id: "sp_late", caption: "排太晚", status: "scheduled", scheduled_at: "2027-04-07T11:10:00Z", social_accounts: ["spc_toy"] },
    ...extraPosts,
  ], meta: { total: 3 + extraPosts.length } },
});

beforeAll(async () => {
  const [oA, sA, oB] = await Promise.all([makeUser("soc-owner-a"), makeUser("soc-staff-a"), makeUser("soc-owner-b")]);
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("soc-a"), mk("soc-b")]);
  await admin.from("tenant_entitlements").insert([tA, tB].flatMap((t) => ["crm", "order", "social"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([{ tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner }]);
  [ownerA, staffA, ownerB] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false)]);
  const cA = (await admin.from("customers").insert({ tenant_id: tA, name: "玩具店" }).select("id").single()).data!.id;
  orderA = (await admin.from("orders").insert({ tenant_id: tA, customer_id: cA, title: "方案三", signed_on: "2026-11-14", work_days: 25, day_mode: "calendar", service_months: 3 }).select("id").single()).data!.id;
  const cB = (await admin.from("customers").insert({ tenant_id: tB, name: "B 客人" }).select("id").single()).data!.id;
  orderB = (await admin.from("orders").insert({ tenant_id: tB, customer_id: cB, title: "B 案" }).select("id").single()).data!.id;
});

describe("讀取 Post for Me（只讀）", () => {
  it("一篇投兩個帳號：一個成功、一個失敗 → 整篇「部分失敗」，兩個帳號的結果都看得到", async () => {
    calls.length = 0;
    const snap = await readPostForMe("test-key", fakeFetch(pfmRoutes()));
    const done = snap.posts.find((p) => p.externalId === "sp_done")!;
    expect(done.status).toBe("partial");
    expect(done.targets).toEqual([
      { accountId: "spc_toy", result: "success", platformPostId: "ig_1", platformUrl: "https://instagram.com/p/1", error: "" },
      { accountId: "spc_car", result: "failed", platformPostId: "", platformUrl: "", error: '{"message":"token expired"}' },
    ]);
    expect(snap.posts.find((p) => p.externalId === "sp_next")!.status).toBe("scheduled");
  });
  it("只用 GET，不會建立、修改或刪除任何貼文", () => {
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every((c) => c.method === "GET" && !c.body)).toBe(true);
  });
  it("processed 但平台沒有回傳結果 → 待核對，不當成已發布", () => {
    expect(summarize([{ accountId: "x", result: "unknown", platformPostId: "", platformUrl: "", error: "" }])).toBe("unknown");
    expect(summarize([])).toBe("unknown");
    expect(summarize([{ accountId: "x", result: "success", platformPostId: "", platformUrl: "", error: "" }])).toBe("published");
  });
});

describe("讀取 Buffer（只送查詢）", () => {
  it("頻道、貼文、狀態對應；只送 query，不送 mutation", async () => {
    calls.length = 0;
    const snap = await readBuffer("test-key", fakeFetch({
      "organizations": { data: { account: { organizations: [{ id: "org1", name: "均祐" }] } } },
      "channels(": { data: { channels: [{ id: "ch_fb", name: "均祐企業", service: "facebook" }] } },
      "posts(": { data: { posts: { edges: [{ node: { id: "b1", text: "FB 貼文", dueAt: "2026-12-19T07:30:00Z", channelId: "ch_fb", status: "scheduled" } }, { node: { id: "b2", text: "壞掉", dueAt: "2026-12-01T07:30:00Z", channelId: "ch_fb", status: "error" } }], pageInfo: { hasNextPage: false } } } },
    }));
    expect(snap.accounts).toEqual([{ externalId: "ch_fb", platform: "facebook", username: "均祐企業", status: "connected", clientRef: "" }]);
    expect(snap.posts.map((p) => [p.externalId, p.status])).toEqual([["b1", "scheduled"], ["b2", "failed"]]);
    expect(calls.every((c) => JSON.parse(c.body!).query.trim().startsWith("query"))).toBe(true);
  });
});

describe("存進 BOS：重跑不重複、平台上消失的標記待查", () => {
  it("同一份資料同步兩次 → 帳號 2、貼文 3、投放結果 4，不會變多", async () => {
    const snap = await readPostForMe("k", fakeFetch(pfmRoutes()));
    await saveSnapshot(admin, tA, "postforme", snap, new Date().toISOString());
    await saveSnapshot(admin, tA, "postforme", snap, new Date().toISOString());
    const n = async (t: string) => (await admin.from(t).select("id", { count: "exact", head: true }).eq("tenant_id", tA)).count;
    expect([await n("social_accounts"), await n("social_posts"), await n("social_post_targets")]).toEqual([2, 3, 4]);
  });
  it("平台上找不到的貼文不刪除，標記 missing_since", async () => {
    const cutoff = new Date(Date.now() + 1000).toISOString();
    await new Promise((r) => setTimeout(r, 1100));
    const routes = pfmRoutes();
    const list = routes["/social-posts"] as { data: unknown[]; meta: { total: number } };
    list.data.pop(); list.meta.total = list.data.length;   // sp_late 不見了
    await saveSnapshot(admin, tA, "postforme", await readPostForMe("k", fakeFetch(routes)), cutoff);
    const { data } = await admin.from("social_posts").select("external_id, missing_since").eq("tenant_id", tA).eq("external_id", "sp_late").single();
    expect(data!.missing_since).not.toBeNull();
  });
});

describe("權限與跨商家隔離", () => {
  it("老闆看得到自己商家的排程；員工預設沒有社群權限看不到；B 老闆看不到 A 的帳號、貼文、結果、同步紀錄", async () => {
    expect(((await ownerA.from("social_posts").select("id")).data ?? []).length).toBe(3);
    expect(((await staffA.from("social_posts").select("id")).data ?? []).length).toBe(0);
    for (const t of ["social_accounts", "social_posts", "social_post_targets", "social_sync_runs"]) {
      expect(((await ownerB.from(t).select("tenant_id")).data ?? []).some((r) => r.tenant_id === tA)).toBe(false);
    }
    expect(((await anon().from("social_posts").select("id")).data ?? []).length).toBe(0);
  });
  it("登入者不能自己新增或改貼文（只有伺服器同步能寫）", async () => {
    const { error: e1 } = await ownerA.from("social_posts").insert({ tenant_id: tA, provider: "postforme", external_id: "fake", status: "scheduled" });
    expect(e1).not.toBeNull();
    const { data } = await ownerA.from("social_posts").update({ status: "published" }).eq("tenant_id", tA).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("A 可以把帳號綁到 A 的案件；綁到 B 的案件會被資料庫拒絕；B 改不到 A 的帳號", async () => {
    const { data: acc } = await admin.from("social_accounts").select("id").eq("tenant_id", tA).eq("external_id", "spc_toy").single();
    const ok = await ownerA.from("social_accounts").update({ order_id: orderA }).eq("id", acc!.id).select("order_id");
    expect(ok.data).toEqual([{ order_id: orderA }]);
    const bad = await ownerA.from("social_accounts").update({ order_id: orderB }).eq("id", acc!.id).select("order_id");
    expect(bad.error).not.toBeNull();
    const intr = await ownerB.from("social_accounts").update({ order_id: null }).eq("id", acc!.id).select("id");
    expect(intr.data ?? []).toEqual([]);
    const { error } = await ownerA.from("social_accounts").update({ username: "改名" }).eq("id", acc!.id);
    expect(error).not.toBeNull();
  });
});

describe("案件提醒", () => {
  it("玩具店：服務到 2027/03/09，一篇排到 4/7 → 1 篇超出；約定 30 篇只排了 2 篇 → 差 28；1 篇部分失敗", async () => {
    const { data: o } = await admin.from("orders").select("service_end_on, due_on").eq("id", orderA).single();
    expect(o!.service_end_on).toBe("2027-03-09");
    const posts = [
      { id: "1", scheduled_at: "2026-12-10T11:10:00Z", status: "partial" },
      { id: "2", scheduled_at: "2027-02-08T11:10:00Z", status: "scheduled" },
      { id: "2", scheduled_at: "2027-02-08T11:10:00Z", status: "scheduled" },   // 同一篇投兩個帳號只算一篇
      { id: "3", scheduled_at: "2027-04-07T11:10:00Z", status: "scheduled" },
      { id: "4", scheduled_at: "2027-01-01T11:10:00Z", status: "draft" },        // 草稿不算
    ];
    expect(caseAlert({ id: orderA, service_end_on: o!.service_end_on, due_on: o!.due_on, target: 30 }, posts))
      .toEqual({ beyond: 1, planned: 2, published: 0, failed: 1, shortfall: 28, lastAt: "2027-04-07" });
  });
  it("台灣時間跨日：3/9 晚上 11 點（UTC 15:00）算 3/9，不算超出", () => {
    expect(caseAlert({ id: "x", service_end_on: "2027-03-09", due_on: null, target: 1 }, [{ id: "a", scheduled_at: "2027-03-09T15:00:00Z", status: "scheduled" }]).beyond).toBe(0);
    expect(caseAlert({ id: "x", service_end_on: "2027-03-09", due_on: null, target: 1 }, [{ id: "a", scheduled_at: "2027-03-09T16:00:00Z", status: "scheduled" }]).beyond).toBe(1);
  });
  it("約定篇數取交付項目裡的圖文／貼文／影音", () => {
    expect(postTarget([{ label: "短影音", target_qty: 30 }, { label: "客製化圖文", target_qty: 30 }])).toBe(30);
    expect(postTarget([{ label: "剪輯", target_qty: 5 }])).toBe(5);
    expect(postTarget([])).toBeNull();
  });
});
