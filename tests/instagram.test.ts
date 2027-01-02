/**
 * 商家自己的 Instagram 私訊（統一登入＋Webhook）：簽章、解析、加密、跨商家隔離、去重、未回覆追蹤、每日檢查。
 * 不連真的 Meta：用假的回應模擬。訊息內容全是假的。
 */
import { createHmac, randomBytes } from "node:crypto";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.META_APP_ID = "app_test";
process.env.META_APP_SECRET = "secret_test";
process.env.META_LOGIN_CONFIG_ID = "cfg_test";
process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN = "verify_test_token";

import { decryptSecret, encryptSecret, redact } from "@/lib/integrations/crypto";
import { MAX_ATTEMPTS, messageSentAt, parseInstagramPayload, parseInstagramWebhook, processInstagramWebhook, processQueue, verifySignature } from "@/lib/integrations/ig-webhook";
import { AccountTakenError, DifferentAccountError, assertAvailable, dailyCheck, disconnect, getToken, saveConnection, stopReceiving, type Integration } from "@/lib/integrations/store";
import { igAuthorizeUrl, type IgFetch } from "@/lib/integrations/instagram";
import { GET as webhookGet, POST as webhookPost } from "@/app/api/instagram/webhook/route";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, tC: string, uA: string;
const IG_A = Date.now().toString(), IG_B = IG_A + "1", IG_C = IG_A + "2";

const calls: { url: string; method: string; token?: string }[] = [];
/** 不分權杖的假 Meta（每日檢查、中斷用） */
function fakeMeta(routes: { match: (u: URL, method: string) => boolean; body: unknown; status?: number }[]): IgFetch {
  return (async (url: string, init?: { method?: string }) => {
    const method = init?.method ?? "GET";
    calls.push({ url, method });
    const u = new URL(url);
    const r = routes.find((x) => x.match(u, method));
    if (!r) return { ok: false, status: 404, json: async () => ({ error: { message: "not found" } }) };
    return { ok: (r.status ?? 200) < 400, status: r.status ?? 200, json: async () => r.body };
  }) as IgFetch;
}

/**
 * 依權杖回答的假 Meta：每個權杖現在能存取哪些 IG。
 *   "revoked" → 權杖無效（商家撤銷授權）；"down" → Meta 暫時故障
 * hook：Meta 回答「授權還在」之前插一段動作（模擬確認與寫入之間剛好發生轉移）
 */
type Grant = { business: string; accounts: string[] } | "revoked" | "down";
const grants = new Map<string, Grant>();
function liveMeta(hook?: (u: URL, token: string) => Promise<void> | void): IgFetch {
  return (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const token = new Headers(init?.headers).get("authorization")?.replace(/^Bearer /, "") ?? "";
    calls.push({ url, method, token });
    const u = new URL(url);
    const reply = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => body });
    const g = grants.get(token);
    if (!g || g === "revoked") return reply(400, { error: { code: 190, message: "Error validating access token: The user has not authorized application." } });
    if (g === "down") return reply(503, { error: { code: 2, message: "Service temporarily unavailable" } });
    if (u.pathname.endsWith("/me")) return reply(200, { client_business_id: g.business });
    if (u.pathname.endsWith("/me/assigned_instagram_accounts")) { await hook?.(u, token); return reply(200, { data: g.accounts.map((id) => ({ id })) }); }
    if (u.searchParams.get("fields") === "name,username") return reply(200, { name: "陳小美", username: "mei_test" });
    if (u.pathname.endsWith("/subscribed_apps")) return reply(200, { success: true });
    return reply(404, { error: { message: "not found" } });
  }) as IgFetch;
}
const verifyCalls = (token: string) => calls.filter((c) => c.token === token && c.url.includes("/me/assigned_instagram_accounts")).length;
const now = () => Date.now();
const dm = (account: string, from: string, mid: string, text: string, ts: number, echo = false) => ({
  object: "instagram",
  entry: [{ id: account, time: ts, messaging: [{ sender: { id: echo ? account : from }, recipient: { id: echo ? from : account }, timestamp: ts, message: { mid, text, ...(echo ? { is_echo: true } : {}) } }] }],
});
const queueRow = async (mid: string) => (await admin.from("ig_webhook_queue").select("id, attempts, next_attempt_at, last_error").eq("mid", mid).maybeSingle()).data;
/** 模擬時間過去：讓待處理的這則現在就到期 */
const due = (mid: string, patch: Record<string, unknown> = {}) => admin.from("ig_webhook_queue").update({ next_attempt_at: new Date(now() - 1000).toISOString(), ...patch }).eq("mid", mid);

beforeAll(async () => {
  const [oA, sA, oB] = await Promise.all([makeUser("ig-owner-a"), makeUser("ig-staff-a"), makeUser("ig-owner-b")]);
  uA = oA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB, tC] = await Promise.all([mk("ig-a"), mk("ig-b"), mk("ig-c")]);
  // C 沒有開通「客戶」
  await admin.from("tenant_entitlements").insert([tA, tB].map((t) => ({ tenant_id: t, module_key: "crm", expires_on: taipeiDate(365) })));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner },
  ]);
  [ownerA, staffA, ownerB] = await Promise.all([signIn(oA, true), signIn(sA, false), signIn(oB, true)]);
  const base = { userId: uA, provider: "instagram" as const, tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: ["instagram_basic", "instagram_manage_messages"] };
  await saveConnection(admin, { ...base, tenantId: tA, accountId: IG_A, accountName: "shop_a", businessId: "100", configId: "cfg_test", token: "EAAtokenAAAA1111" });
  await saveConnection(admin, { ...base, tenantId: tB, userId: oB.id, accountId: IG_B, accountName: "shop_b", businessId: "100", configId: "cfg_test", token: "EAAtokenBBBB2222" });
  await saveConnection(admin, { ...base, tenantId: tC, accountId: IG_C, accountName: "shop_c", businessId: "100", configId: "cfg_test", token: "EAAtokenCCCC3333" });
  grants.set("EAAtokenAAAA1111", { business: "100", accounts: [IG_A] });
  grants.set("EAAtokenBBBB2222", { business: "100", accounts: [IG_B] });
  grants.set("EAAtokenCCCC3333", { business: "100", accounts: [IG_C] });
});

