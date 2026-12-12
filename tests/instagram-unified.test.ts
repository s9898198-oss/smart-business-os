import { createHmac } from "node:crypto";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET as callback } from "@/app/api/instagram/oauth/callback/route";
import { POST as webhook } from "@/app/api/instagram/webhook/route";
import { igAuthorizeUrl, igUnsubscribe } from "@/lib/integrations/instagram";
import { OAUTH_COOKIE } from "@/lib/integrations/paths";

const mocks = vi.hoisted(() => ({
  save: vi.fn(), audit: vi.fn(), tenant: vi.fn(), available: vi.fn(), find: vi.fn(), thread: vi.fn(), customer: vi.fn(),
}));
vi.mock("@/lib/audit", () => ({ writeAudit: mocks.audit }));
vi.mock("@/lib/tenant", () => ({ authorizeTenantAction: mocks.tenant }));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({
  rpc: mocks.customer,
  from: () => ({ select() { return this; }, eq() { return this; }, in() { return { data: [] }; }, update() { return this; } }),
}) }));
vi.mock("@/lib/inbox/store", () => ({ saveThreads: mocks.thread }));
vi.mock("@/lib/integrations/store", async (original) => ({
  ...await original<typeof import("@/lib/integrations/store")>(), assertAvailable: mocks.available,
  saveConnection: mocks.save, findByAccount: mocks.find, getToken: async () => "demo-only", ensureFreshGrant: async () => true,
}));

const token = "demo-only";
const account = { id: "17841400000000001", username: "studio_test" };
const calls: { u: URL; init: RequestInit }[] = [];
const ok = { data: [account] };
function simulate(accounts: unknown = ok, subscription: unknown = { success: true }, business: unknown = { client_business_id: "99" }) {
  const answers = [{ access_token: token, expires_in: 3600 }, business, accounts, subscription];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    calls.push({ u: new URL(url), init });
    return Response.json(answers.shift() ?? {});
  });
}
const authorize = async (params = "code=test_code&state=xyz") => {
  const req = new NextRequest("https://example.test/api/instagram/oauth/callback?" + params);
  req.cookies.set(OAUTH_COOKIE, "xyz.shop");
  const response = await callback(req);
  expect(response.headers.get("location")).not.toContain(token);
  return new URL(response.headers.get("location")!).searchParams.get("ig");
};

beforeEach(() => {
  calls.length = 0;
  vi.stubEnv("META_APP_ID", "12");
  vi.stubEnv("META_LOGIN_CONFIG_ID", "34");
  vi.stubEnv("META_APP_SECRET", "fake-secret");
  vi.stubEnv("NEXT_PUBLIC_SITE_URL", "https://example.test");
  vi.stubEnv("INSTAGRAM_WEBHOOK_VERIFY_TOKEN", "test-verify");
  vi.stubEnv("INTEGRATION_ENCRYPTION_KEY", "a".repeat(64));
  mocks.tenant.mockResolvedValue({ ok: true, ctx: { tenant: { id: "shop-a" }, user: { id: "user", email: "demo@example.test" } } });
  mocks.save.mockResolvedValue({ id: "link" });
  mocks.available.mockResolvedValue([]);
  simulate();
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetAllMocks(); });

