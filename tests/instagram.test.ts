/**
 * 商家自己的 Instagram 私訊（統一登入＋Webhook）：簽章、解析、加密、跨商家隔離、去重、未回覆追蹤、每日檢查。
 * 不連真的 Meta：用假的回應模擬。訊息內容全是假的。
 */
import { createHmac, randomBytes } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

process.env.INTEGRATION_ENCRYPTION_KEY = randomBytes(32).toString("base64");
process.env.META_APP_ID = "app_test";
process.env.META_APP_SECRET = "secret_test";
process.env.META_LOGIN_CONFIG_ID = "cfg_test";
process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN = "verify_test_token";

import { decryptSecret, encryptSecret, redact } from "@/lib/integrations/crypto";
import { parseInstagramPayload, processInstagramWebhook, verifySignature } from "@/lib/integrations/ig-webhook";
import { AccountTakenError, DifferentAccountError, assertAvailable, dailyCheck, disconnect, getToken, saveConnection, type Integration } from "@/lib/integrations/store";
import { igAuthorizeUrl, type IgFetch } from "@/lib/integrations/instagram";
import { GET as webhookGet, POST as webhookPost } from "@/app/api/instagram/webhook/route";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, tC: string, uA: string;
const IG_A = Date.now().toString(), IG_B = IG_A + "1", IG_C = IG_A + "2";

const calls: { url: string; method: string }[] = [];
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
const profileRoute = { match: (u: URL) => u.searchParams.get("fields") === "name,username", body: { name: "陳小美", username: "mei_test" } };
const dm = (account: string, from: string, mid: string, text: string, ts: number, echo = false) => ({
  object: "instagram",
  entry: [{ id: account, time: ts, messaging: [{ sender: { id: echo ? account : from }, recipient: { id: echo ? from : account }, timestamp: ts, message: { mid, text, ...(echo ? { is_echo: true } : {}) } }] }],
});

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
    expect(parseInstagramPayload({ object: "page", entry: [{ id: "acc", messaging: [{ sender: { id: "x" }, message: { mid: "z", text: "hi" } }] }] })).toEqual([]);
  });
});