describe("基本元件", () => {
  it("Webhook 簽章：對的過、錯的或沒帶一律不過", () => {
    const raw = JSON.stringify({ object: "instagram", entry: [] });
    const sig = "sha256=" + createHmac("sha256", "secret_test").update(raw).digest("hex");
    expect(verifySignature(raw, sig, "secret_test")).toBe(true);
    expect(verifySignature(raw + " ", sig, "secret_test")).toBe(false);
    expect(verifySignature(raw, sig, "other_secret")).toBe(false);
    expect(verifySignature(raw, null, "secret_test")).toBe(false);
    expect(verifySignature(raw, "sha256=abcd", "secret_test")).toBe(false);
    expect(verifySignature(raw, sig, "")).toBe(false);
  });

  it("權杖加密：解得回來、改一個字就解不開、密文裡看不到權杖", () => {
    const c = encryptSecret("EAAsecret-token-xyz");
    expect(c).not.toContain("EAAsecret");
    expect(decryptSecret(c)).toBe("EAAsecret-token-xyz");
    const parts = c.split(":");
    parts[3] = Buffer.from("tampered").toString("base64");
    expect(() => decryptSecret(parts.join(":"))).toThrow();
    expect(redact("https://graph.facebook.com/x?access_token=EAAabc&client_secret=zzz")).not.toMatch(/EAAabc|zzz/);
  });

  it("授權網址：帶 config_id、走 facebook.com、用授權碼模式", () => {
    const u = new URL(igAuthorizeUrl({ appId: "1", configId: "cfg", redirectUri: "https://x.test/api/instagram/oauth/callback", state: "s" }));
    expect(u.searchParams.get("prompt")).toBe("login");
    expect(u.host).toBe("www.facebook.com");
    expect(u.pathname).toBe("/dialog/oauth");
    expect(u.searchParams.get("config_id")).toBe("cfg");
    expect(u.searchParams.get("response_type")).toBe("code");
    expect(u.searchParams.get("state")).toBe("s");
  });

  it("解析通知：客人傳的、商家回的（回聲）、附件；刪除、已讀、別的物件略過", () => {
    const ev = parseInstagramPayload({
      object: "instagram",
      entry: [{ id: "acc", time: 1765500000000, messaging: [
        { sender: { id: "cust" }, recipient: { id: "acc" }, timestamp: 1765500000000, message: { mid: "m1", text: "請問價格" } },
        { sender: { id: "acc" }, recipient: { id: "cust" }, timestamp: 1765500060000, message: { mid: "m2", text: "您好", is_echo: true } },
        { sender: { id: "cust" }, recipient: { id: "acc" }, timestamp: 1765500120000, message: { mid: "m3", attachments: [{ type: "image" }] } },
        { sender: { id: "cust" }, recipient: { id: "acc" }, timestamp: 1765500180000, message: { mid: "m4", is_deleted: true } },
        { sender: { id: "cust" }, recipient: { id: "acc" }, timestamp: 1765500240000, read: { mid: "m1" } },
      ] }],
    });
    expect(ev.map((e) => [e.mid, e.contactId, e.direction, e.body])).toEqual([["m1", "cust", "in", "請問價格"], ["m2", "cust", "out", "您好"], ["m3", "cust", "in", "（圖片）"]]);
    const recalled = parseInstagramWebhook({ object: "instagram", entry: [{ id: "acc", messaging: [
      { sender: { id: "cust" }, recipient: { id: "acc" }, timestamp: 1765500180000, message: { mid: "m4", is_deleted: true } },
      { sender: { id: "acc" }, recipient: { id: "cust" }, message: { mid: "m2", is_deleted: true, is_echo: true } },
      { sender: { id: "acc" }, recipient: { id: "cust" }, message: { mid: "m5", is_deleted: true } },
      { recipient: { id: "acc" }, message: { mid: "m6", is_deleted: true } },
    ] }] });
    expect(recalled).toEqual({ events: [], untimed: [], recalls: ["m4", "m2", "m5"].map((mid) => ({ accountId: "acc", contactId: "cust", mid })) });
    expect(parseInstagramPayload({ object: "page", entry: [{ id: "acc", messaging: [{ sender: { id: "x" }, message: { mid: "z", text: "hi" } }] }] })).toEqual([]);
  });
});

describe("私訊原始發送時間", () => {
  const NOW = Date.UTC(2026, 11, 12, 12, 0, 0);
  it("只認那一則訊息自己的 timestamp（毫秒或秒都可以）", () => {
    expect(messageSentAt(NOW - 60_000, NOW)).toBe(new Date(NOW - 60_000).toISOString());
    expect(messageSentAt(Math.floor((NOW - 60_000) / 1000), NOW)).toBe(new Date(Math.floor((NOW - 60_000) / 1000) * 1000).toISOString());
    expect(messageSentAt(String(NOW - 1000), NOW)).toBe(new Date(NOW - 1000).toISOString());
    expect(messageSentAt(NOW + 5 * 60_000, NOW)).toBe(new Date(NOW + 5 * 60_000).toISOString());   // 時鐘差幾分鐘可接受
  });
  it("沒有、不是數字、0、負數、早於 2010 年、比現在晚超過 10 分鐘 → 無法確認", () => {
    for (const bad of [undefined, null, "", "abc", "12e5", NaN, Infinity, 0, -1, Date.UTC(2009, 0, 1), NOW + 11 * 60_000, NOW + 86400_000, {}, [NOW]]) {
      expect(messageSentAt(bad, NOW)).toBeNull();
    }
  });
  it("缺少發送時間的私訊不會用通知時間（entry.time）或現在時間代替：不列入要存的訊息，只計數；正常的照常", () => {
    const parsed = parseInstagramWebhook({ object: "instagram", entry: [
      { id: "acc1", time: NOW, messaging: [
        { sender: { id: "c1" }, recipient: { id: "acc1" }, message: { mid: "no_ts", text: "沒有時間" } },
        { sender: { id: "c1" }, recipient: { id: "acc1" }, timestamp: "not-a-time", message: { mid: "bad_ts", text: "亂碼時間" } },
        { sender: { id: "acc1" }, recipient: { id: "c1" }, message: { mid: "no_ts_echo", text: "回聲沒時間", is_echo: true } },
        { sender: { id: "c2" }, recipient: { id: "acc1" }, timestamp: NOW - 1000, message: { mid: "ok", text: "正常" } },
        { sender: { id: "c1" }, recipient: { id: "acc1" }, read: { mid: "ok" } },
      ] },
      { id: "acc2", time: NOW, messaging: [{ sender: { id: "c3" }, recipient: { id: "acc2" }, timestamp: NOW + 86400_000, message: { mid: "future", text: "未來時間" } }] },
    ] }, NOW);
    expect(parsed.events.map((e) => [e.mid, e.sentAt])).toEqual([["ok", new Date(NOW - 1000).toISOString()]]);
    expect(parsed.untimed).toEqual([{ accountId: "acc1", count: 3 }, { accountId: "acc2", count: 1 }]);
  });
});