describe("Instagram 統一登入，不需要 Facebook 粉專", () => {
  it("可選 IG 登入，權限由配置指定", () => {
    const u = new URL(igAuthorizeUrl({ appId: "12", configId: "34", redirectUri: "https://example.test/return", state: "xyz" }));
    expect(u.searchParams.get("prompt")).toBe("login");
    expect(u.searchParams.get("config_id")).toBe("34");
    expect(u.searchParams.has("scope")).toBe(false);
  });
  it("直接使用系統權杖與 IG 編號，沒有個人權杖延長或 Page 查詢", async () => {
    expect(await authorize()).toBe("connected");
    expect(calls.map(c => c.u.pathname)).toEqual([
      "/v27.0/oauth/access_token", "/v27.0/me", "/v27.0/me/assigned_instagram_accounts", `/v27.0/${account.id}/subscribed_apps`,
    ]);
    expect(calls[1].u.searchParams.get("fields")).toBe("client_business_id");
    expect(calls[2].u.searchParams.get("fields")).toBe("id,username");
    for (const { u, init } of calls.slice(1)) {
      expect(u.origin).toBe("https://graph.facebook.com");
      expect(u.href).not.toContain(token);
      expect(new Headers(init.headers).get("authorization")).toBe("Bearer " + token);
    }
    expect(calls[3].init.method).toBe("POST");
    expect(String(calls[3].init.body)).toBe("subscribed_fields=messages");
    expect(mocks.save.mock.calls[0][1]).toMatchObject({ accountId: account.id, token, businessId: "99", configId: "34", scopes: ["instagram_basic", "instagram_manage_messages"] });
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(token);
  });
  it.each([
    ["state=bad&code=foo", "state"], ["state=xyz&error=access_denied", "denied"],
  ])("拒絕錯誤或取消的授權 %s", async (params, status) => {
    expect(await authorize(params)).toBe(status);
    expect(calls).toHaveLength(0);
  });
  it("無商業資產組合時不改走 Page", async () => {
    simulate(ok, {}, { id: "user_id" });
    expect(await authorize()).toBe("failed");
    expect(calls).toHaveLength(2);
  });
  it("無 IG 時不訂閱", async () => {
    simulate({ data: [] });
    expect(await authorize()).toBe("no_ig");
    expect(calls).toHaveLength(3);
  });
  it("跨頁多帳號也不會選錯，不轉送權杖到 next 網址", async () => {
    simulate({ ...ok, paging: { next: "https://example.test/untrusted", cursors: { after: "cursor" } } }, { data: [{ id: "22" }] });
    expect(await authorize()).toBe("multiple");
    expect(calls[3].u.host).toBe("graph.facebook.com");
    expect(calls[3].u.searchParams.get("after")).toBe("cursor");
    expect(mocks.save).not.toHaveBeenCalled();
  });
  it.each([[{ success: false }, "failed"], [{}, "failed"], [{ error: { code: 200, message: token } }, "scopes"]])("未確認訂閱時不存連線 %j", async (response, why) => {
    simulate(ok, response);
    expect(await authorize()).toBe(why);
    expect(mocks.save).not.toHaveBeenCalled();
    expect(JSON.stringify(mocks.audit.mock.calls)).not.toContain(token);
  });
  it("中斷也使用 IG ID", async () => {
    await igUnsubscribe(account.id, token, "v27.0");
    expect(calls[0].init.method).toBe("DELETE");
    expect(calls[0].u.pathname).toBe(`/v27.0/${account.id}/subscribed_apps`);
  });
  it("收到符合簽章的 IG 私訊，只在指定商家建檔並記錄收到的訊息", async () => {
    mocks.find.mockResolvedValue({ id: "link", tenant_id: "shop-a", auto_create_customers: true });
    mocks.customer.mockResolvedValue({ data: true });
    mocks.thread.mockResolvedValue({ added: 1 });
    const raw = JSON.stringify({ object: "instagram", entry: [{ id: account.id, messaging: [{
      sender: { id: "33" }, recipient: { id: account.id }, message: { mid: "test-msg", text: "預約測試" },
    }] }] });
    const send = (sig: string) => webhook(new Request("https://example.test/api/instagram/webhook", {
      method: "POST", headers: { "x-hub-signature-256": sig }, body: raw,
    }));
    expect((await send("sha256=bad")).status).toBe(401);
    expect(mocks.find).not.toHaveBeenCalled();
    const res = await send("sha256=" + createHmac("sha256", "fake-secret").update(raw).digest("hex"));
    expect(await res.json()).toMatchObject({ saved: 1 });
    expect(mocks.find).toHaveBeenCalledWith(expect.anything(), "instagram", account.id);
    expect(mocks.customer).toHaveBeenCalledWith("ig_ensure_customer", expect.objectContaining({ p_tenant: "shop-a", p_igsid: "33" }));
    expect(mocks.thread.mock.calls[0].slice(1)).toMatchObject(["shop-a", "meta", [{ messages: [{ direction: "in", body: "預約測試" }] }]]);
    expect(calls.every(c => !c.init.method || c.init.method === "GET")).toBe(true);
  });
});
