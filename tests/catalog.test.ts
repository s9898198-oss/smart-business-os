/**
 * 第二階段 2-1：商品與價格的跨商家隔離、權限與功能授權測試。
 * 直接以各種身分連到資料庫，證明「就算程式寫錯」資料庫本身也會擋住。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

let ownerP: SupabaseClient, ownerA: SupabaseClient, managerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let platformAdmin: SupabaseClient;
let tP: string, tA: string, tB: string;
let productA: string, productB: string, partnerA: string;

const TABLES = ["products", "price_plans", "bundle_items", "promotions", "product_modules", "partners", "revenue_share_rules"];

beforeAll(async () => {
  const [pAdmin, oP, oA, mA, sA, oB] = await Promise.all([
    makeUser("cat-platform"), makeUser("cat-owner-p"), makeUser("cat-owner-a"), makeUser("cat-manager-a"), makeUser("cat-staff-a"), makeUser("cat-owner-b"),
  ]);
  await admin.from("platform_staff").insert({ user_id: pAdmin.id, platform_role: "owner" });

  // 我們公司（tenant 0）：測試資料庫一次只能有一家，先找現有的
  const { data: existing } = await admin.from("tenants").select("id").eq("is_platform", true).maybeSingle();
  if (existing) tP = existing.id;
  else {
    const { data } = await admin.from("tenants").insert({ name: "測試公司 0", slug: uniq("cat-p"), industry_key: "marketing_social", is_platform: true }).select("id").single();
    tP = data!.id;
  }
  const { data: a } = await admin.from("tenants").insert({ name: "測試商家 A", slug: uniq("cat-a"), industry_key: "car_detailing" }).select("id").single();
  const { data: b } = await admin.from("tenants").insert({ name: "測試商家 B", slug: uniq("cat-b"), industry_key: "wedding_photo" }).select("id").single();
  tA = a!.id; tB = b!.id;
  const nextYear = taipeiDate(365);
  await admin.from("tenant_entitlements").upsert(
    [tP, tA, tB].map((t) => ({ tenant_id: t, module_key: "catalog", expires_on: nextYear })),
    { onConflict: "tenant_id,module_key" },
  );
  const [owner, manager, staff] = await Promise.all([roleId("owner"), roleId("manager"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tP, user_id: oP.id, role_id: owner },
    { tenant_id: tA, user_id: oA.id, role_id: owner },
    { tenant_id: tA, user_id: mA.id, role_id: manager },
    { tenant_id: tA, user_id: sA.id, role_id: staff },
    { tenant_id: tB, user_id: oB.id, role_id: owner },
  ]);
  [platformAdmin, ownerP, ownerA, managerA, staffA, ownerB] = await Promise.all([
    signIn(pAdmin, false), signIn(oP, false), signIn(oA, false), signIn(mA, false), signIn(sA, false), signIn(oB, false),
  ]);

  const { data: pa, error } = await ownerA.from("products").insert({ tenant_id: tA, name: "A 的鍍膜" }).select("id").single();
  if (error) throw error;
  productA = pa!.id;
  const { data: pb } = await ownerB.from("products").insert({ tenant_id: tB, name: "B 的婚紗方案" }).select("id").single();
  productB = pb!.id;
  await ownerA.from("price_plans").insert({ tenant_id: tA, product_id: productA, name: "單次", billing: "one_time", amount: 1200000, is_default: true });
  await ownerB.from("price_plans").insert({ tenant_id: tB, product_id: productB, name: "單次", billing: "one_time", amount: 3000000, is_default: true });
  const { data: par } = await ownerA.from("partners").insert({ tenant_id: tA, name: "A 的合作夥伴" }).select("id").single();
  partnerA = par!.id;
  await ownerA.from("revenue_share_rules").insert({ tenant_id: tA, product_id: productA, partner_id: partnerA, share_type: "percent", value: 5000 });
  await ownerB.from("promotions").insert({ tenant_id: tB, name: "B 的九折", kind: "percent", value: 1000 });
});

describe("商品與價格：跨商家隔離", () => {
  for (const table of TABLES) {
    it(`B 老闆查 ${table} → 拿不到 A 商家的任何資料`, async () => {
      const { data, error } = await ownerB.from(table).select("tenant_id");
      expect(error).toBeNull();
      expect((data ?? []).some((r: { tenant_id: string }) => r.tenant_id === tA)).toBe(false);
    });
  }
  it("B 老闆用 A 商品編號直接查 → 0 筆", async () => {
    const { data } = await ownerB.from("products").select("*").eq("id", productA);
    expect(data).toEqual([]);
  });
  it("沒有登入的人什麼都查不到", async () => {
    const c = anon();
    for (const t of TABLES) {
      const { data } = await c.from(t).select("*");
      expect(data ?? []).toEqual([]);
    }
  });
});

describe("商品與價格：冒用別家身分寫入", () => {
  it("B 老闆把商品寫進 A 商家 → 被拒絕", async () => {
    const { error } = await ownerB.from("products").insert({ tenant_id: tA, name: "入侵" });
    expect(error).not.toBeNull();
  });
  it("B 老闆替 A 的商品加價格方案（寫成自己的 tenant）→ 被拒絕（商品不是自己的）", async () => {
    const { error } = await ownerB.from("price_plans").insert({ tenant_id: tB, product_id: productA, name: "偷加", billing: "one_time", amount: 1 });
    expect(error).not.toBeNull();
  });
  it("B 老闆把 A 的商品放進自己的組合 → 被拒絕", async () => {
    const { data: bundle } = await ownerB.from("products").insert({ tenant_id: tB, name: "B 組合", kind: "bundle" }).select("id").single();
    const { error } = await ownerB.from("bundle_items").insert({ tenant_id: tB, bundle_id: bundle!.id, product_id: productA, allocated_amount: 100 });
    expect(error).not.toBeNull();
  });
  it("B 老闆用 A 的合作夥伴設定分潤 → 被拒絕", async () => {
    const { error } = await ownerB.from("revenue_share_rules").insert({ tenant_id: tB, product_id: productB, partner_id: partnerA, share_type: "percent", value: 100 });
    expect(error).not.toBeNull();
  });
  it("B 老闆改 A 的價格 → 0 筆被修改", async () => {
    const { data } = await ownerB.from("price_plans").update({ amount: 1 }).eq("tenant_id", tA).select("id");
    expect(data ?? []).toEqual([]);
    const { data: plan } = await admin.from("price_plans").select("amount").eq("product_id", productA).single();
    expect(plan!.amount).toBe(1200000);
  });
  it("A 老闆不能把自己的商品「搬」到 B 商家（tenant_id 不能改）", async () => {
    const { error } = await ownerA.from("products").update({ tenant_id: tB }).eq("id", productA);
    expect(error).not.toBeNull();
  });
  it("商品、價格不能被刪除（只能封存）", async () => {
    await ownerA.from("products").delete().eq("id", productA);
    await ownerA.from("price_plans").delete().eq("product_id", productA);
    const { count } = await admin.from("price_plans").select("id", { count: "exact", head: true }).eq("product_id", productA);
    expect(count).toBe(1);
  });
});

describe("商品與價格：角色權限", () => {
  it("員工沒有「商品與價格」權限 → 看不到商品", async () => {
    const { data } = await staffA.from("products").select("id");
    expect(data ?? []).toEqual([]);
  });
  it("店長看得到商品，但看不到合作夥伴與分潤", async () => {
    const { data: p } = await managerA.from("products").select("id").eq("id", productA);
    expect(p?.length).toBe(1);
    const { data: par } = await managerA.from("partners").select("id");
    expect(par ?? []).toEqual([]);
    const { data: r } = await managerA.from("revenue_share_rules").select("id");
    expect(r ?? []).toEqual([]);
  });
  it("店長不能新增合作夥伴", async () => {
    const { error } = await managerA.from("partners").insert({ tenant_id: tA, name: "店長偷加" });
    expect(error).not.toBeNull();
  });
});

describe("商品開通功能模組：只限我們公司（tenant 0）", () => {
  it("一般商家老闆不能設定「成交後開通功能」", async () => {
    const { error } = await ownerA.from("product_modules").insert({ tenant_id: tA, product_id: productA, module_key: "booking" });
    expect(error).not.toBeNull();
  });
  it("我們公司的老闆可以設定", async () => {
    const { data: p } = await ownerP.from("products").insert({ tenant_id: tP, name: "智慧營運系統" }).select("id").single();
    const { error } = await ownerP.from("product_modules").insert({ tenant_id: tP, product_id: p!.id, module_key: "booking" });
    expect(error).toBeNull();
  });
  it("商家老闆不能把自己的商家改成「我們公司」", async () => {
    const { error } = await ownerA.from("tenants").update({ is_platform: true }).eq("id", tA);
    expect(error).not.toBeNull();
  });
  it("資料庫最多只能有一家「我們公司」", async () => {
    const { error } = await admin.from("tenants").insert({ name: "第二家公司", slug: uniq("cat-p2"), industry_key: "other", industry_custom: "x", is_platform: true });
    expect(error).not.toBeNull();
  });
});

describe("商品與價格：功能到期", () => {
  it("到期後讀寫都被擋，資料仍保留；續約後原樣恢復", async () => {
    await admin.from("tenant_entitlements").update({ expires_on: taipeiDate(-1) }).eq("tenant_id", tA).eq("module_key", "catalog");
    const { data: r1 } = await ownerA.from("products").select("id");
    expect(r1 ?? []).toEqual([]);
    const { error } = await ownerA.from("products").insert({ tenant_id: tA, name: "到期後新增" });
    expect(error).not.toBeNull();
    const { count } = await admin.from("products").select("id", { count: "exact", head: true }).eq("tenant_id", tA);
    expect(count).toBe(1);

    await admin.from("tenant_entitlements").update({ expires_on: taipeiDate(30) }).eq("tenant_id", tA).eq("module_key", "catalog");
    const { data: r2 } = await ownerA.from("products").select("id");
    expect(r2?.map((x) => x.id)).toEqual([productA]);
  });
  it("平台管理員可以查看各家商品（唯讀）", async () => {
    const { data } = await platformAdmin.from("products").select("id").in("id", [productA, productB]);
    expect(data?.length).toBe(2);
  });
});

describe("價格資料規則", () => {
  it("同一商品只能有一個預設價格", async () => {
    const { error } = await ownerA.from("price_plans").insert({ tenant_id: tA, product_id: productA, name: "第二個預設", billing: "monthly", amount: 100, is_default: true });
    expect(error).not.toBeNull();
  });
  it("百分比優惠不能超過 100%", async () => {
    const { error } = await ownerA.from("promotions").insert({ tenant_id: tA, name: "超過", kind: "percent", value: 10001 });
    expect(error).not.toBeNull();
  });
  it("金額不能是負數", async () => {
    const { error } = await ownerA.from("price_plans").insert({ tenant_id: tA, product_id: productA, name: "負數", billing: "one_time", amount: -1 });
    expect(error).not.toBeNull();
  });
});