describe("Webhook 寫入與跨商家隔離", () => {
  it("客人傳私訊 → 先向 Meta 確認授權，只進那一家：建立對話、標成客人在等回覆；私訊的人不會自動變成客戶", async () => {
    calls.length = 0;
    const r = await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_1"), uniq("mid_a1"), "想問方案", now()), { fetcher: liveMeta() });
    expect(r).toMatchObject({ events: 1, queued: 1, saved: 1, discarded: 0, pending: 0, tooOld: 0 });
    expect(calls.every((c) => c.method === "GET")).toBe(true);   // 沒有任何送出動作
    expect(verifyCalls("EAAtokenAAAA1111")).toBe(1);
    expect(await queueRow(uniq("mid_a1"))).toBeNull();            // 處理完就從待處理區刪掉
    const { data: th } = await admin.from("inbox_threads").select("tenant_id, contact_name, last_direction, customer_id").eq("platform", "instagram").eq("contact_external_id", uniq("igsid_1"));
    expect(th).toHaveLength(1);
    expect(th![0]).toMatchObject({ tenant_id: tA, contact_name: "陳小美", last_direction: "in" });
    expect(th![0].customer_id).toBeNull();
    const { count: auto } = await admin.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("source", "IG 私訊");
    expect(auto).toBe(0);
    const { count: idt } = await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("igsid_1"));
    expect(idt).toBe(0);
  });

  it("店家已經把這個 IG 帳號登記在某位客戶身上 → 新私訊自動對上那位客戶（不另外建）", async () => {
    const { data: c } = await admin.from("customers").insert({ tenant_id: tA, name: "老客人", source: "朋友介紹" }).select("id").single();
    await admin.from("customer_identities").insert({ tenant_id: tA, customer_id: c!.id, channel: "instagram", external_id: uniq("igsid_known"), display_name: "known" });
    await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_known"), uniq("mid_known"), "再來預約", now()), { fetcher: liveMeta() });
    const { data: th } = await admin.from("inbox_threads").select("customer_id").eq("tenant_id", tA).eq("contact_external_id", uniq("igsid_known")).single();
    expect(th!.customer_id).toBe(c!.id);
    const { count } = await admin.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("source", "IG 私訊");
    expect(count).toBe(0);
  });

  it("Meta 重送同一則、同時送兩次：訊息與對話都不重複，也不建客戶", async () => {
    const p = dm(IG_A, uniq("igsid_1"), uniq("mid_a1"), "想問方案", now());
    const rs = await Promise.all([processInstagramWebhook(admin, p, { fetcher: liveMeta() }), processInstagramWebhook(admin, p, { fetcher: liveMeta() })]);
    expect(rs.reduce((n, r) => n + r.saved, 0)).toBe(0);
    const { count: msgs } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("mid_a1"));
    expect(msgs).toBe(1);
    const { count: cust } = await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("channel", "instagram").eq("external_id", uniq("igsid_1"));
    expect(cust).toBe(0);
    // 新的人三則通知同時到：只會有一個對話，三則都記到，不建客戶
    const rr = await Promise.all([1, 2, 3].map((i) => processInstagramWebhook(admin, dm(IG_A, uniq("igsid_race"), uniq(`mid_race_${i}`), "嗨", now() + i), { fetcher: liveMeta() })));
    expect(rr.reduce((n, r) => n + r.saved, 0)).toBe(3);
    const { count: race } = await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("igsid_race"));
    expect(race).toBe(0);
    const { count: raceThreads } = await admin.from("inbox_threads").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("contact_external_id", uniq("igsid_race"));
    expect(raceThreads).toBe(1);
  });

  it("商家在 IG App 回覆（回聲）→ 記成我們傳的，不再算客人在等回覆", async () => {
    await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_1"), uniq("mid_a2"), "您好，報價如下", now(), true), { fetcher: liveMeta() });
    const { data } = await admin.from("inbox_threads").select("last_direction, message_count").eq("tenant_id", tA).eq("contact_external_id", uniq("igsid_1")).single();
    expect(data).toMatchObject({ last_direction: "out", message_count: 2 });
  });

  it("另一家（B）登入看不到 A 的對話、訊息、客戶、串接狀態", async () => {
    const [th, msg, cust, link] = await Promise.all([
      ownerB.from("inbox_threads").select("id").eq("tenant_id", tA),
      ownerB.from("inbox_messages").select("id").eq("tenant_id", tA),
      ownerB.from("customers").select("id").eq("tenant_id", tA),
      ownerB.from("tenant_integrations").select("id").eq("tenant_id", tA),
    ]);
    expect([th.data, msg.data, cust.data, link.data]).toEqual([[], [], [], []]);
    const own = await ownerA.from("inbox_threads").select("id").eq("tenant_id", tA).eq("contact_external_id", uniq("igsid_1"));
    expect(own.data).toHaveLength(1);
  });

  it("B 的帳號收到的訊息只進 B；沒人連著的帳號、沒開通客戶的商家都不存（也不留在待處理區）", async () => {
    const rb = await processInstagramWebhook(admin, dm(IG_B, uniq("igsid_1"), uniq("mid_b1"), "B 店你好", now()), { fetcher: liveMeta() });
    expect(rb.saved).toBe(1);
    const { data } = await admin.from("inbox_threads").select("tenant_id").eq("contact_external_id", uniq("igsid_1")).order("tenant_id");
    expect(data!.map((d) => d.tenant_id).sort()).toEqual([tA, tB].sort());   // 同一個客人在兩家各自一串，不混
    const ru = await processInstagramWebhook(admin, dm("ig_nobody", uniq("igsid_x"), uniq("mid_x"), "hi", now()), { fetcher: liveMeta() });
    expect(ru).toMatchObject({ saved: 0, discarded: 1, pending: 0 });
    const rc = await processInstagramWebhook(admin, dm(IG_C, uniq("igsid_c"), uniq("mid_c"), "hi", now()), { fetcher: liveMeta() });
    expect(rc).toMatchObject({ saved: 0, discarded: 1, pending: 0 });
    expect([await queueRow(uniq("mid_x")), await queueRow(uniq("mid_c"))]).toEqual([null, null]);
  });

  it("權杖與待處理區：登入者（含老闆）讀不到權杖表、待處理區；員工讀不到串接狀態；登入者不能呼叫寫入函式", async () => {
    const s = await ownerA.from("tenant_integration_secrets").select("*");
    expect(s.data ?? []).toEqual([]);
    const q = await ownerA.from("ig_webhook_queue").select("*");
    expect(q.data ?? []).toEqual([]);
    const st = await staffA.from("tenant_integrations").select("id").eq("tenant_id", tA);
    expect(st.data).toEqual([]);
    const ow = await ownerA.from("tenant_integrations").select("account_name, token_last4").eq("tenant_id", tA);
    expect(ow.data).toEqual([{ account_name: "shop_a", token_last4: "1111" }]);
    const fn = await ownerA.rpc("ig_ensure_customer", { p_tenant: tA, p_igsid: "x", p_name: "x", p_username: "" });
    expect(fn.error).toBeTruthy();
    const { data: link } = await admin.from("tenant_integrations").select("id, connected_at").eq("tenant_id", tA).single();
    const ing = await ownerA.rpc("ig_ingest_events", { p_integration: link!.id, p_tenant: tA, p_connected_at: link!.connected_at, p_events: [{ contact: "x", mid: uniq("mid_forged"), direction: "in", body: "偽造", sent_at: new Date().toISOString() }] });
    expect(ing.error).toBeTruthy();
    expect((await ownerA.rpc("ig_queue_claim", { p_limit: 10 })).error).toBeTruthy();
    const { data: raw } = await admin.from("tenant_integration_secrets").select("token_cipher").eq("tenant_id", tA).single();
    expect(raw!.token_cipher).not.toContain("EAAtokenAAAA");
  });

  it("同一個 IG 帳號不能同時接在兩家；已連結的商家要先中斷才能換別的 IG", async () => {
    const tD = (await admin.from("tenants").insert({ name: "ig-d", slug: uniq("ig-d"), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
    const grab = (tenantId: string) => saveConnection(admin, { tenantId, userId: uA, provider: "instagram", accountId: IG_A, accountName: "shop_a", businessId: "100", configId: "cfg_test", token: "EAAx0000", tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: [] });
    // 還沒連結的 D 想接 A 正在用的 IG → 拒絕（資料庫唯一索引擋下）
    await expect(grab(tD)).rejects.toBeInstanceOf(AccountTakenError);
    // A 的授權向 Meta 確認仍有效 → 拒絕
    await expect(assertAvailable(admin, tD, IG_A, liveMeta())).rejects.toBeInstanceOf(AccountTakenError);
    // 已經連著自己 IG 的 B 想換成別的 IG → 要先中斷
    await expect(grab(tB)).rejects.toBeInstanceOf(DifferentAccountError);
    const { data } = await admin.from("tenant_integrations").select("tenant_id").eq("account_id", IG_A).neq("status", "disconnected");
    expect(data).toEqual([{ tenant_id: tA }]);
  });
});

describe("Webhook 網址", () => {
  const realFetch = globalThis.fetch;
  /** 網址處理程式用預設的 fetch：只把打到 Meta 的請求換成假的，資料庫照常 */
  const stubMeta = (f: IgFetch) => vi.stubGlobal("fetch", (url: string | URL | Request, init?: RequestInit) =>
    String(url).startsWith("https://graph.facebook.com/") ? f(String(url), init) : realFetch(url, init));
  const post = (body: string, sig?: string) => webhookPost(new Request("https://x.test/api/instagram/webhook", {
    method: "POST", body, headers: { "x-hub-signature-256": sig ?? "sha256=" + createHmac("sha256", "secret_test").update(body).digest("hex") },
  }));
  afterEach(() => { vi.unstubAllGlobals(); grants.set("EAAtokenAAAA1111", { business: "100", accounts: [IG_A] }); });

  it("Meta 驗證：驗證字串對才回 challenge", async () => {
    const ok = await webhookGet(new Request("https://x.test/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=verify_test_token&hub.challenge=12345"));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await webhookGet(new Request("https://x.test/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345"));
    expect(bad.status).toBe(403);
  });

  it("簽章不對的通知一律 401、不寫入也不放進待處理區；簽章對的確認授權後寫入", async () => {
    stubMeta(liveMeta());
    const body = JSON.stringify(dm(IG_A, uniq("igsid_sig"), uniq("mid_sig"), "簽章測試", now()));
    const bad = await post(body, "sha256=" + "0".repeat(64));
    expect(bad.status).toBe(401);
    const { count: none } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("external_id", uniq("mid_sig"));
    expect(none).toBe(0);
    expect(await queueRow(uniq("mid_sig"))).toBeNull();
    const good = await post(body);
    expect(good.status).toBe(200);
    expect(await good.json()).toEqual({ ok: true, queued: 1 });
    const { count: one } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("mid_sig"));
    expect(one).toBe(1);
  });

  it("缺少發送時間的私訊：回 200（Meta 重送也一樣沒有時間），不放進待處理區、不存、不建客戶；同一則通知裡正常的照存", async () => {
    stubMeta(liveMeta());
    const [noTs, ok, who] = [uniq("mid_route_no_ts"), uniq("mid_route_ok"), uniq("igsid_route_no_ts")];
    const body = JSON.stringify({ object: "instagram", entry: [{ id: IG_A, time: now(), messaging: [
      { sender: { id: who }, recipient: { id: IG_A }, message: { mid: noTs, text: "沒有發送時間" } },
      { sender: { id: uniq("igsid_route_ok") }, recipient: { id: IG_A }, timestamp: now(), message: { mid: ok, text: "正常" } },
    ] }] });
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, queued: 1 });
    expect(await queueRow(noTs)).toBeNull();
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("external_id", noTs)).count).toBe(0);
    expect((await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("external_id", who)).count).toBe(0);
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", ok)).count).toBe(1);
    const { data: link } = await admin.from("tenant_integrations").select("status, last_error").eq("tenant_id", tA).single();
    expect(link).toMatchObject({ status: "connected" });
    expect(link!.last_error).toContain("1 則 IG 私訊缺少原始發送時間");
    await admin.from("tenant_integrations").update({ last_error: "" }).eq("tenant_id", tA);
  });

  it("Meta 暫時連不到：仍馬上回 200（Meta 不會停用通知），私訊留在待處理區、不寫進任何一家；Meta 恢復後補存，不漏訊", async () => {
    grants.set("EAAtokenAAAA1111", "down");
    stubMeta(liveMeta());
    const mid = uniq("mid_meta_down");
    const body = JSON.stringify(dm(IG_A, uniq("igsid_down"), mid, "Meta 故障時傳的", now()));
    const res = await post(body);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, queued: 1 });
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("external_id", mid)).count).toBe(0);
    const row = await queueRow(mid);
    expect(row).toMatchObject({ attempts: 1 });
    expect(row!.last_error).toContain("Meta");
    expect(new Date(row!.next_attempt_at).getTime() - now()).toBeGreaterThan(30_000);   // 1 分鐘後再試
    // Meta 又重送同一則：待處理區不會多一筆
    expect((await post(body)).status).toBe(200);
    expect((await admin.from("ig_webhook_queue").select("id", { count: "exact", head: true }).eq("mid", mid)).count).toBe(1);
    // Meta 恢復、到了重試時間 → 補存進 A
    grants.set("EAAtokenAAAA1111", { business: "100", accounts: [IG_A] });
    await due(mid);
    const r = await processQueue(admin, { fetcher: liveMeta(), accounts: [IG_A] });
    expect(r).toMatchObject({ saved: 1, pending: 0 });
    expect((await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", mid)).count).toBe(1);
    expect(await queueRow(mid)).toBeNull();
  });
});

