/**
 * 第二階段 2-3：報價 → 訂單 → 收款。
 * 驗收 ① 69,800 組合成交，拆帳網站 39,800（兩位各 19,900）、系統 30,000
 * 驗收 ② 網站改價 45,000 後，舊訂單金額與分潤不變
 * 另含跨商家隔離、權限、收款確認、時間軸。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { shareAmount } from "@/lib/pricing";

let ownerA: SupabaseClient, managerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, uOwnerA: string, uStaffA: string, uOwnerB: string;
let custA: string, custB: string;
let websitePlan: string, bundlePlan: string, plan3: string, website: string, partner: string;
let quoteBundle: string, orderBundle: string, orderB: string;

type Alloc = { product_id: string; name: string; amount: number; shares: { partner_id: string; partner_name: string; share_type: "percent" | "fixed"; value: number }[] };

beforeAll(async () => {
  const [oA, mA, sA, oB] = await Promise.all([makeUser("ord-owner-a"), makeUser("ord-manager-a"), makeUser("ord-staff-a"), makeUser("ord-owner-b")]);
  uOwnerA = oA.id; uStaffA = sA.id; uOwnerB = oB.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("ord-a"), mk("ord-b")]);
  const exp = taipeiDate(365);
  await admin.from("tenant_entitlements").insert(
    [tA, tB].flatMap((t) => ["catalog", "crm", "order"].map((m) => ({ tenant_id: t, module_key: m, expires_on: exp }))),
  );
  const [owner, manager, staff] = await Promise.all([roleId("owner"), roleId("manager"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: mA.id, role_id: manager },
    { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner },
  ]);
  [ownerA, managerA, staffA, ownerB] = await Promise.all([signIn(oA, false), signIn(mA, false), signIn(sA, false), signIn(oB, false)]);

  // 商品：品牌網站 39,800、智慧營運系統 30,000、組合 69,800；方案三 49,800 優惠價 39,990
  const prod = async (name: string, amount: number, kind = "single") => {
    const { data: p } = await ownerA.from("products").insert({ tenant_id: tA, name, kind }).select("id").single();
    const { data: pl } = await ownerA.from("price_plans").insert({ tenant_id: tA, product_id: p!.id, name: "原價", billing: "one_time", amount, is_default: true }).select("id").single();
    return { product: p!.id as string, plan: pl!.id as string };
  };
  const w = await prod("品牌網站", 3980000); website = w.product; websitePlan = w.plan;
  const s = await prod("智慧營運系統", 3000000);
  const b = await prod("網站＋系統套餐", 6980000, "bundle"); bundlePlan = b.plan;
  await ownerA.from("bundle_items").insert([
    { tenant_id: tA, bundle_id: b.product, product_id: w.product, allocated_amount: 3980000, sort_order: 0 },
    { tenant_id: tA, bundle_id: b.product, product_id: s.product, allocated_amount: 3000000, sort_order: 1 },
  ]);
  const p3 = await prod("品牌短影音｜方案三", 4980000); plan3 = p3.plan;
  await ownerA.from("promotions").insert({ tenant_id: tA, name: "限時優惠", kind: "fixed_price", value: 3999000, product_id: p3.product });
  const { data: pa } = await ownerA.from("partners").insert({ tenant_id: tA, name: "網站設計夥伴" }).select("id").single();
  partner = pa!.id;
  await ownerA.from("revenue_share_rules").insert({ tenant_id: tA, product_id: w.product, partner_id: partner, share_type: "percent", value: 5000 });

  const { data: c } = await staffA.from("customers").insert({ tenant_id: tA, name: "汽車美容老闆", created_by: uStaffA }).select("id").single();
  custA = c!.id;
  const { data: cb } = await ownerB.from("customers").insert({ tenant_id: tB, name: "B 的客人", created_by: uOwnerB }).select("id").single();
  custB = cb!.id;
});

describe("驗收 ①：69,800 組合成交與拆帳", () => {
  it("員工建立報價、加入組合 → 金額 69,800，拆帳網站 39,800、系統 30,000", async () => {
    const { data: q, error } = await staffA.from("quotes").insert({ tenant_id: tA, customer_id: custA, title: "網站＋系統", created_by: uStaffA }).select("id").single();
    expect(error).toBeNull();
    quoteBundle = q!.id;
    const { error: e2 } = await staffA.rpc("add_quote_item", { p_quote: quoteBundle, p_plan: bundlePlan, p_quantity: 1 });
    expect(e2).toBeNull();
    const { data: quote } = await staffA.from("quotes").select("total").eq("id", quoteBundle).single();
    expect(quote!.total).toBe(6980000);
    // 員工看不到拆帳與分潤快照（2-5 起只開放給有「合作夥伴與分潤設定」權限的人經由報表讀取）
    const { error: hidden } = await staffA.from("quote_items").select("allocations").eq("quote_id", quoteBundle).single();
    expect(hidden).not.toBeNull();
    const { data: item } = await admin.from("quote_items").select("allocations").eq("quote_id", quoteBundle).single();
    const alloc = item!.allocations as Alloc[];
    expect(alloc.map((a) => [a.name, a.amount])).toEqual([["品牌網站", 3980000], ["智慧營運系統", 3000000]]);
  });
  it("報價成交 → 建立訂單，明細與拆帳原樣複製", async () => {
    const { data: id, error } = await staffA.rpc("convert_quote_to_order", { p_quote: quoteBundle });
    expect(error).toBeNull();
    orderBundle = id as string;
    const { data: o } = await staffA.from("orders").select("total, status, quote_id").eq("id", orderBundle).single();
    expect(o).toEqual({ total: 6980000, status: "pending", quote_id: quoteBundle });
    const { data: q } = await staffA.from("quotes").select("status, order_id").eq("id", quoteBundle).single();
    expect(q).toEqual({ status: "accepted", order_id: orderBundle });
  });
  it("分潤：網站 39,800 由我們與合作夥伴各 19,900；系統 30,000 全歸我們", async () => {
    const { data: item } = await admin.from("order_items").select("allocations").eq("order_id", orderBundle).single();
    const alloc = item!.allocations as Alloc[];
    const web = alloc.find((a) => a.name === "品牌網站")!;
    const partnerShare = web.shares.reduce((s, r) => s + shareAmount(web.amount, r), 0);
    expect(partnerShare).toBe(1990000);
    expect(web.amount - partnerShare).toBe(1990000);
    const sys = alloc.find((a) => a.name === "智慧營運系統")!;
    expect(sys.amount).toBe(3000000);
    expect(sys.shares).toEqual([]);
  });
  it("同一張報價不能轉成兩張訂單", async () => {
    const { error } = await staffA.rpc("convert_quote_to_order", { p_quote: quoteBundle });
    expect(error).not.toBeNull();
  });
  it("成交後的報價不能再加減項目", async () => {
    const { error } = await staffA.rpc("add_quote_item", { p_quote: quoteBundle, p_plan: websitePlan, p_quantity: 1 });
    expect(error).not.toBeNull();
  });
});

describe("驗收 ②：改價不影響舊訂單", () => {
  it("網站改價 45,000、分潤改 30% 之後，舊訂單金額與分潤不變；新報價用新價格", async () => {
    await ownerA.from("price_plans").update({ amount: 4500000 }).eq("id", websitePlan);
    await ownerA.from("revenue_share_rules").update({ value: 3000 }).eq("product_id", website);
    const { data: o } = await admin.from("orders").select("total").eq("id", orderBundle).single();
    expect(o!.total).toBe(6980000);
    const { data: item } = await admin.from("order_items").select("unit_amount, allocations").eq("order_id", orderBundle).single();
    expect(item!.unit_amount).toBe(6980000);
    const web = (item!.allocations as Alloc[]).find((a) => a.name === "品牌網站")!;
    expect(web.amount).toBe(3980000);
    expect(web.shares[0].value).toBe(5000);

    const { data: q2 } = await staffA.from("quotes").insert({ tenant_id: tA, customer_id: custA, created_by: uStaffA }).select("id").single();
    await staffA.rpc("add_quote_item", { p_quote: q2!.id, p_plan: websitePlan, p_quantity: 1 });
    const { data: qi } = await staffA.from("quote_items").select("line_total").eq("quote_id", q2!.id).single();
    expect(qi!.line_total).toBe(4500000);
  });
});

describe("優惠快照", () => {
  it("方案三報價自動套用優惠價 39,990，記下優惠名稱", async () => {
    const { data: q } = await staffA.from("quotes").insert({ tenant_id: tA, customer_id: custA, created_by: uStaffA }).select("id").single();
    await staffA.rpc("add_quote_item", { p_quote: q!.id, p_plan: plan3, p_quantity: 1 });
    const { data: qi } = await staffA.from("quote_items").select("unit_amount, discount_amount, line_total, promotion_name").eq("quote_id", q!.id).single();
    expect(qi).toEqual({ unit_amount: 4980000, discount_amount: 981000, line_total: 3999000, promotion_name: "限時優惠" });
  });
});

describe("收款", () => {
  it("員工可以登記收款，但不能確認", async () => {
    const { data: p, error } = await staffA.from("payments").insert({ tenant_id: tA, order_id: orderBundle, kind: "deposit", amount: 2000000, account_last5: "12345", recorded_by: uStaffA }).select("id").single();
    expect(error).toBeNull();
    const { data } = await staffA.from("payments").update({ status: "confirmed" }).eq("id", p!.id).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("員工不能直接登記成「已確認」", async () => {
    const { error } = await staffA.from("payments").insert({ tenant_id: tA, order_id: orderBundle, amount: 100, recorded_by: uStaffA, status: "confirmed" });
    expect(error).not.toBeNull();
  });
  it("店長確認訂金 → 訂單變「部分付款」；再確認尾款 → 「已付清」", async () => {
    const { data: dep } = await admin.from("payments").select("id").eq("order_id", orderBundle).single();
    await managerA.from("payments").update({ status: "confirmed" }).eq("id", dep!.id);
    let { data: o } = await admin.from("orders").select("status, paid_total").eq("id", orderBundle).single();
    expect(o).toEqual({ status: "partial", paid_total: 2000000 });
    const { data: fin } = await staffA.from("payments").insert({ tenant_id: tA, order_id: orderBundle, kind: "final", amount: 4980000, recorded_by: uStaffA }).select("id").single();
    await ownerA.from("payments").update({ status: "confirmed" }).eq("id", fin!.id);
    ({ data: o } = await admin.from("orders").select("status, paid_total").eq("id", orderBundle).single());
    expect(o).toEqual({ status: "paid", paid_total: 6980000 });
    const { data: pay } = await admin.from("payments").select("confirmed_by, confirmed_at").eq("id", fin!.id).single();
    expect(pay!.confirmed_by).toBe(uOwnerA);
    expect(pay!.confirmed_at).not.toBeNull();
  });
  it("登入者不能直接改訂單金額或狀態", async () => {
    const { error } = await ownerA.from("orders").update({ total: 1, status: "paid" }).eq("id", orderBundle);
    expect(error).not.toBeNull();
  });
  it("已收款的訂單不能取消", async () => {
    const { error } = await ownerA.rpc("cancel_order", { p_order: orderBundle });
    expect(error).not.toBeNull();
  });
});

describe("報價與訂單：跨商家隔離", () => {
  beforeAll(async () => {
    const { data: q } = await ownerB.from("quotes").insert({ tenant_id: tB, customer_id: custB, created_by: uOwnerB }).select("id").single();
    const { data: p } = await ownerB.from("products").insert({ tenant_id: tB, name: "B 商品" }).select("id").single();
    const { data: pl } = await ownerB.from("price_plans").insert({ tenant_id: tB, product_id: p!.id, name: "原價", billing: "one_time", amount: 100000 }).select("id").single();
    await ownerB.rpc("add_quote_item", { p_quote: q!.id, p_plan: pl!.id });
    const { data: o } = await ownerB.rpc("convert_quote_to_order", { p_quote: q!.id });
    orderB = o as string;
  });
  for (const t of ["quotes", "quote_items", "orders", "order_items", "payments"]) {
    it(`A 老闆查 ${t} → 拿不到 B 商家的資料`, async () => {
      const { data, error } = await ownerA.from(t).select("tenant_id");
      expect(error).toBeNull();
      expect((data ?? []).some((r: { tenant_id: string }) => r.tenant_id === tB)).toBe(false);
    });
  }
  it("沒有登入的人什麼都查不到", async () => {
    const c = anon();
    for (const t of ["quotes", "orders", "payments"]) expect((await c.from(t).select("*")).data ?? []).toEqual([]);
  });
  it("A 老闆幫 B 的訂單登記收款 → 被拒絕", async () => {
    const { error } = await ownerA.from("payments").insert({ tenant_id: tB, order_id: orderB, amount: 100, recorded_by: uOwnerA });
    expect(error).not.toBeNull();
  });
  it("A 老闆用 A 的報價加入 B 的價格方案 → 被拒絕", async () => {
    const { data: pl } = await admin.from("price_plans").select("id").eq("tenant_id", tB).limit(1).single();
    const { data: q } = await ownerA.from("quotes").insert({ tenant_id: tA, customer_id: custA, created_by: uOwnerA }).select("id").single();
    const { error } = await ownerA.rpc("add_quote_item", { p_quote: q!.id, p_plan: pl!.id });
    expect(error).not.toBeNull();
  });
  it("A 老闆把 B 的報價轉成訂單 → 被拒絕", async () => {
    const { data: q } = await ownerB.from("quotes").insert({ tenant_id: tB, customer_id: custB, created_by: uOwnerB }).select("id").single();
    const { error } = await ownerA.rpc("convert_quote_to_order", { p_quote: q!.id });
    expect(error).not.toBeNull();
  });
  it("A 老闆替 B 的客人開報價 → 被拒絕", async () => {
    const { error } = await ownerA.from("quotes").insert({ tenant_id: tA, customer_id: custB, created_by: uOwnerA });
    expect(error).not.toBeNull();
  });
  it("登入者不能直接寫入報價明細或訂單（只能經由系統計算）", async () => {
    const { error: e1 } = await ownerA.from("quote_items").insert({ tenant_id: tA, quote_id: quoteBundle, name: "x", billing: "one_time", unit_amount: 1, line_total: 1 });
    const { error: e2 } = await ownerA.from("orders").insert({ tenant_id: tA, customer_id: custA, total: 1 });
    expect(e1).not.toBeNull(); expect(e2).not.toBeNull();
  });
  it("店長看不到分潤快照函式（不能直接呼叫）", async () => {
    const { error } = await managerA.rpc("share_snapshot", { p_tenant: tA, p_product: website, p_day: taipeiDate(0) });
    expect(error).not.toBeNull();
  });
});

describe("客戶時間軸", () => {
  it("報價、訂單、收款都自動出現在客戶時間軸", async () => {
    const { data: ev } = await ownerA.from("customer_events").select("kind, summary").eq("customer_id", custA).order("id");
    const s = ev!.map((e) => e.summary).join("｜");
    expect(s).toContain("建立報價");
    expect(s).toContain("報價成交");
    expect(s).toContain("建立訂單");
    expect(s).toContain("確認收款 NT$49,800");
    expect(s).toContain("訂單已付清");
  });
});

describe("案件追蹤：25 個工作天（只跳過六日）、交付進度、成本、每月損益", () => {
  it("12/25 簽約 → 從 12/26 開始算 25 個工作天（跳過六日）＝ 2027/01/29", async () => {
    const { data } = await ownerA.rpc("add_work_days", { p_tenant: tA, p_start: "2026-12-25", p_days: 25 });
    expect(data).toBe("2027-01-29");
  });
  let manual: string;
  it("手動新增案件：金額、簽約日、交付內容 → 自動算出期限與交付進度", async () => {
    const { data: id, error } = await staffA.rpc("create_manual_order", {
      p_customer: custA, p_title: "品牌短影音｜方案三（舊客續約）", p_amount: 3999000, p_signed_on: "2026-12-25", p_work_days: 25,
      p_deliverables: [{ label: "短影音", qty: 30 }, { label: "圖文", qty: 30 }],
    });
    expect(error).toBeNull();
    manual = id as string;
    const { data: o } = await staffA.from("orders").select("total, signed_on, due_on, title").eq("id", manual).single();
    expect(o).toEqual({ total: 3999000, signed_on: "2026-12-25", due_on: "2027-01-29", title: "品牌短影音｜方案三（舊客續約）" });
    const { data: d } = await staffA.from("order_deliverables").select("label, target_qty").eq("order_id", manual).order("sort_order");
    expect(d).toEqual([{ label: "短影音", target_qty: 30 }, { label: "圖文", target_qty: 30 }]);
  });
  it("員工可以更新交付進度（已排程、已發布）", async () => {
    const { data } = await staffA.from("order_deliverables").update({ scheduled_qty: 12, done_qty: 8 }).eq("order_id", manual).eq("label", "短影音").select("scheduled_qty, done_qty");
    expect(data).toEqual([{ scheduled_qty: 12, done_qty: 8 }]);
  });
  it("商品設定交付內容 → 報價成交後自動變成案件的交付進度（× 數量）", async () => {
    const { data: p } = await ownerA.from("products").select("id").eq("name", "品牌短影音｜方案三").single();
    await ownerA.from("products").update({ deliverables: [{ label: "短影音", qty: 30 }, { label: "客製化圖文", qty: 30 }] }).eq("id", p!.id);
    const { data: q } = await staffA.from("quotes").insert({ tenant_id: tA, customer_id: custA, created_by: uStaffA }).select("id").single();
    await staffA.rpc("add_quote_item", { p_quote: q!.id, p_plan: plan3, p_quantity: 2 });
    const { data: oid } = await staffA.rpc("convert_quote_to_order", { p_quote: q!.id, p_service_start: "2026-12-25" });
    const { data: d } = await staffA.from("order_deliverables").select("label, target_qty").eq("order_id", oid as string).order("label");
    expect(d).toEqual([{ label: "客製化圖文", target_qty: 60 }, { label: "短影音", target_qty: 60 }]);
    const { data: o } = await staffA.from("orders").select("due_on, work_days").eq("id", oid as string).single();
    expect(o).toEqual({ due_on: "2027-01-29", work_days: 25 });
  });
  it("員工看不到、也不能記成本；老闆可以", async () => {
    const { error: e1 } = await staffA.from("order_costs").insert({ tenant_id: tA, order_id: manual, category: "外包", amount: 500000, recorded_by: uStaffA });
    expect(e1).not.toBeNull();
    const { error: e2 } = await ownerA.from("order_costs").insert({ tenant_id: tA, order_id: manual, category: "外包剪輯", amount: 800000, spent_on: taipeiDate(0), recorded_by: uOwnerA });
    expect(e2).toBeNull();
    expect((await staffA.from("order_costs").select("id")).data ?? []).toEqual([]);
  });
  it("每月損益：本月確認收款 69,800 − 成本 8,000 ＝ 61,800；員工看不到", async () => {
    const { data } = await ownerA.rpc("monthly_pnl", { p_tenant: tA, p_month: taipeiDate(0) });
    expect(data![0]).toMatchObject({ income: 6980000, cost: 800000, profit: 6180000 });
    const { data: s } = await staffA.rpc("monthly_pnl", { p_tenant: tA, p_month: taipeiDate(0) });
    expect(s ?? []).toEqual([]);
  });
  it("B 老闆看不到 A 的交付進度與成本，也不能替 A 的客人建案件", async () => {
    expect(((await ownerB.from("order_deliverables").select("tenant_id")).data ?? []).some((r) => r.tenant_id === tA)).toBe(false);
    expect(((await ownerB.from("order_costs").select("tenant_id")).data ?? []).some((r) => r.tenant_id === tA)).toBe(false);
    const { error } = await ownerB.rpc("create_manual_order", { p_customer: custA, p_title: "入侵", p_amount: 1, p_signed_on: null, p_work_days: null });
    expect(error).not.toBeNull();
    const { data } = await ownerB.rpc("monthly_pnl", { p_tenant: tA, p_month: taipeiDate(0) });
    expect(data ?? []).toEqual([]);
  });
});