describe("Webhook 寫入與跨商家隔離", () => {
  it("客人傳私訊 → 只進那一家：建立對話、自動建立客戶（含 IG 管道帳號）、標成客人在等回覆", async () => {
    calls.length = 0;
    const r = await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_1"), uniq("mid_a1"), "想問方案", 1765500000000), { fetcher: fakeMeta([profileRoute]) });
    expect(r).toMatchObject({ events: 1, saved: 1, ignored: 0, tenants: 1 });
    expect(calls.every((c) => c.method === "GET")).toBe(true);   // 沒有任何送出動作
    const { data: th } = await admin.from("inbox_threads").select("tenant_id, contact_name, last_direction, customer_id").eq("platform", "instagram").eq("contact_external_id", uniq("igsid_1"));
    expect(th).toHaveLength(1);
    expect(th![0]).toMatchObject({ tenant_id: tA, contact_name: "陳小美", last_direction: "in" });
    expect(th![0].customer_id).toBeTruthy();
    const { data: c } = await admin.from("customers").select("tenant_id, name, source").eq("id", th![0].customer_id!).single();
    expect(c).toMatchObject({ tenant_id: tA, name: "陳小美", source: "IG 私訊" });
    const { data: idt } = await admin.from("customer_identities").select("external_id, display_name").eq("customer_id", th![0].customer_id!);
    expect(idt).toEqual([{ external_id: uniq("igsid_1"), display_name: "mei_test" }]);
  });

  it("Meta 重送同一則、同時送兩次：訊息與客戶都不重複", async () => {
    const p = dm(IG_A, uniq("igsid_1"), uniq("mid_a1"), "想問方案", 1765500000000);
    const rs = await Promise.all([processInstagramWebhook(admin, p, { fetcher: fakeMeta([profileRoute]) }), processInstagramWebhook(admin, p, { fetcher: fakeMeta([profileRoute]) })]);
    expect(rs.reduce((n, r) => n + r.saved, 0)).toBe(0);
    const { count: msgs } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("mid_a1"));
    expect(msgs).toBe(1);
    const { count: cust } = await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("channel", "instagram").eq("external_id", uniq("igsid_1"));
    expect(cust).toBe(1);
    // 新的人兩則通知同時到：只會建一位客戶
    await Promise.all([1, 2, 3].map((i) => processInstagramWebhook(admin, dm(IG_A, uniq("igsid_race"), uniq(`mid_race_${i}`), "嗨", 1765500000000 + i), { fetcher: fakeMeta([profileRoute]) })));
    const { count: race } = await admin.from("customer_identities").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("igsid_race"));
    expect(race).toBe(1);
  });

  it("商家在 IG App 回覆（回聲）→ 記成我們傳的，不再算客人在等回覆", async () => {
    await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_1"), uniq("mid_a2"), "您好，報價如下", 1765500060000, true), { fetcher: fakeMeta([profileRoute]) });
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

  it("B 的帳號收到的訊息只進 B；沒人連著的帳號、沒開通客戶的商家都不存", async () => {
    const rb = await processInstagramWebhook(admin, dm(IG_B, uniq("igsid_1"), uniq("mid_b1"), "B 店你好", 1765500000000), { fetcher: fakeMeta([profileRoute]) });
    expect(rb.saved).toBe(1);
    const { data } = await admin.from("inbox_threads").select("tenant_id").eq("contact_external_id", uniq("igsid_1")).order("tenant_id");
    expect(data!.map((d) => d.tenant_id).sort()).toEqual([tA, tB].sort());   // 同一個客人在兩家各自一串，不混
    const ru = await processInstagramWebhook(admin, dm("ig_nobody", uniq("igsid_x"), uniq("mid_x"), "hi", 1765500000000), { fetcher: fakeMeta([]) });
    expect(ru).toMatchObject({ saved: 0, ignored: 1 });
    const rc = await processInstagramWebhook(admin, dm(IG_C, uniq("igsid_c"), uniq("mid_c"), "hi", 1765500000000), { fetcher: fakeMeta([]) });
    expect(rc).toMatchObject({ saved: 0, ignored: 1 });
  });

  it("權杖：登入者（含老闆）讀不到權杖表；員工讀不到串接狀態；登入者不能自己建客戶函式", async () => {
    const s = await ownerA.from("tenant_integration_secrets").select("*");
    expect(s.data ?? []).toEqual([]);
    const st = await staffA.from("tenant_integrations").select("id").eq("tenant_id", tA);
    expect(st.data).toEqual([]);
    const ow = await ownerA.from("tenant_integrations").select("account_name, token_last4").eq("tenant_id", tA);
    expect(ow.data).toEqual([{ account_name: "shop_a", token_last4: "1111" }]);
    const fn = await ownerA.rpc("ig_ensure_customer", { p_tenant: tA, p_igsid: "x", p_name: "x", p_username: "" });
    expect(fn.error).toBeTruthy();
    const { data: raw } = await admin.from("tenant_integration_secrets").select("token_cipher").eq("tenant_id", tA).single();
    expect(raw!.token_cipher).not.toContain("EAAtokenAAAA");
  });

  it("同一個 IG 帳號不能同時接在兩家；已連結的商家要先中斷才能換別的 IG", async () => {
    const tD = (await admin.from("tenants").insert({ name: "ig-d", slug: uniq("ig-d"), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
    const grab = (tenantId: string) => saveConnection(admin, { tenantId, userId: uA, provider: "instagram", accountId: IG_A, accountName: "shop_a", businessId: "100", configId: "cfg_test", token: "EAAx0000", tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: [] });
    // 還沒連結的 D 想接 A 正在用的 IG → 拒絕（資料庫唯一索引擋下）
    await expect(grab(tD)).rejects.toBeInstanceOf(AccountTakenError);
    // A 的授權向 Meta 確認仍有效 → 拒絕
    await expect(assertAvailable(admin, tD, IG_A, fakeMeta([
      { match: (u) => u.pathname.endsWith("/me"), body: { client_business_id: "100" } },
      { match: (u) => u.pathname.endsWith("/me/assigned_instagram_accounts"), body: { data: [{ id: IG_A }] } },
    ]))).rejects.toBeInstanceOf(AccountTakenError);
    // 已經連著自己 IG 的 B 想換成別的 IG → 要先中斷
    await expect(grab(tB)).rejects.toBeInstanceOf(DifferentAccountError);
    const { data } = await admin.from("tenant_integrations").select("tenant_id").eq("account_id", IG_A).neq("status", "disconnected");
    expect(data).toEqual([{ tenant_id: tA }]);
  });
});

describe("Webhook 網址", () => {
  it("Meta 驗證：驗證字串對才回 challenge", async () => {
    const ok = await webhookGet(new Request("https://x.test/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=verify_test_token&hub.challenge=12345"));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("12345");
    const bad = await webhookGet(new Request("https://x.test/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=12345"));
    expect(bad.status).toBe(403);
  });

  it("簽章不對的通知一律 401、不寫入；簽章對的寫入", async () => {
    const body = JSON.stringify(dm(IG_A, uniq("igsid_sig"), uniq("mid_sig"), "簽章測試", 1765500000000));
    const bad = await webhookPost(new Request("https://x.test/api/instagram/webhook", { method: "POST", body, headers: { "x-hub-signature-256": "sha256=" + "0".repeat(64) } }));
    expect(bad.status).toBe(401);
    const { count: none } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("external_id", uniq("mid_sig"));
    expect(none).toBe(0);
    const sig = "sha256=" + createHmac("sha256", "secret_test").update(body).digest("hex");
    const good = await webhookPost(new Request("https://x.test/api/instagram/webhook", { method: "POST", body, headers: { "x-hub-signature-256": sig } }));
    expect(good.status).toBe(200);
    const { count: one } = await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("external_id", uniq("mid_sig"));
    expect(one).toBe(1);
  });
});

describe("撤銷授權與 IG 轉移：新私訊不會再存進原商家", () => {
  let tE: string, tF: string, tG: string, tH: string, tK: string;
  const IG_X = uniq("ig_x"), IG_Y = uniq("ig_y"), IG_Z = uniq("ig_z");
  const conn = (tenantId: string, accountId: string, token: string) => saveConnection(admin, {
    tenantId, userId: uA, provider: "instagram", accountId, accountName: accountId, businessId: "200", configId: "cfg_test",
    token, tokenExpiresAt: null, dataAccessExpiresAt: null, scopes: ["instagram_basic", "instagram_manage_messages"],
  });
  const age = (tenantId: string, minutes: number) => admin.from("tenant_integrations").update({ last_refresh_at: new Date(Date.now() - minutes * 60_000).toISOString() }).eq("tenant_id", tenantId);
  const status = async (tenantId: string) => (await admin.from("tenant_integrations").select("id, tenant_id, status, last_error").eq("tenant_id", tenantId).single()).data!;
  const msgCount = async (tenantId: string, mid: string) => (await admin.from("inbox_messages").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("external_id", mid)).count;
  const meRoute = { match: (u: URL) => u.pathname.endsWith("/me"), body: { client_business_id: "200" } };
  const assigned = (ids: string[]) => ({ match: (u: URL) => u.pathname.endsWith("/me/assigned_instagram_accounts"), body: { data: ids.map((id) => ({ id })) } });

  beforeAll(async () => {
    const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
    [tE, tF, tG, tH, tK] = await Promise.all(["ig-e", "ig-f", "ig-g", "ig-h", "ig-k"].map(mk));
    await admin.from("tenant_entitlements").insert([tE, tF, tG, tH, tK].map((t) => ({ tenant_id: t, module_key: "crm", expires_on: taipeiDate(365) })));
    await conn(tF, IG_X, "EAAtokenFFFF");
    await conn(tG, IG_Y, "EAAtokenGGGG");
    await conn(tH, IG_Z, "EAAtokenHHHH");
  });

  it("5 分鐘內確認過授權：直接收，不再問 Meta", async () => {
    calls.length = 0;
    const mid = uniq("mid_fresh");
    const r = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), mid, "你好", 1765500000000), { fetcher: fakeMeta([profileRoute]) });
    expect(r.saved).toBe(1);
    expect(calls.some((c) => c.url.includes("assigned_instagram_accounts"))).toBe(false);
  });

  it("超過 5 分鐘：先向 Meta 確認授權還在才收", async () => {
    await age(tF, 10);
    calls.length = 0;
    const mid = uniq("mid_recheck");
    const r = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), mid, "在嗎", 1765500001000), { fetcher: fakeMeta([meRoute, assigned([IG_X]), profileRoute]) });
    expect(r.saved).toBe(1);
    expect(calls.some((c) => c.url.includes("assigned_instagram_accounts"))).toBe(true);
    expect((await status(tF)).status).toBe("connected");
  });

  it("連不到 Meta：這則先不存、也不停掉，丟錯讓 Meta 稍後重送", async () => {
    await age(tF, 10);
    const mid = uniq("mid_transient");
    await expect(processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), mid, "嗨", 1765500002000), { fetcher: fakeMeta([{ match: () => true, status: 500, body: { error: { code: 2, message: "temporarily unavailable" } } }]) })).rejects.toThrow();
    expect(await msgCount(tF, mid)).toBe(0);
    expect((await status(tF)).status).toBe("connected");
  });

  it("商家撤銷授權（Meta 說權杖無效）：這則不存、停止接收、權杖刪掉，之後的私訊也不收", async () => {
    await age(tF, 10);
    const mid = uniq("mid_revoked");
    const r = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), mid, "還在嗎", 1765500003000), { fetcher: fakeMeta([{ match: () => true, status: 400, body: { error: { code: 190, message: "Error validating access token: The user has not authorized application." } } }]) });
    expect(r).toMatchObject({ saved: 0, ignored: 1 });
    expect(await msgCount(tF, mid)).toBe(0);
    const st = await status(tF);
    expect(st.status).toBe("expired");
    expect(st.last_error).toContain("已停止接收");
    expect(await getToken(admin, st as unknown as Integration)).toBeNull();
    calls.length = 0;
    const later = uniq("mid_later");
    const r2 = await processInstagramWebhook(admin, dm(IG_X, uniq("igsid_x1"), later, "哈囉", 1765500004000), { fetcher: fakeMeta([]) });
    expect(r2).toMatchObject({ saved: 0, ignored: 1 });
    expect(calls).toHaveLength(0);   // 已失效的連線連 Meta 都不問
    // 之前收到的對話保留
    expect(await msgCount(tF, (await admin.from("inbox_messages").select("external_id").eq("tenant_id", tF).limit(1).single()).data!.external_id)).toBe(1);
  });

  it("授權清單裡已經沒有這個 IG（帳號轉到別的商業資產組合）：停止接收", async () => {
    await age(tH, 10);
    const r = await processInstagramWebhook(admin, dm(IG_Z, uniq("igsid_z1"), uniq("mid_moved"), "嗨", 1765500005000), { fetcher: fakeMeta([meRoute, assigned([uniq("some_other_ig")])]) });
    expect(r).toMatchObject({ saved: 0, ignored: 1 });
    expect((await status(tH)).status).toBe("expired");
  });

  it("IG 轉給新商家：原商家權限已不在 → 原商家自動停止，之後私訊只進新商家", async () => {
    // 原商家 G 的權杖已經看不到 IG_Y
    const released = await assertAvailable(admin, tE, IG_Y, fakeMeta([meRoute, assigned([])]));
    expect(released.map((x) => x.tenant_id)).toEqual([tG]);
    const g = await status(tG);
    expect(g.status).toBe("disconnected");
    expect(await getToken(admin, g as unknown as Integration)).toBeNull();
    await conn(tE, IG_Y, "EAAtokenEEEE");
    const mid = uniq("mid_after_transfer");
    const r = await processInstagramWebhook(admin, dm(IG_Y, uniq("igsid_y1"), mid, "新店你好", 1765500006000), { fetcher: fakeMeta([profileRoute]) });
    expect(r.saved).toBe(1);
    expect(await msgCount(tE, mid)).toBe(1);
    expect(await msgCount(tG, mid)).toBe(0);
  });

  it("原商家仍有權限 → 拒絕新商家，原商家不受影響；連不到 Meta 也不會停掉原商家", async () => {
    await conn(tK, uniq("ig_k_own"), "EAAtokenKKKK");
    await admin.from("tenant_integrations").update({ status: "disconnected" }).eq("tenant_id", tK);
    // E 現在連著 IG_Y；K（已中斷）想接 IG_Y
    await expect(assertAvailable(admin, tK, IG_Y, fakeMeta([meRoute, assigned([IG_Y])]))).rejects.toBeInstanceOf(AccountTakenError);
    await expect(assertAvailable(admin, tK, IG_Y, fakeMeta([{ match: () => true, status: 500, body: { error: { code: 2 } } }]))).rejects.toThrow();
    expect((await status(tE)).status).toBe("connected");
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
    const r = await processInstagramWebhook(admin, dm(IG_A, uniq("igsid_1"), uniq("mid_after"), "還在嗎", 1765509999000), { fetcher: fakeMeta([]) });
    expect(r).toMatchObject({ saved: 0, ignored: 1 });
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