describe("撤銷授權與 IG 轉移：新私訊不會再存進原商家", () => {
  let tE: string, tF: string, tG: string, tH: string, tK: string, tP: string, tQ: string, tS: string;
  const IG_X = uniq("ig_x"), IG_Y = uniq("ig_y"), IG_Z = uniq("ig_z"), IG_W = uniq("ig_w"), IG_S = uniq("ig_s");
  const conn = async (tenantId: string, accountId: string, token: string) => {
    const it = await saveConnection(admin, {
      tenantId, userId: uA, provider: "instagram", accountId, accountName: accountId, businessId: "200", configId: "cfg_test",
      token, tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: ["instagram_basic", "instagram_manage_messages"],
    });
    grants.set(token, { business: "200", accounts: [accountId] });
    return it;
  };
  const status = async (tenantId: string) => (await admin.from("tenant_integrations").select("id, tenant_id, status, last_error, connected_at, receiving_since").eq("tenant_id", tenantId).single()).data!;
  const msgCount = async (tenantId: string, mid: string) => (await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("external_id", mid)).count;
  const contactRows = async (tenantId: string, igsid: string) => ({
    threads: (await admin.from("inbox_threads").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("contact_external_id", igsid)).count,
    customers: (await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("external_id", igsid)).count,
  });

  beforeAll(async () => {
    const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
    [tE, tF, tG, tH, tK, tP, tQ, tS] = await Promise.all(["ig-e", "ig-f", "ig-g", "ig-h", "ig-k", "ig-p", "ig-q", "ig-s"].map(mk));
    await admin.from("tenant_entitlements").insert([tE, tF, tG, tH, tK, tP, tQ, tS].map((t) => ({ tenant_id: t, module_key: "crm", expires_on: taipeiDate(365) })));
    await conn(tF, IG_X, "EAAtokenFFFF");
    await conn(tG, IG_Y, "EAAtokenGGGG");
    await conn(tH, IG_Z, "EAAtokenHHHH");
    await conn(tP, IG_W, "EAAtokenPPPP");
  });

  it("沒有快取：每一批私訊寫入前都重新向 Meta 確認授權", async () => {
    calls.length = 0;
    for (const i of [1, 2, 3]) {
      const r = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), uniq(`mid_batch_${i}`), "你好", now()), { fetcher: liveMeta() });
      expect(r.saved).toBe(1);
      expect(verifyCalls("EAAtokenFFFF")).toBe(i);
    }
  });

  it("Meta 暫時故障：照時間表重試（1、5、15 分鐘…），期間不寫進任何一家、不停掉連線；恢復後補存", async () => {
    grants.set("EAAtokenFFFF", "down");
    const mid = uniq("mid_transient");
    const r = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), mid, "嗨", now()), { fetcher: liveMeta() });
    expect(r).toMatchObject({ saved: 0, pending: 1, discarded: 0 });
    expect(await msgCount(tF, mid)).toBe(0);
    expect((await status(tF)).status).toBe("connected");
    const wait1 = new Date((await queueRow(mid))!.next_attempt_at).getTime() - now();
    expect(wait1).toBeGreaterThan(50_000);
    expect(wait1).toBeLessThan(70_000);
    // 還沒到重試時間：不會被拿出來
    expect(await processQueue(admin, { fetcher: liveMeta(), accounts: [IG_X] })).toMatchObject({ saved: 0, pending: 0 });
    // 第二次還是失敗 → 5 分鐘後
    await due(mid);
    await processQueue(admin, { fetcher: liveMeta(), accounts: [IG_X] });
    const row = (await queueRow(mid))!;
    expect(row.attempts).toBe(2);
    expect(new Date(row.next_attempt_at).getTime() - now()).toBeGreaterThan(4 * 60_000);
    // 恢復
    grants.set("EAAtokenFFFF", { business: "200", accounts: [IG_X] });
    await due(mid);
    expect(await processQueue(admin, { fetcher: liveMeta(), accounts: [IG_X] })).toMatchObject({ saved: 1, pending: 0 });
    expect(await msgCount(tF, mid)).toBe(1);
  });

  it(`一直確認不了（重試 ${MAX_ATTEMPTS} 次或放超過 3 天）：放棄這幾則、不寫進任何一家，並在商家的串接狀態提醒去 IG 查看`, async () => {
    grants.set("EAAtokenFFFF", "down");
    const [m1, m2] = [uniq("mid_lost_attempts"), uniq("mid_lost_age")];
    await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), m1, "一", now()), { fetcher: liveMeta() });
    await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), m2, "二", now()), { fetcher: liveMeta() });
    await due(m1, { attempts: MAX_ATTEMPTS - 1 });
    await due(m2, { received_at: new Date(now() - 4 * 86400_000).toISOString() });
    const r = await processQueue(admin, { fetcher: liveMeta(), accounts: [IG_X] });
    expect(r).toMatchObject({ saved: 0, discarded: 2, pending: 0 });
    expect([await queueRow(m1), await queueRow(m2)]).toEqual([null, null]);
    expect([await msgCount(tF, m1), await msgCount(tF, m2)]).toEqual([0, 0]);
    const st = await status(tF);
    expect(st.status).toBe("connected");
    expect(st.last_error).toContain("2 則 IG 私訊");
    grants.set("EAAtokenFFFF", { business: "200", accounts: [IG_X] });
  });

  it("商家撤銷授權（Meta 說權杖無效）：這則不存、停止接收、權杖刪掉，之後的私訊也不收", async () => {
    grants.set("EAAtokenFFFF", "revoked");
    const mid = uniq("mid_revoked");
    const r = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), mid, "還在嗎", now()), { fetcher: liveMeta() });
    expect(r).toMatchObject({ saved: 0, discarded: 1, revoked: 1 });
    expect(await msgCount(tF, mid)).toBe(0);
    const st = await status(tF);
    expect(st.status).toBe("expired");
    expect(st.last_error).toContain("已停止接收");
    expect(await getToken(admin, st as unknown as Integration)).toBeNull();
    calls.length = 0;
    const later = uniq("mid_later");
    const r2 = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), later, "哈囉", now()), { fetcher: liveMeta() });
    expect(r2).toMatchObject({ saved: 0, discarded: 1 });
    expect(calls).toHaveLength(0);   // 已失效的連線連 Meta 都不問
    expect(await queueRow(later)).toBeNull();
    // 之前收到的對話保留
    expect(await msgCount(tF, uniq("mid_batch_1"))).toBe(1);
  });

  it("授權清單裡已經沒有這個 IG（帳號轉到別的商業資產組合）：停止接收", async () => {
    grants.set("EAAtokenHHHH", { business: "200", accounts: [uniq("some_other_ig")] });
    const r = await processInstagramWebhook(admin, dm(IG_Z, uniq("igsid_z1"), uniq("mid_moved"), "嗨", now()), { fetcher: liveMeta() });
    expect(r).toMatchObject({ saved: 0, discarded: 1, revoked: 1 });
    expect((await status(tH)).status).toBe("expired");
  });

  it("IG 轉給新商家：原商家權限已不在 → 原商家自動停止，之後私訊只進新商家", async () => {
    // 轉移前 G 收到一則（之後用來測重送）
    const before = uniq("mid_g_before");
    expect((await processInstagramWebhook(admin, dm(IG_Y, uniq("igsid_y_old"), before, "舊店你好", now()), { fetcher: liveMeta() })).saved).toBe(1);
    // 原商家 G 的權杖已經看不到 IG_Y
    grants.set("EAAtokenGGGG", { business: "200", accounts: [] });
    const released = await assertAvailable(admin, tE, IG_Y, liveMeta());
    expect(released.map((x) => x.tenant_id)).toEqual([tG]);
    const g = await status(tG);
    expect(g.status).toBe("disconnected");
    expect(await getToken(admin, g as unknown as Integration)).toBeNull();
    await conn(tE, IG_Y, "EAAtokenEEEE");
    const mid = uniq("mid_after_transfer");
    const r = await processInstagramWebhook(admin, dm(IG_Y, uniq("igsid_y1"), mid, "新店你好", now()), { fetcher: liveMeta() });
    expect(r.saved).toBe(1);
    expect(await msgCount(tE, mid)).toBe(1);
    expect(await msgCount(tG, mid)).toBe(0);
  });

  it("IG 轉移後：原商家時期的延遲或重送私訊（看原始發送時間）不進新商家，也不幫新商家建客戶", async () => {
    const since = new Date((await status(tE)).receiving_since).getTime();
    // 1) Meta 重送轉移前 G 已收過的那一則（原始時間不變）
    const resend = await processInstagramWebhook(admin, dm(IG_Y, uniq("igsid_y_old"), uniq("mid_g_before"), "舊店你好", since - 2000), { fetcher: liveMeta() });
    expect(resend).toMatchObject({ saved: 0, tooOld: 1, pending: 0 });
    expect(await msgCount(tE, uniq("mid_g_before"))).toBe(0);
    expect(await msgCount(tG, uniq("mid_g_before"))).toBe(1);   // 原商家原本就有的那一則不動
    expect(await contactRows(tE, uniq("igsid_y_old"))).toEqual({ threads: 0, customers: 0 });
    // 2) 同一批混著：轉移前發送的延遲訊息（新的人、原商家的回聲）＋ 轉移後才發送的
    const [oldIn, oldEcho, fresh] = [uniq("mid_late_in"), uniq("mid_late_echo"), uniq("mid_fresh_in")];
    const mixed = { object: "instagram", entry: [{ id: IG_Y, time: now(), messaging: [
      { sender: { id: uniq("igsid_late") }, recipient: { id: IG_Y }, timestamp: since - 60_000, message: { mid: oldIn, text: "轉移前傳給舊店的" } },
      { sender: { id: IG_Y }, recipient: { id: uniq("igsid_late") }, timestamp: since - 30_000, message: { mid: oldEcho, text: "舊店的回覆", is_echo: true } },
      { sender: { id: uniq("igsid_new") }, recipient: { id: IG_Y }, timestamp: now(), message: { mid: fresh, text: "轉移後傳給新店的" } },
    ] }] };
    const r = await processInstagramWebhook(admin, mixed, { fetcher: liveMeta() });
    expect(r).toMatchObject({ events: 3, saved: 1, tooOld: 2, pending: 0 });
    expect([await msgCount(tE, oldIn), await msgCount(tE, oldEcho), await msgCount(tE, fresh)]).toEqual([0, 0, 1]);
    expect([await msgCount(tG, oldIn), await msgCount(tG, oldEcho), await msgCount(tG, fresh)]).toEqual([0, 0, 0]);
    expect(await contactRows(tE, uniq("igsid_late"))).toEqual({ threads: 0, customers: 0 });
    expect(await contactRows(tE, uniq("igsid_new"))).toEqual({ threads: 1, customers: 0 });
    expect(await contactRows(tG, uniq("igsid_new"))).toEqual({ threads: 0, customers: 0 });
  });

  it("IG 轉移後收到缺少發送時間的私訊：不拿通知時間代替，不進新商家也不進原商家、不建客戶，只提醒新商家去 IG 查看", async () => {
    const [noTs, fresh, who] = [uniq("mid_transfer_no_ts"), uniq("mid_transfer_ok"), uniq("igsid_transfer_no_ts")];
    const payload = { object: "instagram", entry: [{ id: IG_Y, time: now(), messaging: [
      { sender: { id: who }, recipient: { id: IG_Y }, message: { mid: noTs, text: "可能是轉移前傳給舊店的" } },
      { sender: { id: uniq("igsid_transfer_ok") }, recipient: { id: IG_Y }, timestamp: now(), message: { mid: fresh, text: "正常私訊" } },
    ] }] };
    const r = await processInstagramWebhook(admin, payload, { fetcher: liveMeta() });
    expect(r).toMatchObject({ events: 1, untimed: 1, saved: 1, tooOld: 0, pending: 0 });
    expect([await msgCount(tE, noTs), await msgCount(tG, noTs)]).toEqual([0, 0]);
    expect([await contactRows(tE, who), await contactRows(tG, who)]).toEqual([{ threads: 0, customers: 0 }, { threads: 0, customers: 0 }]);
    expect(await queueRow(noTs)).toBeNull();
    expect(await msgCount(tE, fresh)).toBe(1);
    const e = await status(tE);
    expect(e.status).toBe("connected");
    expect(e.last_error).toContain("缺少原始發送時間");
    expect((await status(tG)).last_error).not.toContain("缺少原始發送時間");   // 原商家（已中斷）不會收到任何提醒
  });

  it("資料庫這一層也擋：待處理區不收沒有發送時間的列；寫入函式遇到沒有發送時間的私訊不存、不建客戶（不需要新的 SQL）", async () => {
    const q = await admin.from("ig_webhook_queue").insert({ account_id: IG_Y, mid: uniq("mid_db_no_ts"), contact_id: "x", direction: "in", body: "", sent_at: null });
    expect(q.error).toBeTruthy();
    const e = await status(tE);
    const who = uniq("igsid_db_no_ts");
    const r = await admin.rpc("ig_ingest_events", { p_integration: e.id, p_tenant: tE, p_connected_at: e.connected_at, p_events: [
      { contact: who, mid: uniq("mid_db_no_ts_1"), direction: "in", body: "x" },
      { contact: who, mid: uniq("mid_db_no_ts_2"), direction: "in", body: "x", sent_at: null },
    ] });
    expect(r.data).toEqual({ added: 0, too_old: 0 });
    expect(await contactRows(tE, who)).toEqual({ threads: 0, customers: 0 });
  });

  it("確認授權之後、寫入之前剛好發生轉移：這批不寫進原商家，放回待處理區重新判斷，轉移前發送的也不進新商家", async () => {
    const tokenP = "EAAtokenPPPP", tokenQ = "EAAtokenQQQQ";
    const { data: linkP } = await admin.from("tenant_integrations").select("id, tenant_id").eq("tenant_id", tP).single();
    let moved = false;
    // Meta 回答「P 的授權還在」的同時，Q 在 BOS 完成轉移（P 停止、Q 接上）
    const racing = liveMeta(async (_u, token) => {
      if (token !== tokenP || moved) return;
      moved = true;
      await stopReceiving(admin, linkP!, "disconnected", "此 IG 帳號已由其他商家重新授權");
      await conn(tQ, IG_W, tokenQ);
    });
    const [mid, contact] = [uniq("mid_race_transfer"), uniq("igsid_race_transfer")];
    const r = await processInstagramWebhook(admin, dm(IG_W, contact, mid, "剛好轉移時傳的", now() - 1000), { fetcher: racing });
    expect(moved).toBe(true);
    expect(r).toMatchObject({ saved: 0, rerouted: 1, pending: 1 });
    expect([await msgCount(tP, mid), await msgCount(tQ, mid)]).toEqual([0, 0]);
    expect(await contactRows(tP, contact)).toEqual({ threads: 0, customers: 0 });
    expect(await queueRow(mid)).not.toBeNull();
    // 下一輪：歸給現在連著的 Q 判斷 → 發送時間早於 Q 開始接收 → 不收
    const r2 = await processQueue(admin, { fetcher: liveMeta(), accounts: [IG_W] });
    expect(r2).toMatchObject({ saved: 0, tooOld: 1, pending: 0 });
    expect(verifyCalls(tokenQ)).toBeGreaterThan(0);
    expect(await queueRow(mid)).toBeNull();
    expect([await msgCount(tP, mid), await msgCount(tQ, mid)]).toEqual([0, 0]);
    expect([await contactRows(tP, contact), await contactRows(tQ, contact)]).toEqual([{ threads: 0, customers: 0 }, { threads: 0, customers: 0 }]);
    // 之後的私訊只進 Q
    const after = uniq("mid_after_race");
    expect((await processInstagramWebhook(admin, dm(IG_W, contact, after, "新店你好", now()), { fetcher: liveMeta() })).saved).toBe(1);
    expect([await msgCount(tP, after), await msgCount(tQ, after)]).toEqual([0, 1]);
    // 直接拿舊的連結時間呼叫寫入函式也會被擋
    const { data: oldP } = await admin.from("tenant_integrations").select("id, connected_at").eq("tenant_id", tP).single();
    const forged = await admin.rpc("ig_ingest_events", { p_integration: oldP!.id, p_tenant: tP, p_connected_at: oldP!.connected_at, p_events: [{ contact, mid: uniq("mid_forged_p"), direction: "in", body: "x", sent_at: new Date().toISOString() }] });
    expect(forged.data).toEqual({ stale: true });
    expect(await msgCount(tP, uniq("mid_forged_p"))).toBe(0);
  });

  it("同一家重新授權同一個 IG：接收起點不變（不漏訊）；中斷後再連：從重新連結的時間開始", async () => {
    await conn(tS, IG_S, "EAAtokenSSSS");
    const s1 = await status(tS);
    await new Promise((r) => setTimeout(r, 30));
    await conn(tS, IG_S, "EAAtokenSSS2");
    const s2 = await status(tS);
    expect(s2.receiving_since).toBe(s1.receiving_since);
    expect(s2.connected_at).not.toBe(s1.connected_at);
    // 重新授權前已確認、還沒寫入的那批（帶舊的連結時間）→ 擋下，下一輪用新的連結重新處理
    const stale = await admin.rpc("ig_ingest_events", { p_integration: s1.id, p_tenant: tS, p_connected_at: s1.connected_at, p_events: [] });
    expect(stale.data).toEqual({ stale: true });
    await admin.from("tenant_integrations").update({ status: "disconnected" }).eq("tenant_id", tS);
    await new Promise((r) => setTimeout(r, 30));
    await conn(tS, IG_S, "EAAtokenSSS3");
    const s3 = await status(tS);
    expect(new Date(s3.receiving_since).getTime()).toBeGreaterThan(new Date(s1.receiving_since).getTime());
  });

  it("原商家仍有權限 → 拒絕新商家，原商家不受影響；連不到 Meta 也不會停掉原商家", async () => {
    await conn(tK, uniq("ig_k_own"), "EAAtokenKKKK");
    await admin.from("tenant_integrations").update({ status: "disconnected" }).eq("tenant_id", tK);
    // E 現在連著 IG_Y；K（已中斷）想接 IG_Y
    await expect(assertAvailable(admin, tK, IG_Y, liveMeta())).rejects.toBeInstanceOf(AccountTakenError);
    grants.set("EAAtokenEEEE", "down");
    await expect(assertAvailable(admin, tK, IG_Y, liveMeta())).rejects.toThrow();
    expect((await status(tE)).status).toBe("connected");
    grants.set("EAAtokenEEEE", { business: "200", accounts: [IG_Y] });
  });
});

