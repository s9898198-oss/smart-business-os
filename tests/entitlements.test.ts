/**
 * 第二階段 2-4：多來源功能授權（D-035）五個指定情境＋收款確認後自動開通（驗收 ③）。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

let platform: SupabaseClient, ownerP: SupabaseClient, ownerM: SupabaseClient, ownerX: SupabaseClient;
let tP: string, tM: string, tX: string, uOwnerP: string, uOwnerM: string;

async function ent(tenant: string, module: string) {
  const { data } = await admin.from("tenant_entitlements").select("status, starts_on, expires_on").eq("tenant_id", tenant).eq("module_key", module).maybeSingle();
  return data;
}
async function active(client: SupabaseClient, tenant: string, module: string) {
  const { data } = await client.rpc("my_tenant_access", { p_tenant: tenant });
  return ((data as { active_modules: string[] }).active_modules ?? []).includes(module);
}
async function source(tenant: string, module: string, source_type: string, starts_on: string, expires_on: string | null) {
  const { data, error } = await admin.from("entitlement_sources").insert({ tenant_id: tenant, module_key: module, source_type, starts_on, expires_on }).select("id").single();
  if (error) throw error;
  return data!.id as string;
}

beforeAll(async () => {
  const [pAdmin, oP, oM, oX] = await Promise.all([makeUser("ent-platform"), makeUser("ent-owner-p"), makeUser("ent-owner-m"), makeUser("ent-owner-x")]);
  uOwnerP = oP.id; uOwnerM = oM.id;
  await admin.from("platform_staff").insert([{ user_id: pAdmin.id, platform_role: "owner" }, { user_id: oP.id, platform_role: "owner" }]);
  const { data: existing } = await admin.from("tenants").select("id").eq("is_platform", true).maybeSingle();
  tP = existing?.id ?? (await admin.from("tenants").insert({ name: "我們公司", slug: uniq("ent-p"), industry_key: "marketing_social", is_platform: true }).select("id").single()).data!.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "car_detailing" }).select("id").single()).data!.id as string;
  [tM, tX] = await Promise.all([mk("ent-merchant"), mk("ent-other")]);
  await admin.from("tenant_entitlements").upsert(["catalog", "crm", "order"].map((m) => ({ tenant_id: tP, module_key: m, expires_on: null, status: "active" })), { onConflict: "tenant_id,module_key" });
  const owner = await roleId("owner");
  await admin.from("memberships").upsert([
    { tenant_id: tP, user_id: oP.id, role_id: owner }, { tenant_id: tM, user_id: oM.id, role_id: owner }, { tenant_id: tX, user_id: oX.id, role_id: owner },
  ], { onConflict: "tenant_id,user_id" });
  [platform, ownerP, ownerM, ownerX] = await Promise.all([signIn(pAdmin, false), signIn(oP, false), signIn(oM, false), signIn(oX, false)]);
});

describe("多來源授權：五個指定情境", () => {
  it("1. 買斷的功能，不受月費訂閱到期影響", async () => {
    await source(tM, "booking", "purchase", taipeiDate(-60), null);
    await source(tM, "booking", "subscription", taipeiDate(-60), taipeiDate(-30));
    expect(await active(ownerM, tM, "booking")).toBe(true);
    expect((await ent(tM, "booking"))!.expires_on).toBeNull();
  });
  it("2. 免費贈送到期後，已付費續訂的同一功能照常運作", async () => {
    await source(tM, "ai_chat", "gift", taipeiDate(-40), taipeiDate(-10));
    await source(tM, "ai_chat", "subscription", taipeiDate(-9), taipeiDate(20));
    expect(await active(ownerM, tM, "ai_chat")).toBe(true);
    expect((await ent(tM, "ai_chat"))!.expires_on).toBe(taipeiDate(20));
  });
  it("3. 兩個方案共用同一功能，取消其中一個，不影響另一個", async () => {
    const a = await source(tM, "social", "bundle", taipeiDate(-5), taipeiDate(100));
    await source(tM, "social", "subscription", taipeiDate(-5), taipeiDate(25));
    await platform.rpc("cancel_entitlement_source", { p_source: a, p_reason: "客人退掉組合方案" });
    expect(await active(ownerM, tM, "social")).toBe(true);
    expect((await ent(tM, "social"))!.expires_on).toBe(taipeiDate(25));
  });
  it("4. 所有來源都失效後，才停用", async () => {
    const a = await source(tM, "quote", "trial", taipeiDate(-3), taipeiDate(3));
    const b = await source(tM, "quote", "subscription", taipeiDate(-3), taipeiDate(10));
    await platform.rpc("cancel_entitlement_source", { p_source: a, p_reason: "x" });
    expect(await active(ownerM, tM, "quote")).toBe(true);
    await platform.rpc("cancel_entitlement_source", { p_source: b, p_reason: "x" });
    expect(await active(ownerM, tM, "quote")).toBe(false);
    expect((await ent(tM, "quote"))!.status).toBe("suspended");
  });
  it("5. 功能停用後，商家原有資料不被刪除；重新開通後原樣恢復", async () => {
    await source(tM, "crm", "manual", taipeiDate(-1), null);
    const { data: c } = await ownerM.from("customers").insert({ tenant_id: tM, name: "停用測試客人", created_by: uOwnerM }).select("id").single();
    expect(c).not.toBeNull();
    const { data: srcs } = await admin.from("entitlement_sources").select("id").eq("tenant_id", tM).eq("module_key", "crm");
    for (const s of srcs!) await platform.rpc("cancel_entitlement_source", { p_source: s.id, p_reason: "停用測試" });
    expect(await active(ownerM, tM, "crm")).toBe(false);
    expect((await ownerM.from("customers").select("id")).data ?? []).toEqual([]);
    expect((await admin.from("customers").select("id").eq("id", c!.id)).data?.length).toBe(1);
    await source(tM, "crm", "manual", taipeiDate(0), null);
    expect((await ownerM.from("customers").select("id").eq("id", c!.id)).data?.length).toBe(1);
  });
});

describe("多來源授權：其他規則", () => {
  it("接得上的來源會串起來（贈送 → 訂閱）；中間有空檔就不串", async () => {
    await source(tM, "line_confirm", "gift", taipeiDate(-1), taipeiDate(5));
    await source(tM, "line_confirm", "subscription", taipeiDate(6), taipeiDate(36));
    await source(tM, "line_confirm", "subscription", taipeiDate(50), taipeiDate(80));
    // LINE 確認收款需要先有線上預約（情境 1 已開通買斷）
    expect((await ent(tM, "line_confirm"))!.expires_on).toBe(taipeiDate(36));
  });
  it("依賴的功能沒開 → 這個功能也不能用", async () => {
    await source(tX, "line_confirm", "subscription", taipeiDate(-1), taipeiDate(30));
    expect(await active(ownerX, tX, "line_confirm")).toBe(false);
    await source(tX, "booking", "purchase", taipeiDate(-1), null);
    // 依賴補上後重新計算
    await source(tX, "line_confirm", "manual", taipeiDate(-1), taipeiDate(1));
    expect(await active(ownerX, tX, "line_confirm")).toBe(true);
  });
  it("商家老闆看得到自己的授權來源，看不到別家的；不能自己新增或取消", async () => {
    const { data: mine } = await ownerM.from("entitlement_sources").select("tenant_id");
    expect(mine!.length).toBeGreaterThan(0);
    expect(mine!.every((r) => r.tenant_id === tM)).toBe(true);
    const { error: e1 } = await ownerM.from("entitlement_sources").insert({ tenant_id: tM, module_key: "booking", source_type: "manual" });
    expect(e1).not.toBeNull();
    const { data: s } = await admin.from("entitlement_sources").select("id").eq("tenant_id", tM).eq("status", "active").limit(1).single();
    const { error: e2 } = await ownerM.rpc("cancel_entitlement_source", { p_source: s!.id, p_reason: "自己取消" });
    expect(e2).not.toBeNull();
  });
  it("平台管理員手動開通／關閉：只動手動來源，買斷不受影響", async () => {
    await platform.rpc("set_manual_entitlement", { p_tenant: tM, p_module: "booking", p_enabled: true, p_expires: taipeiDate(10), p_note: "補償" });
    await platform.rpc("set_manual_entitlement", { p_tenant: tM, p_module: "booking", p_enabled: false, p_expires: null, p_note: null });
    expect(await active(ownerM, tM, "booking")).toBe(true);   // 買斷還在
    const { error } = await ownerM.rpc("set_manual_entitlement", { p_tenant: tM, p_module: "booking", p_enabled: true, p_expires: null, p_note: null });
    expect(error).not.toBeNull();
  });
  it("平台管理員把到期日改成昨天 → 功能關閉（延續第一階段驗收 6）", async () => {
    await platform.rpc("set_manual_entitlement", { p_tenant: tX, p_module: "social", p_enabled: true, p_expires: taipeiDate(30), p_note: null });
    expect(await active(ownerX, tX, "social")).toBe(true);
    await platform.rpc("set_manual_entitlement", { p_tenant: tX, p_module: "social", p_enabled: true, p_expires: taipeiDate(-1), p_note: null });
    expect(await active(ownerX, tX, "social")).toBe(false);
    expect((await ent(tX, "social"))!.expires_on).toBe(taipeiDate(-1));
  });
});

describe("驗收 ③：我們公司的案件付清 → 商家功能自動開通到正確日期", () => {
  let order: string;
  beforeAll(async () => {
    const { data: prod } = await ownerP.from("products").insert({ tenant_id: tP, name: uniq("智慧營運系統") }).select("id").single();
    const { data: plan } = await ownerP.from("price_plans").insert({ tenant_id: tP, product_id: prod!.id, name: "原價", billing: "one_time", amount: 3000000 }).select("id").single();
    await ownerP.from("product_modules").insert([{ tenant_id: tP, product_id: prod!.id, module_key: "order" }, { tenant_id: tP, product_id: prod!.id, module_key: "catalog" }]);
    const { data: prod2 } = await ownerP.from("products").insert({ tenant_id: tP, name: uniq("商家客服") }).select("id").single();
    const { data: plan2 } = await ownerP.from("price_plans").insert({ tenant_id: tP, product_id: prod2!.id, name: "月費", billing: "monthly", amount: 399900, gift_days: 30 }).select("id").single();
    await ownerP.from("product_modules").insert({ tenant_id: tP, product_id: prod2!.id, module_key: "ai_chat" });
    const { data: cust } = await ownerP.from("customers").insert({ tenant_id: tP, name: "汽車美容老闆", created_by: uOwnerP }).select("id").single();
    const { data: q } = await ownerP.from("quotes").insert({ tenant_id: tP, customer_id: cust!.id, created_by: uOwnerP }).select("id").single();
    await ownerP.rpc("add_quote_item", { p_quote: q!.id, p_plan: plan!.id });
    await ownerP.rpc("add_quote_item", { p_quote: q!.id, p_plan: plan2!.id });
    const { data: o } = await ownerP.rpc("convert_quote_to_order", { p_quote: q!.id, p_service_start: "2027-01-01" });
    order = o as string;
  });
  it("指定要開通的商家（只有平台管理員可以）", async () => {
    const { error: e1 } = await ownerX.rpc("set_order_buyer", { p_order: order, p_buyer: tX });
    expect(e1).not.toBeNull();
    const { error } = await ownerP.rpc("set_order_buyer", { p_order: order, p_buyer: tX });
    expect(error).toBeNull();
  });
  it("還沒付清 → 不開通", async () => {
    expect((await admin.from("entitlement_sources").select("id").eq("order_id", order)).data).toEqual([]);
  });
  it("付清 → 系統買斷（不到期）＋商家客服月費一個月＋加送 30 天", async () => {
    const { data: o } = await admin.from("orders").select("total").eq("id", order).single();
    const { data: p } = await ownerP.from("payments").insert({ tenant_id: tP, order_id: order, amount: o!.total, recorded_by: uOwnerP }).select("id").single();
    await ownerP.from("payments").update({ status: "confirmed" }).eq("id", p!.id);
    const { data: srcs } = await admin.from("entitlement_sources").select("module_key, source_type, starts_on, expires_on").eq("order_id", order).order("module_key").order("starts_on");
    expect(srcs).toEqual([
      { module_key: "ai_chat", source_type: "subscription", starts_on: "2027-01-01", expires_on: "2027-01-31" },
      { module_key: "ai_chat", source_type: "gift", starts_on: "2027-02-01", expires_on: "2027-03-02" },
      { module_key: "catalog", source_type: "purchase", starts_on: "2027-01-01", expires_on: null },
      { module_key: "order", source_type: "purchase", starts_on: "2027-01-01", expires_on: null },
    ].sort((a, b) => a.module_key.localeCompare(b.module_key) || a.starts_on.localeCompare(b.starts_on)));
    expect(await ent(tX, "ai_chat")).toEqual({ status: "active", starts_on: "2027-01-01", expires_on: "2027-03-02" });
    expect(await ent(tX, "order")).toEqual({ status: "active", starts_on: "2027-01-01", expires_on: null });
  });
  it("收款通知重送（再確認一次）不會重複開通", async () => {
    const { data: p } = await admin.from("payments").select("id").eq("order_id", order).single();
    await ownerP.from("payments").update({ status: "pending" }).eq("id", p!.id);
    await ownerP.from("payments").update({ status: "confirmed" }).eq("id", p!.id);
    const { count } = await admin.from("entitlement_sources").select("id", { count: "exact", head: true }).eq("order_id", order);
    expect(count).toBe(4);
  });
  it("一般商家自己的訂單付清 → 不會開通任何功能", async () => {
    const { count } = await admin.from("entitlement_sources").select("id", { count: "exact", head: true }).eq("tenant_id", tP).not("order_id", "is", null);
    expect(count).toBe(0);
  });
});
