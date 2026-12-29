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
import { enabledProviders, isStale, syncEnabled } from "@/lib/social/sync";
import { buildCaseSocial, loadCaseSocial } from "@/lib/social/case-posts";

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
  "/social-post-results": { data: [
    { id: "r1", post_id: "sp_done", social_account_id: "spc_toy", success: true, error: null, platform_data: { id: "ig_1", url: "https://instagram.com/p/1" } },
    { id: "r2", post_id: "sp_done", social_account_id: "spc_car", success: false, error: { message: "token expired" }, platform_data: {} },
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
      .toEqual({ beyond: 1, planned: 2, published: 0, missing: 0, failed: 1, shortfall: 28, lastAt: "2027-04-07" });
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

describe("各平台同步開關（業主 12/12：Buffer 額度用完先暫停，Post for Me 照常）", () => {
  let tC: string;
  const bufferCalls: string[] = [];
  const buffer429: FetchLike = async (url) => { bufferCalls.push(url); return { ok: false, status: 429, json: async () => ({}), text: async () => "" }; };
  const keys = { postforme: "pfm-key", buffer: "buf-key" };
  beforeAll(async () => {
    tC = (await admin.from("tenants").insert({ name: "soc-c", slug: uniq("soc-c"), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
    await admin.from("tenant_entitlements").insert(["crm", "order", "social"].map((m) => ({ tenant_id: tC, module_key: m, expires_on: taipeiDate(365) })));
  });

  it("新商家預設全部關：不打任何平台的 API、不留同步紀錄", async () => {
    calls.length = 0; bufferCalls.length = 0;
    const r = await syncEnabled(admin, tC, "manual", { keys, fetchers: { postforme: fakeFetch(pfmRoutes()), buffer: buffer429 } });
    expect(r).toMatchObject({ postforme: { skipped: "off" }, buffer: { skipped: "off" } });
    expect(calls).toEqual([]);
    expect(bufferCalls).toEqual([]);
    expect((await admin.from("social_sync_runs").select("id").eq("tenant_id", tC)).data).toEqual([]);
  });

  it("只有老闆能切換；員工、別家都不行", async () => {
    const uA = (await ownerA.auth.getUser()).data.user!.id;
    expect((await ownerA.from("social_provider_settings").insert({ tenant_id: tA, provider: "postforme", sync_enabled: true, updated_by: uA })).error).toBeNull();
    expect((await ownerA.from("social_provider_settings").insert({ tenant_id: tA, provider: "buffer", sync_enabled: false, updated_by: uA })).error).toBeNull();
    const uS = (await staffA.auth.getUser()).data.user!.id;
    expect((await staffA.from("social_provider_settings").update({ sync_enabled: true, updated_by: uS }).eq("tenant_id", tA).eq("provider", "buffer").select("provider")).data ?? []).toEqual([]);
    const uB = (await ownerB.auth.getUser()).data.user!.id;
    expect((await ownerB.from("social_provider_settings").update({ sync_enabled: true, updated_by: uB }).eq("tenant_id", tA).eq("provider", "buffer").select("provider")).data ?? []).toEqual([]);
    expect((await ownerB.from("social_provider_settings").insert({ tenant_id: tA, provider: "facebook", sync_enabled: true, updated_by: uB })).error).not.toBeNull();
    expect((await ownerB.from("social_provider_settings").select("provider").eq("tenant_id", tA)).data).toEqual([]);
    expect([...(await enabledProviders(admin, tA))]).toEqual(["postforme"]);
  });

  it("Post for Me 開、Buffer 關：只讀 Post for Me，完全不連 Buffer", async () => {
    calls.length = 0; bufferCalls.length = 0;
    const r = await syncEnabled(admin, tA, "manual", { keys, fetchers: { postforme: fakeFetch(pfmRoutes()), buffer: buffer429 } });
    expect(r.postforme).toMatchObject({ ok: true, accounts: 2, posts: 3 });
    expect(r.buffer).toMatchObject({ skipped: "off" });
    expect(bufferCalls).toEqual([]);
  });

  it("Buffer 打開但額度用完（429）：Buffer 記失敗、Post for Me 照樣成功；之後 6 小時內不自動重試", async () => {
    await admin.from("social_provider_settings").update({ sync_enabled: true }).eq("tenant_id", tA).eq("provider", "buffer");
    bufferCalls.length = 0;
    const r = await syncEnabled(admin, tA, "manual", { keys, fetchers: { postforme: fakeFetch(pfmRoutes()), buffer: buffer429 } });
    expect(r.postforme).toMatchObject({ ok: true, posts: 3 });
    expect(r.buffer?.ok).toBe(false);
    expect(r.buffer?.error).toContain("429");
    expect(bufferCalls.length).toBe(1);
    const { data: last } = await admin.from("social_sync_runs").select("id").eq("tenant_id", tA).eq("provider", "buffer").order("started_at", { ascending: false }).limit(1).single();
    await admin.from("social_sync_runs").update({ started_at: new Date(Date.now() - 30 * 60_000).toISOString() }).eq("id", last!.id);
    expect(await isStale(admin, tA, "buffer", 10)).toBe(false);
    await admin.from("social_sync_runs").update({ started_at: new Date(Date.now() - 7 * 3600_000).toISOString() }).eq("id", last!.id);
    expect(await isStale(admin, tA, "buffer", 10)).toBe(true);
  });

  it("暫停不刪資料：帳號、貼文都還在，暫停後不再打 API", async () => {
    const before = (await admin.from("social_posts").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("provider", "postforme")).count;
    expect(before).toBeGreaterThan(0);
    await admin.from("social_provider_settings").update({ sync_enabled: false }).eq("tenant_id", tA).in("provider", ["postforme", "buffer"]);
    calls.length = 0; bufferCalls.length = 0;
    await syncEnabled(admin, tA, "cron", { keys, fetchers: { postforme: fakeFetch(pfmRoutes()), buffer: buffer429 } });
    expect(calls).toEqual([]);
    expect(bufferCalls).toEqual([]);
    expect((await admin.from("social_posts").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("provider", "postforme")).count).toBe(before);
    expect((await admin.from("social_accounts").select("id", { count: "exact", head: true }).eq("tenant_id", tA)).count).toBeGreaterThan(0);
  });
});

describe("案件追蹤裡的社群發布狀況（業主 12/12：案件追蹤裡要有社群發布狀況）", () => {
  const caseA = () => ({ id: orderA, service_end_on: "2027-03-09", due_on: "2026-12-09", deliverables: [{ label: "短影音", target_qty: 30 }, { label: "圖文", target_qty: 30 }] });
  const now = new Date("2026-12-12T04:00:00Z");

  it("老闆：只列綁在這個案件的帳號（玩具店），一篇投兩個帳號只算一篇、只帶這案帳號的結果；分成待發和之前的", async () => {
    const m = await loadCaseSocial(ownerA, tA, [caseA()], now);
    const so = m.get(orderA)!;
    expect(so.accounts.map((a) => a.username)).toEqual(["bugu_planet"]);
    const done = so.past.find((p) => p.caption === "第一篇")!;
    expect(done.targets).toEqual([expect.objectContaining({ result: "success", platform_url: "https://instagram.com/p/1" })]);   // 車業那個失敗的帳號不屬於這案
    expect(so.next?.caption).toBe("第二篇");
    expect(so.upcoming.every((p) => Date.parse(p.scheduled_at!) >= now.getTime())).toBe(true);
    expect(so.target).toBe(30);
    expect(new Set(so.posts.map((p) => p.id)).size).toBe(so.posts.length);
  });

  it("沒有社群權限的員工、別家老闆：讀不到任何案件的發布狀況", async () => {
    expect((await loadCaseSocial(staffA, tA, [caseA()], now)).size).toBe(0);
    expect((await loadCaseSocial(ownerB, tA, [caseA()], now)).size).toBe(0);
  });

  it("沒有綁帳號的案件不出現；排到服務期之後、失敗的會被標出來", () => {
    const acc = { id: "a1", username: "x", platform: "instagram", provider: "postforme", order_id: "o1" };
    const post = (id: string, at: string, status: string, result = "pending") => ({ account_id: "a1", result, error: result === "failed" ? "token expired" : "", platform_url: "", social_posts: { id, provider: "postforme", caption: id, scheduled_at: at, status, missing_since: null } });
    const so = buildCaseSocial({ id: "o1", service_end_on: "2027-03-09", due_on: null, deliverables: [{ label: "圖文", target_qty: 3 }] }, [acc], [
      post("p1", "2026-12-01T03:00:00Z", "published", "success"),
      post("p2", "2026-12-05T03:00:00Z", "failed", "failed"),
      post("p3", "2027-01-10T03:00:00Z", "scheduled"),
      post("p4", "2027-03-20T03:00:00Z", "scheduled"),
      post("p5", "2026-12-11T03:00:00Z", "scheduled"),   // 時間過了還沒回報
      { ...post("other", "2027-01-11T03:00:00Z", "scheduled"), account_id: "別的帳號" },
    ], now);
    expect(so.posts.map((p) => p.id)).toEqual(["p1", "p2", "p5", "p3", "p4"]);
    expect(so.upcoming.map((p) => p.id)).toEqual(["p3", "p4"]);
    expect(so.past.map((p) => p.id)).toEqual(["p5", "p2", "p1"]);
    expect(so.posts.filter((p) => p.overdue).map((p) => p.id)).toEqual(["p5"]);
    expect(so.lastPublished?.id).toBe("p1");
    expect(so.alert).toMatchObject({ published: 1, failed: 1, beyond: 1, planned: 3, shortfall: 0 });
  });
});
