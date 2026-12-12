/**
 * 第二階段 2-5：分潤報表＋合作夥伴後台。
 * 驗收 ① 分潤報表顯示網站 39,800（我們與合作夥伴各 19,900）、系統 30,000
 * 驗收 ④ 合作夥伴登入只看得到自己的案件與分潤，看不到 AI／系統收入
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

let ownerA: SupabaseClient, managerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient, partnerU: SupabaseClient, partner2U: SupabaseClient, strangerU: SupabaseClient;
let tA: string, tB: string, uStaffA: string, uPartner: string, uPartner2: string;
let partner: string, partner2: string, website: string, orderBundle: string, orderSolo: string, orderCancelled: string, custA: string;
const today = taipeiDate(0), from = taipeiDate(-30), to = taipeiDate(30);

type Row = { order_id: string; product_name: string; amount: number; partner_id: string | null; partner_name: string | null; share_amount: number | null; order_status: string };
type PRow = { order_id: string; order_code: string; order_title: string; product_name: string; amount: number; share_amount: number; partner_name: string; tenant_name: string };

beforeAll(async () => {
  const [oA, mA, sA, oB, p1, p2, st] = await Promise.all(["rev-owner-a", "rev-manager-a", "rev-staff-a", "rev-owner-b", "rev-partner", "rev-partner2", "rev-stranger"].map((l) => makeUser(l)));
  uStaffA = sA.id; uPartner = p1.id; uPartner2 = p2.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("rev-a"), mk("rev-b")]);
  await admin.from("tenant_entitlements").insert([tA, tB].flatMap((t) => ["catalog", "crm", "order"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const [owner, manager, staff] = await Promise.all([roleId("owner"), roleId("manager"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: mA.id, role_id: manager },
    { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner },
  ]);
  [ownerA, managerA, staffA, ownerB, partnerU, partner2U, strangerU] = await Promise.all([oA, mA, sA, oB, p1, p2, st].map((u) => signIn(u, false)));

  const prod = async (name: string, amount: number, kind = "single") => {
    const { data: p } = await ownerA.from("products").insert({ tenant_id: tA, name, kind }).select("id").single();
    const { data: pl } = await ownerA.from("price_plans").insert({ tenant_id: tA, product_id: p!.id, name: "原價", billing: "one_time", amount, is_default: true }).select("id").single();
    return { product: p!.id as string, plan: pl!.id as string };
  };
  const w = await prod("品牌網站", 3980000); website = w.product;
  const s = await prod("智慧營運系統", 3000000);
  const b = await prod("網站＋系統套餐", 6980000, "bundle");
  await ownerA.from("bundle_items").insert([
    { tenant_id: tA, bundle_id: b.product, product_id: w.product, allocated_amount: 3980000, sort_order: 0 },
    { tenant_id: tA, bundle_id: b.product, product_id: s.product, allocated_amount: 3000000, sort_order: 1 },
  ]);
  const { data: pa } = await ownerA.from("partners").insert({ tenant_id: tA, name: "網站設計夥伴" }).select("id").single();
  partner = pa!.id;
  const { data: pa2 } = await ownerA.from("partners").insert({ tenant_id: tA, name: "影音剪輯夥伴" }).select("id").single();
  partner2 = pa2!.id;
  await ownerA.from("revenue_share_rules").insert({ tenant_id: tA, product_id: w.product, partner_id: partner, share_type: "percent", value: 5000 });
  // 模擬接受合作夥伴邀請（實際由伺服器以邀請連結綁定）
  await admin.from("partners").update({ user_id: uPartner }).eq("id", partner);
  await admin.from("partners").update({ user_id: uPartner2 }).eq("id", partner2);

  const { data: c } = await staffA.from("customers").insert({ tenant_id: tA, name: "汽車美容老闆（機密）", phone: "0912345678", created_by: uStaffA }).select("id").single();
  custA = c!.id;
  const quote = async (plan: string, title: string) => {
    const { data: q } = await staffA.from("quotes").insert({ tenant_id: tA, customer_id: custA, title, created_by: uStaffA }).select("id").single();
    await staffA.rpc("add_quote_item", { p_quote: q!.id, p_plan: plan, p_quantity: 1 });
    const { data: id } = await staffA.rpc("convert_quote_to_order", { p_quote: q!.id, p_service_start: today });
    return id as string;
  };
  orderBundle = await quote(b.plan, "網站＋系統");
  orderSolo = await quote(s.plan, "只買系統");
  orderCancelled = await quote(w.plan, "取消的網站案");
  await ownerA.rpc("cancel_order", { p_order: orderCancelled });
});

describe("驗收 ①：分潤報表", () => {
  it("老闆看報表：網站 39,800（合作夥伴 19,900、我們 19,900）、系統 30,000 全歸我們", async () => {
    const { data, error } = await ownerA.rpc("revenue_share_report", { p_tenant: tA, p_from: from, p_to: to });
    expect(error).toBeNull();
    const rows = (data as Row[]).filter((r) => r.order_id === orderBundle);
    const web = rows.find((r) => r.product_name === "品牌網站")!;
    expect(web).toMatchObject({ amount: 3980000, partner_name: "網站設計夥伴", share_amount: 1990000 });
    const sys = rows.find((r) => r.product_name === "智慧營運系統")!;
    expect(sys).toMatchObject({ amount: 3000000, partner_id: null, share_amount: null });
  });
  it("已取消的案件不列入", async () => {
    const { data } = await ownerA.rpc("revenue_share_report", { p_tenant: tA, p_from: from, p_to: to });
    expect((data as Row[]).some((r) => r.order_id === orderCancelled)).toBe(false);
    expect((data as Row[]).some((r) => r.order_id === orderSolo)).toBe(true);
  });
  it("改分潤比例後，舊案件的分潤不變", async () => {
    await ownerA.from("revenue_share_rules").update({ value: 3000 }).eq("product_id", website);
    const { data } = await ownerA.rpc("revenue_share_report", { p_tenant: tA, p_from: from, p_to: to });
    expect((data as Row[]).find((r) => r.order_id === orderBundle && r.product_name === "品牌網站")!.share_amount).toBe(1990000);
  });
  it("店長、員工看不到分潤報表，也讀不到明細裡的分潤快照", async () => {
    for (const c of [managerA, staffA]) {
      const { error } = await c.rpc("revenue_share_report", { p_tenant: tA, p_from: from, p_to: to });
      expect(error).not.toBeNull();
      const { error: e2 } = await c.from("order_items").select("allocations").eq("order_id", orderBundle);
      expect(e2).not.toBeNull();
      // 一般欄位照常可讀
      const { data: ok } = await c.from("order_items").select("name, line_total").eq("order_id", orderBundle);
      expect(ok?.length).toBe(1);
    }
  });
  it("B 老闆看不到 A 的分潤報表", async () => {
    const { error } = await ownerB.rpc("revenue_share_report", { p_tenant: tA, p_from: from, p_to: to });
    expect(error).not.toBeNull();
  });
});

describe("驗收 ④：合作夥伴後台", () => {
  it("合作夥伴只看到分給自己的項目：網站 39,800 分到 19,900；看不到系統收入", async () => {
    const { data, error } = await partnerU.rpc("my_partner_shares", {});
    expect(error).toBeNull();
    const rows = data as PRow[];
    expect(rows.length).toBe(1);
    expect(rows[0]).toMatchObject({ order_id: orderBundle, product_name: "品牌網站", amount: 3980000, share_amount: 1990000, partner_name: "網站設計夥伴" });
    expect(rows.some((r) => r.product_name === "智慧營運系統")).toBe(false);
    expect(rows.some((r) => r.order_id === orderSolo)).toBe(false);
    expect(JSON.stringify(rows)).not.toContain("汽車美容老闆");
    expect(JSON.stringify(rows)).not.toContain("6980000");
  });
  it("另一位沒有分潤的合作夥伴什麼都看不到", async () => {
    const { data } = await partner2U.rpc("my_partner_shares", {});
    expect(data).toEqual([]);
  });
  it("合作夥伴不能直接讀案件、明細、客人、合作夥伴與分潤規則", async () => {
    for (const t of ["orders", "order_items", "customers", "partners", "revenue_share_rules", "payments", "quotes"]) {
      const { data } = await partnerU.from(t).select("id");
      expect(data ?? []).toEqual([]);
    }
    const { error } = await partnerU.rpc("revenue_share_report", { p_tenant: tA, p_from: from, p_to: to });
    expect(error).not.toBeNull();
  });
  it("一般登入者、沒登入的人拿不到任何分潤", async () => {
    const { data } = await strangerU.rpc("my_partner_shares", {});
    expect(data).toEqual([]);
    const { error } = await anon().rpc("my_partner_shares", {});
    expect(error).not.toBeNull();
  });
  it("合作夥伴被封存後就看不到了", async () => {
    await ownerA.from("partners").update({ status: "archived" }).eq("id", partner);
    const { data } = await partnerU.rpc("my_partner_shares", {});
    expect(data).toEqual([]);
    await ownerA.from("partners").update({ status: "active" }).eq("id", partner);
  });
  it("商家老闆不能自己把帳號綁到合作夥伴（只能經由邀請）", async () => {
    const { error: e1 } = await ownerA.from("partners").update({ user_id: uStaffA }).eq("id", partner2);
    expect(e1).not.toBeNull();
    const { error: e2 } = await ownerA.from("partners").insert({ tenant_id: tA, name: "偷綁", user_id: uStaffA });
    expect(e2).not.toBeNull();
    const { data } = await admin.from("partners").select("user_id").eq("id", partner2).single();
    expect(data!.user_id).toBe(uPartner2);
  });
  it("選擇工作區：合作夥伴看得到自己是哪家的合作夥伴", async () => {
    const { data } = await partnerU.rpc("my_partner_workspaces");
    expect(data).toEqual([{ partner_id: partner, partner_name: "網站設計夥伴", tenant_name: "rev-a" }]);
  });
});