describe("每日檢查與中斷", () => {
  it("統一登入檢查資產，資料存取快到期提醒，失效就停止重試", async () => {
    const soon = new Date(Date.now() + 5 * 86400_000).toISOString();
    await admin.from("tenant_integrations").update({ data_access_expires_at: soon }).eq("tenant_id", tA);
    const r = await dailyCheck(admin, fakeMeta([
      { match: (u) => u.pathname.endsWith("/me"), body: { client_business_id: "100" } },
      { match: (u) => u.pathname.endsWith("/me/assigned_instagram_accounts"), body: { data: [{ id: IG_A }] } },
    ]));
    expect(r.checked).toBeGreaterThanOrEqual(3);
    const { data: a } = await admin.from("tenant_integrations").select("status, last_error, page_id").eq("tenant_id", tA).single();
    expect(a).toMatchObject({ status: "connected", page_id: null });
    expect(a!.last_error).toContain("資料存取權限");
    const { data: b } = await admin.from("tenant_integrations").select("status").eq("tenant_id", tB).single();
    expect(b!.status).toBe("expired");
    await dailyCheck(admin, fakeMeta([{ match: () => true, status: 400, body: { error: { code: 190 } } }]));
    const { data: expired } = await admin.from("tenant_integrations").select("status").eq("tenant_id", tA).single();
    expect(expired!.status).toBe("expired");
  });

  it("中斷連結：權杖刪掉、不再收訊息，對話與客戶保留", async () => {
    // 上一項把 A 標成失效（權杖已刪）；先重新授權同一個 IG，再測中斷
    await saveConnection(admin, { tenantId: tA, userId: uA, provider: "instagram", accountId: IG_A, accountName: "shop_a", businessId: "100", configId: "cfg_test", token: "EAAtokenAAAA1111", tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: [] });
    calls.length = 0;
    await disconnect(admin, tA, "instagram", fakeMeta([{ match: (_u, m) => m === "DELETE", body: { success: true } }]));
    const { data } = await admin.from("tenant_integrations").select("id, tenant_id, status").eq("tenant_id", tA).single();
    expect(calls[0]).toEqual({ method: "DELETE", url: `https://graph.facebook.com/v27.0/${IG_A}/subscribed_apps` });
    expect(data!.status).toBe("disconnected");
    expect(await getToken(admin, data!)).toBeNull();
    const r = await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_1"), uniq("mid_after"), "還在嗎", now()), { fetcher: liveMeta() });
    expect(r).toMatchObject({ saved: 0, discarded: 1 });
    const { count } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA);
    expect(count).toBeGreaterThan(0);
  });
});

