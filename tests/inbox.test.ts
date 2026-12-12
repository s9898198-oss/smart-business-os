/**
 * 粉專訊息（只讀）：Meta 讀回／均祐企業舊對話匯入 → 存進 BOS → 對應客戶。
 * 不連真的 Meta：用假的回應模擬。訊息內容全是假的。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { readMeta, type MetaFetch } from "@/lib/inbox/meta";
import { saveThreads, type InboxThread } from "@/lib/inbox/store";
import { legacyBatch, splitBatches, toInboxThreads } from "@/lib/inbox/legacy";
import { syncMeta } from "@/lib/inbox/sync";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient, ownerC: SupabaseClient;
let tA: string, tB: string, tC: string;

const calls: { url: string; method: string }[] = [];
const PAGE = "page_1", IG = "ig_1";
function fakeMeta(routes: { match: (u: URL) => boolean; body: unknown; status?: number }[]): MetaFetch {
  return (async (url: string, init?: { method?: string }) => {
    calls.push({ url, method: init?.method ?? "GET" });
    const u = new URL(url);
    const r = routes.find((x) => x.match(u));
    if (!r) return { ok: false, status: 404, json: async () => ({ error: { message: "not found" } }) };
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.body };
  }) as MetaFetch;
}
const conv = (id: string, who: string, name: string, updated: string, msgs: [string, string, string, string][]) => ({
  id, updated_time: updated, participants: { data: [{ id: who, name }, { id: PAGE, name: "均祐" }] },
  messages: { data: msgs.map(([mid, from, text, at]) => ({ id: mid, from: { id: from }, message: text, created_time: at })) },
});
const meRoute = { match: (u: URL) => u.pathname.endsWith("/me"), body: { id: PAGE, name: "均祐", instagram_business_account: { id: IG, username: "junyo" } } };

beforeAll(async () => {
  const [oA, sA, oB, oC] = await Promise.all([makeUser("ibx-owner-a"), makeUser("ibx-staff-a"), makeUser("ibx-owner-b"), makeUser("ibx-owner-c")]);
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB, tC] = await Promise.all([mk("ibx-a"), mk("ibx-b"), mk("ibx-c")]);
  await admin.from("tenant_entitlements").insert([tA, tB].map((t) => ({ tenant_id: t, module_key: "crm", expires_on: taipeiDate(365) })));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff },
    { tenant_id: tB, user_id: oB.id, role_id: owner }, { tenant_id: tC, user_id: oC.id, role_id: owner },
  ]);
  [ownerA, staffA, ownerB, ownerC] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false), signIn(oC, false)]);
});

describe("讀取 Meta 私訊（只讀）", () => {
  it("分辨我方與客人、IG 的 other 資料夾查不到只記下來、只用 GET", async () => {
    calls.length = 0;
    const r = await readMeta("tok", { version: "v26.0", fetcher: fakeMeta([
      meRoute,
      { match: (u) => u.searchParams.get("platform") === "messenger", body: { data: [conv("c1", "psid_1", "王小明", "2026-12-12T03:00:00+0000", [["m2", PAGE, "您好，報價如下", "2026-12-12T03:00:00+0000"], ["m1", "psid_1", "請問多少錢", "2026-12-12T02:59:00+0000"]])] } },
      { match: (u) => u.searchParams.get("platform") === "instagram" && u.searchParams.get("folder") === "other", body: { error: { message: "folder not supported" } }, status: 400 },
      { match: (u) => u.searchParams.get("platform") === "instagram", body: { data: [conv("c2", "igsid_1", "toy_fan", "2026-12-12T04:00:00+0000", [["igm1", "igsid_1", "嗨", "2026-12-12T04:00:00+0000"]])] } },
    ]) });
    expect(r.errors).toEqual([]);
    expect(r.notes.length).toBe(1);
    expect(r.notes[0]).toContain("other");
    const fb = r.threads.find((t) => t.platform === "facebook")!;
    expect(fb.contactExternalId).toBe("psid_1");
    expect(fb.messages.map((m) => [m.externalId, m.direction])).toEqual([["m2", "out"], ["m1", "in"]]);
    expect(r.threads.find((t) => t.platform === "instagram")!.contactExternalId).toBe("igsid_1");
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.every((c) => new URL(c.url).hostname === "graph.facebook.com")).toBe(true);
  });

  it("遇到比上次同步（往前 10 分鐘）還舊的對話就停，不整個重掃", async () => {
    calls.length = 0;
    const r = await readMeta("tok", { since: { facebook: "2026-12-12T03:00:00Z", instagram: null }, fetcher: fakeMeta([
      meRoute,
      { match: (u) => u.searchParams.get("platform") === "messenger", body: {
        data: [conv("new", "p1", "A", "2026-12-12T02:55:00+0000", []), conv("old", "p2", "B", "2026-12-12T02:40:00+0000", [])],
        paging: { cursors: { after: "next" }, next: "https://graph.facebook.com/next" },
      } },
      { match: (u) => u.searchParams.get("platform") === "instagram", body: { data: [] } },
    ]) });
    expect(r.threads.map((t) => t.contactExternalId)).toEqual(["p1"]);   // 02:55 在 10 分鐘重疊內；02:40 太舊停下
    expect(calls.filter((c) => c.url.includes("messenger")).length).toBe(1);   // 沒有翻下一頁
  });

  it("權杖失效：整個讀取失敗並丟出錯誤（同步紀錄會記失敗，水位不往前）", async () => {
    await expect(readMeta("bad", { fetcher: fakeMeta([{ match: (u) => u.pathname.endsWith("/me"), body: { error: { message: "Invalid OAuth access token", code: 190 } }, status: 400 }]) }))
      .rejects.toThrow("Invalid OAuth");
  });
});

const T = (psid: string, msgs: [string, "in" | "out", string, string][], extra: Partial<InboxThread> = {}): InboxThread => ({
  platform: "facebook", contactExternalId: psid, contactName: `客人${psid}`, messages: msgs.map(([externalId, direction, body, sentAt]) => ({ externalId, direction, body, sentAt })), ...extra,
});

describe("存進 BOS：同一則訊息只記一次", () => {
  it("重送、重跑都不會重複；亂序到達時「最後一則」仍正確", async () => {
    const first = await saveThreads(admin, tA, "meta", [T("p_dup", [["d2", "out", "第二則", "2026-12-12T03:00:00Z"], ["d1", "in", "第一則", "2026-12-12T02:00:00Z"]])]);
    expect(first.added).toBe(2);
    const again = await saveThreads(admin, tA, "meta", [T("p_dup", [["d2", "out", "第二則", "2026-12-12T03:00:00Z"], ["d1", "in", "第一則", "2026-12-12T02:00:00Z"]])]);
    expect(again.added).toBe(0);
    // 比較早的一則晚到
    const late = await saveThreads(admin, tA, "meta", [T("p_dup", [["d0", "in", "更早的", "2026-12-12T01:00:00Z"]])]);
    expect(late.added).toBe(1);
    const { data: th } = await admin.from("inbox_threads").select("message_count, last_direction, last_preview, last_in_at, last_out_at").eq("tenant_id", tA).eq("contact_external_id", "p_dup").single();
    expect(th).toMatchObject({ message_count: 3, last_direction: "out", last_preview: "第二則" });
    expect(new Date(th!.last_in_at!).toISOString()).toBe("2026-12-12T02:00:00.000Z");
  });

  it("舊資料匯入和 Meta 同步重疊（同一個訊息編號）→ 只有一則；匯入帶的追蹤狀態有寫進去", async () => {
    await saveThreads(admin, tA, "meta", [T("p_overlap", [["o1", "in", "哈囉", "2026-12-10T01:00:00Z"]])]);
    const r = await saveThreads(admin, tA, "legacy", [T("p_overlap", [["o1", "in", "哈囉", "2026-12-10T01:00:00Z"], ["o2", "out", "您好", "2026-12-10T01:01:00Z"]],
      { legacy: { ref: "legacy-1", stage: "later", quotedAt: "2026-12-10T01:05:00+00:00", handoffAt: null, followedUp: true, note: "" } })]);
    expect(r.added).toBe(1);
    const { data } = await admin.from("inbox_threads").select("id, stage, quoted_at, followed_up, legacy_ref, message_count").eq("tenant_id", tA).eq("contact_external_id", "p_overlap").single();
    expect(data).toMatchObject({ stage: "later", followed_up: true, legacy_ref: "legacy-1", message_count: 2 });
    expect(data!.quoted_at).not.toBeNull();
  });

  it("Meta 同步不會蓋掉在 BOS 改過的追蹤狀態", async () => {
    const { data: th } = await ownerA.from("inbox_threads").select("id").eq("contact_external_id", "p_dup").single();
    expect((await ownerA.from("inbox_threads").update({ stage: "won", note: "已簽約" }).eq("id", th!.id).select("id")).data?.length).toBe(1);
    await saveThreads(admin, tA, "meta", [T("p_dup", [["d3", "in", "謝謝", "2026-12-12T05:00:00Z"]])]);
    const { data } = await admin.from("inbox_threads").select("stage, note, last_direction").eq("id", th!.id).single();
    expect(data).toMatchObject({ stage: "won", note: "已簽約", last_direction: "in" });
  });
});

describe("均祐企業匯出檔", () => {
  const sample = [{ ref: "c-1", platform: "facebook", psid: "999", name: "測試客", conv_id: "t_1", status: "open", quoted_at: null, handoff_at: "2026-12-08T12:15:49+08:00", followed_up: false, note: "",
    messages: [["mid.a", "in", "在嗎", "2026-11-01T01:00:00+00:00", 0], ["mid.b", "out", "在", "2026-11-01T01:01:00+00:00", 1]] }];
  it("格式檢查：正確的接受，亂填的拒絕", () => {
    expect(legacyBatch.safeParse(sample).success).toBe(true);
    expect(legacyBatch.safeParse([{ ...sample[0], platform: "line" }]).success).toBe(false);
    expect(legacyBatch.safeParse([{ ...sample[0], status: "hacked" }]).success).toBe(false);
    expect(legacyBatch.safeParse([{ ...sample[0], messages: [["m", "in", "x", "不是時間", 0]] }]).success).toBe(false);
    expect(legacyBatch.safeParse([]).success).toBe(false);
  });
  it("轉換後匯入：系統自動送出的標記、轉真人時間都保留；同一份匯兩次不會多", async () => {
    const threads = toInboxThreads(legacyBatch.parse(sample));
    expect((await saveThreads(admin, tA, "legacy", threads)).added).toBe(2);
    expect((await saveThreads(admin, tA, "legacy", threads)).added).toBe(0);
    const { data: th } = await admin.from("inbox_threads").select("id, handoff_at, message_count").eq("tenant_id", tA).eq("contact_external_id", "999").single();
    expect(th!.message_count).toBe(2);
    expect(new Date(th!.handoff_at!).toISOString()).toBe("2026-12-08T04:15:49.000Z");
    const { data: ms } = await admin.from("inbox_messages").select("external_id, by_system, source").eq("thread_id", th!.id).order("sent_at");
    expect(ms).toEqual([{ external_id: "mid.a", by_system: false, source: "legacy" }, { external_id: "mid.b", by_system: true, source: "legacy" }]);
  });
  it("拆批：每批不超過上限，長對話自己一批", () => {
    const xs = [{ messages: Array(10) }, { messages: Array(700) }, { messages: Array(5) }, { messages: Array(5) }];
    const b = splitBatches(xs, 100, 600);
    expect(b.map((x) => x.length)).toEqual([1, 1, 2]);
  });
});

describe("跨商家與權限", () => {
  it("B 商家看不到 A 的對話與訊息；沒有開通客戶功能的商家也看不到", async () => {
    await saveThreads(admin, tC, "meta", [T("p_c", [["c-m1", "in", "C 的訊息", "2026-12-12T01:00:00Z"]])]);
    expect((await ownerB.from("inbox_threads").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await ownerB.from("inbox_messages").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await ownerC.from("inbox_messages").select("id").eq("tenant_id", tC)).data).toEqual([]);
    expect((await anon().from("inbox_messages").select("id")).data ?? []).toEqual([]);
    expect(((await staffA.from("inbox_messages").select("id").eq("tenant_id", tA)).data ?? []).length).toBeGreaterThan(0);
  });
  it("登入者不能自己新增或改訊息、不能改則數；也不能把對話改到別家", async () => {
    const { data: th } = await ownerA.from("inbox_threads").select("id").eq("contact_external_id", "p_dup").single();
    const ins = await ownerA.from("inbox_messages").insert({ tenant_id: tA, thread_id: th!.id, platform: "facebook", external_id: "fake", direction: "out", body: "偽造", sent_at: new Date().toISOString(), source: "meta" });
    expect(ins.error).not.toBeNull();
    expect((await ownerA.from("inbox_messages").update({ body: "改內容" }).eq("tenant_id", tA).select("id")).error).not.toBeNull();
    expect((await ownerA.from("inbox_threads").update({ message_count: 999 }).eq("id", th!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("inbox_threads").update({ tenant_id: tB } as never).eq("id", th!.id).select("id")).error).not.toBeNull();
    expect((await ownerB.from("inbox_threads").update({ stage: "lost" }).eq("id", th!.id).select("id")).data ?? []).toEqual([]);
  });
  it("對應客戶：不能對應到別家的客戶", async () => {
    const cB = (await admin.from("customers").insert({ tenant_id: tB, name: "B 的客人" }).select("id").single()).data!.id;
    const { data: th } = await ownerA.from("inbox_threads").select("id").eq("contact_external_id", "p_dup").single();
    expect((await ownerA.from("inbox_threads").update({ customer_id: cB }).eq("id", th!.id).select("id")).error).not.toBeNull();
  });
  it("客戶頁加上 FB 帳號 → 同帳號的對話自動對應；之後新對話同步進來也會自動對應", async () => {
    const cA = (await admin.from("customers").insert({ tenant_id: tA, name: "王小明" }).select("id").single()).data!.id;
    await admin.from("customer_identities").insert({ tenant_id: tA, customer_id: cA, channel: "facebook", external_id: "999" });
    expect((await admin.from("inbox_threads").select("customer_id").eq("tenant_id", tA).eq("contact_external_id", "999").single()).data!.customer_id).toBe(cA);
    await admin.from("customer_identities").insert({ tenant_id: tA, customer_id: cA, channel: "facebook", external_id: "p_later" });
    await saveThreads(admin, tA, "meta", [T("p_later", [["l1", "in", "我又來了", "2026-12-12T06:00:00Z"]])]);
    expect((await admin.from("inbox_threads").select("customer_id").eq("tenant_id", tA).eq("contact_external_id", "p_later").single()).data!.customer_id).toBe(cA);
    // 別家同一個帳號不受影響
    await saveThreads(admin, tB, "meta", [T("p_later", [["l1", "in", "我又來了", "2026-12-12T06:00:00Z"]])]);
    expect((await admin.from("inbox_threads").select("customer_id").eq("tenant_id", tB).eq("contact_external_id", "p_later").single()).data!.customer_id).toBeNull();
  });
});

describe("同步紀錄與水位", () => {
  it("每個平台各記一筆；第二次只讀上次之後的；權杖失效時記失敗、不外洩權杖", async () => {
    process.env.META_PAGE_TOKEN = "secret-token-xyz";
    await admin.from("social_provider_settings").insert([{ tenant_id: tB, provider: "facebook", sync_enabled: true }, { tenant_id: tB, provider: "instagram", sync_enabled: true }]);
    const routes = [meRoute,
      { match: (u: URL) => u.searchParams.get("platform") === "messenger", body: { data: [conv("s1", "psid_s", "同步客", "2026-12-12T07:00:00+0000", [["s-m1", "psid_s", "在嗎", "2026-12-12T07:00:00+0000"]])] } },
      { match: (u: URL) => u.searchParams.get("platform") === "instagram", body: { data: [] } }];
    const r1 = await syncMeta(admin, tB, fakeMeta(routes));
    expect(r1.ok).toBe(true);
    const { data: runs } = await admin.from("inbox_sync_runs").select("platform, ok, messages_added").eq("tenant_id", tB).eq("source", "meta").order("platform");
    expect(runs).toEqual([{ platform: "facebook", ok: true, messages_added: 1 }, { platform: "instagram", ok: true, messages_added: 0 }]);
    calls.length = 0;
    await syncMeta(admin, tB, fakeMeta(routes));
    expect(calls.some((c) => new URL(c.url).searchParams.get("platform") === "messenger")).toBe(true);
    const bad = await syncMeta(admin, tB, fakeMeta([{ match: () => true, body: { error: { message: "Invalid OAuth access token" } }, status: 400 }]));
    expect(bad.ok).toBe(false);
    const { data: last } = await admin.from("inbox_sync_runs").select("ok, error").eq("tenant_id", tB).eq("source", "meta").order("started_at", { ascending: false }).limit(1).single();
    expect(last!.ok).toBe(false);
    expect(last!.error).not.toContain("secret-token-xyz");
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tB).eq("external_id", "s-m1")).count).toBe(1);
    delete process.env.META_PAGE_TOKEN;
  });

  it("FB、IG 各自的開關：IG 暫停就不問 IG；IG 出錯不影響 FB；兩個都暫停就完全不打 Meta、也不留紀錄", async () => {
    process.env.META_PAGE_TOKEN = "secret-token-xyz";
    const now = new Date().toISOString();   // 比水位新，才會被讀進來
    const igBroken = [meRoute,
      { match: (u: URL) => u.searchParams.get("platform") === "messenger", body: { data: [conv("s2", "psid_t", "第二位", now, [["s-m2", "psid_t", "你好", now]])] } },
      { match: (u: URL) => u.searchParams.get("platform") === "instagram", body: { error: { message: "(#10) Instagram 審核中" } }, status: 400 }];
    const r = await syncMeta(admin, tB, fakeMeta(igBroken));
    expect(r.message).toContain("FB 1 串");
    expect(r.message).toContain("IG 失敗");
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tB).eq("external_id", "s-m2")).count).toBe(1);

    await admin.from("social_provider_settings").update({ sync_enabled: false }).eq("tenant_id", tB).eq("provider", "instagram");
    calls.length = 0;
    const r2 = await syncMeta(admin, tB, fakeMeta(igBroken));
    expect(r2.ok).toBe(true);
    expect(calls.some((c) => new URL(c.url).searchParams.get("platform") === "instagram")).toBe(false);

    await admin.from("social_provider_settings").update({ sync_enabled: false }).eq("tenant_id", tB).eq("provider", "facebook");
    const before = (await admin.from("inbox_sync_runs").select("id", { count: "exact", head: true }).eq("tenant_id", tB)).count;
    calls.length = 0;
    const r3 = await syncMeta(admin, tB, fakeMeta(igBroken));
    expect(r3).toMatchObject({ ok: false, skipped: true });
    expect(calls).toEqual([]);
    expect((await admin.from("inbox_sync_runs").select("id", { count: "exact", head: true }).eq("tenant_id", tB)).count).toBe(before);
    // 暫停不刪資料
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tB).eq("external_id", "s-m2")).count).toBe(1);
    delete process.env.META_PAGE_TOKEN;
  });
});
