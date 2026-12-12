/**
 * 經營數字明細（業主 12/13：今日總覽每個數字都能點進去看細項、看怎麼算）
 * 明細加總一定要等於 monthly_pnl（今日總覽上的數字）；月份邊界用台北時間；員工、別家讀不到。
 * 全部是假資料。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { casesByMonth, loadMonthDetail, monthBounds, shiftMonth } from "@/lib/finance/month-detail";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, userA: string, oNov: string, oDec: string;

beforeAll(async () => {
  const [oA, sA, oB] = await Promise.all([makeUser("md-owner-a"), makeUser("md-staff-a"), makeUser("md-owner-b")]);
  userA = oA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("md-a"), mk("md-b")]);
  await admin.from("tenant_entitlements").insert([tA, tB].flatMap((t) => ["crm", "order"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([{ tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner }]);
  [ownerA, staffA, ownerB] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false)]);
  const c = (await admin.from("customers").insert({ tenant_id: tA, name: "車業" }).select("id").single()).data!.id;
  const order = async (title: string, signed: string, total: number, status = "pending") =>
    (await admin.from("orders").insert({ tenant_id: tA, customer_id: c, title, signed_on: signed, work_days: 25, day_mode: "calendar", service_months: 3, total, status }).select("id").single()).data!.id as string;
  oNov = await order("十一月案", "2026-11-16", 3999000);
  oDec = await order("十二月案", "2026-12-01", 4500000);
  await order("十二月最後一天", "2026-12-31", 100000);
  await order("取消的", "2026-12-10", 999900, "cancelled");

  const pay = (order_id: string, amount: number, status: string, confirmed_at: string | null) =>
    ({ tenant_id: tA, order_id, amount, status, confirmed_at, kind: "full", method: "transfer", recorded_by: userA });
  await admin.from("payments").insert([
    pay(oNov, 3999000, "confirmed", "2026-12-01T00:10:00+08:00"),   // 12/1 凌晨（UTC 還是 11/30）→ 算 12 月
    pay(oDec, 2000000, "confirmed", "2026-12-31T23:50:00+08:00"),   // 12/31 深夜（UTC 已經是 12/31 15:50）→ 算 12 月
    pay(oDec, 2500000, "confirmed", "2027-01-01T00:05:00+08:00"),   // 1/1 凌晨 → 算 1 月
    pay(oDec, 123400, "pending", null),                             // 還沒確認 → 不算
  ]);
  await admin.from("order_costs").insert([
    { tenant_id: tA, order_id: oDec, spent_on: "2026-12-05", category: "外包", amount: 800000, status: "active", recorded_by: userA },
    { tenant_id: tA, order_id: oDec, spent_on: "2026-12-06", category: "拍攝", amount: 50000, status: "void", recorded_by: userA },
  ]);
  const add = (o: Record<string, unknown>) => ownerA.rpc("add_company_expense", { p_tenant: tA, p_kind: "subscription", p_vendor: "Claude", p_paid_on: "2026-12-03", p_amount: 332600, ...o });
  for (const r of await Promise.all([
    add({}),
    add({ p_kind: "ad", p_vendor: "廣告代理", p_amount: 3999000, p_vendor_cut: true, p_allocation: "case", p_order: oNov }),
    add({ p_kind: "topup", p_vendor: "Meta 儲值", p_amount: 1000000 }),
    add({ p_vendor: "Canva", p_paid_on: "2026-12-20", p_amount: 39000, p_status: "expected" }),
  ])) expect(r.error).toBeNull();
});

describe("月份工具", () => {
  it("上下個月、跨年、月份邊界用台北時間", () => {
    expect(shiftMonth("2026-12", 1)).toBe("2027-01");
    expect(shiftMonth("2027-01", -1)).toBe("2026-12");
    expect(monthBounds("2026-12")).toEqual({ from: "2026-12-01", to: "2027-01-01", fromTs: "2026-12-01T00:00:00+08:00", toTs: "2027-01-01T00:00:00+08:00" });
  });

  it("每月案件：依簽約日數，取消不算，從最早有案件的月份排到這個月，新的在前，中間沒案件的月份顯示 0", () => {
    const o = (signed_on: string | null, total: number, status = "pending", created_at = "2026-10-01T03:00:00Z") => ({ signed_on, total, status, created_at });
    expect(casesByMonth([o("2026-10-05", 100), o("2026-12-01", 200), o("2026-12-20", 300), o("2026-12-21", 999, "cancelled"), o(null, 50, "pending", "2026-11-30T17:00:00Z")], "2026-12")).toEqual([
      { month: "2026-12", count: 3, total: 550 },   // 沒有簽約日的看建立日（台北 12/1 01:00）
      { month: "2026-11", count: 0, total: 0 },
      { month: "2026-10", count: 1, total: 100 },
    ]);
    expect(casesByMonth([], "2026-12")).toEqual([{ month: "2026-12", count: 0, total: 0 }]);
    expect(casesByMonth([o("2025-01-01", 1)], "2026-12")).toHaveLength(12);
  });
});

describe("經營數字明細", () => {
  it("明細加總＝今日總覽（monthly_pnl）：收款、案件成本、公司費用、新簽案件都對得上；不該算的不算", async () => {
    const d = await loadMonthDetail(ownerA, tA, "2026-12");
    const { data } = await ownerA.rpc("monthly_pnl", { p_tenant: tA, p_month: "2026-12-01" });
    const p = data![0];
    expect(d.totals).toEqual({ income: Number(p.income), cost: Number(p.cost), company: Number(p.company), orders: p.new_orders, gross: Number(p.income) - Number(p.cost), profit: Number(p.profit) });
    expect(d.totals).toEqual({ income: 3999000 + 2000000, cost: 800000, company: 332600 + 3999000, orders: 2, gross: 5199000, profit: 5199000 - 4331600 });
    expect(d.income.map((x) => [x.on, x.order?.title])).toEqual([["2026-12-01", "十一月案"], ["2026-12-31", "十二月案"]]);
    expect(d.cost.map((x) => x.category)).toEqual(["外包"]);
    expect(d.company.map((x) => [x.vendor, x.allocation, x.order?.title ?? null]).sort()).toEqual([["Claude", "company", null], ["廣告代理", "case", "十一月案"]]);
    expect(d.orders.map((x) => [x.on, x.order.title, x.order.customer])).toEqual([["2026-12-01", "十二月案", "車業"], ["2026-12-31", "十二月最後一天", "車業"]]);

    const jan = await loadMonthDetail(ownerA, tA, "2027-01");
    expect(jan.totals).toMatchObject({ income: 2500000, cost: 0, company: 0, orders: 0 });
    const nov = await loadMonthDetail(ownerA, tA, "2026-11");
    expect(nov.totals).toMatchObject({ income: 0, orders: 1 });
  });

  it("員工（沒有看營收權限）只讀得到收款與案件，成本、公司費用讀不到；別家什麼都讀不到", async () => {
    const s = await loadMonthDetail(staffA, tA, "2026-12");
    expect(s.cost).toEqual([]);
    expect(s.company).toEqual([]);
    const b = await loadMonthDetail(ownerB, tA, "2026-12");
    expect(b.totals).toEqual({ income: 0, cost: 0, company: 0, orders: 0, gross: 0, profit: 0 });
  });
});