describe("加密金鑰格式", () => {
  it("base64、16 進位、長亂碼都能用；太短拒絕", () => {
    const b64 = randomBytes(32).toString("base64"), hex = randomBytes(32).toString("hex"), phrase = "Abc123xyz789QwertyUiop456Zxcv0987Lk";
    for (const k of [b64, hex, phrase]) expect(decryptSecret(encryptSecret("tok", k), k)).toBe("tok");
    expect(() => decryptSecret(encryptSecret("tok", phrase), phrase + "x")).toThrow();
    expect(() => encryptSecret("tok", "short")).toThrow();
  });
});

describe("收回訊息", () => {
  const unsend = (account: string, from: string, mid: string, byShop = false) => ({
    object: "instagram",
    entry: [{ id: account, time: now(), messaging: [{ sender: { id: byShop ? account : from }, recipient: { id: byShop ? from : account }, timestamp: now(), message: { mid, is_deleted: true } }] }],
  });
  let tR: string;
  const IG_R = IG_A + "9", run = (p: unknown) => processInstagramWebhook(admin, p, { fetcher: liveMeta() });
  const thread = async (c: string) => (await admin.from("inbox_threads").select("id, last_preview, last_direction, last_message_at, last_in_at, message_count").eq("tenant_id", tR).eq("contact_external_id", uniq(c)).maybeSingle()).data;
  const message = async (mid: string, t = tR) => (await admin.from("inbox_messages").select("body, deleted_at, direction").eq("tenant_id", t).eq("external_id", uniq(mid)).maybeSingle()).data;

  beforeAll(async () => {
    tR = (await admin.from("tenants").insert({ name: "ig-r", slug: uniq("ig-r"), industry_key: "marketing_social" }).select("id").single()).data!.id;
    await admin.from("tenant_entitlements").insert({ tenant_id: tR, module_key: "crm", expires_on: taipeiDate(365) });
    await saveConnection(admin, { userId: uA, provider: "instagram", tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: [], tenantId: tR, accountId: IG_R, accountName: "shop_r", businessId: "100", configId: "cfg_test", token: "EAAtokenRRRR9999" });
    grants.set("EAAtokenRRRR9999", { business: "100", accounts: [IG_R] });
  });

  it("客人收回最後一則 → 內容刪掉、列表改顯示前一則、不算在等回覆；重送原訊息或收回都不會寫回來", async () => {
    const first = dm(IG_R, uniq("un1"), uniq("un1_out"), "您好", now(), true), secret = dm(IG_R, uniq("un1"), uniq("un1_in"), "打錯的內容", now() + 1000);
    await run(first); await run(secret);
    expect(await thread("un1")).toMatchObject({ last_preview: "打錯的內容", last_direction: "in" });
    expect((await run(unsend(IG_R, uniq("un1"), uniq("un1_in")))).recalled).toBe(1);
    expect(await message("un1_in")).toMatchObject({ body: "", direction: "in", deleted_at: expect.any(String) });
    expect(await thread("un1")).toMatchObject({ last_preview: "您好", last_direction: "out", last_in_at: null, message_count: 2 });
    expect((await run(secret)).saved).toBe(0);
    expect((await run(unsend(IG_R, uniq("un1"), uniq("un1_in")))).recalled).toBe(0);
    expect((await message("un1_in"))!.body).toBe("");
  });

  it("商家自己收回也一樣；整串都收回時保留時間，預覽與方向清空", async () => {
    await run(dm(IG_R, uniq("un2"), uniq("un2_out"), "報價錯了", now(), true));
    await run(unsend(IG_R, uniq("un2"), uniq("un2_out"), true));
    expect(await message("un2_out")).toMatchObject({ body: "", direction: "out" });
    expect(await thread("un2")).toMatchObject({ last_preview: "", last_direction: null, last_message_at: expect.any(String), message_count: 1 });
  });

  it("收回比原訊息早到、或原訊息還在待處理區 → 內容不會存進來", async () => {
    await run(unsend(IG_R, uniq("un3"), uniq("un3_in")));
    expect((await run(dm(IG_R, uniq("un3"), uniq("un3_in"), "晚到的原文", now()))).saved).toBe(0);
    expect(await thread("un3")).toBeNull();
    grants.set("EAAtokenRRRR9999", "down");
    await run(dm(IG_R, uniq("un3"), uniq("un3_wait"), "等待中的原文", now()));
    expect(await queueRow(uniq("un3_wait"))).toBeTruthy();
    grants.set("EAAtokenRRRR9999", { business: "100", accounts: [IG_R] });
    await run(unsend(IG_R, uniq("un3"), uniq("un3_wait")));
    expect(await queueRow(uniq("un3_wait"))).toBeNull();
    expect(await message("un3_wait")).toBeNull();
  });

  it("處理到一半（已取出、向 Meta 確認中）剛好收回 → 也不會存進來", async () => {
    const r = await processInstagramWebhook(admin, dm(IG_R, uniq("un4"), uniq("un4_in"), "處理中的原文", now()), {
      fetcher: liveMeta(async () => { await admin.rpc("ig_recall_message", { p_account: IG_R, p_contact: uniq("un4"), p_mid: uniq("un4_in") }); }),
    });
    expect(r.saved).toBe(0);
    expect(await message("un4_in")).toBeNull();
  });

  it("聯絡人不符不會動到別人的訊息；登入者不能呼叫收回、看不到收回紀錄", async () => {
    await run(dm(IG_R, uniq("un5"), uniq("un5_in"), "保留", now()));
    expect((await run(unsend(IG_R, uniq("someone_else"), uniq("un5_in")))).recalled).toBe(0);
    expect((await message("un5_in"))!.body).toBe("保留");
    expect((await ownerA.rpc("ig_recall_message", { p_account: IG_R, p_contact: uniq("un5"), p_mid: uniq("un5_in") })).error).toBeTruthy();
    expect((await ownerA.from("ig_recalled_messages").select("mid")).data ?? []).toEqual([]);
  });
});
