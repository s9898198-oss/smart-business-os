/**
 * 公司費用與訂閱：跟均祐企業 expenses.py／allocate.py 同一套規則；均祐企業公司費用匯入；案件匯入時補記收款。
 * 全部是假資料。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { allocateShared, daysInMonth, nextCharge, serviceWindow, split } from "@/lib/finance/allocate";
import { expensesFile, importExpenses, type ExpensesFile } from "@/lib/legacy/expenses";
import { casesFile, importCases } from "@/lib/legacy/cases";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, userA: string, orderA: string;

beforeAll(async () => {
  const [oA, sA, oB] = await Promise.all([makeUser("exp-owner-a"), makeUser("exp-staff-a"), makeUser("exp-owner-b")]);
  userA = oA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("exp-a"), mk("exp-b")]);
  await admin.from("tenant_entitlements").insert([tA, tB].flatMap((t) => ["crm", "order"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([{ tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner }]);
  [ownerA, staffA, ownerB] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false)]);
  const c = (await admin.from("customers").insert({ tenant_id: tA, name: "車業" }).select("id").single()).data!.id;
  orderA = (await admin.from("orders").insert({ tenant_id: tA, customer_id: c, title: "方案三", signed_on: "2026-11-16", work_days: 25, day_mode: "calendar", service_months: 3 }).select("id").single()).data!.id;
});

const add = (db: SupabaseClient, t: string, o: Record<string, unknown>) => db.rpc("add_company_expense", { p_tenant: t, p_kind: "other", p_vendor: "", p_paid_on: "2026-11-05", p_amount: 100000, ...o });

describe("新增支出", () => {
  it("明細加起來跟總額對不起來 → 整筆不寫入（防止 33,325＋6,665 被加成 79,980）", async () => {
    const before = (await admin.from("company_expenses").select("id", { count: "exact", head: true }).eq("tenant_id", tA)).count;
    const { error } = await add(ownerA, tA, { p_kind: "ad", p_amount: 3999000, p_items: [{ label: "實際媒體費", amount: 3332500 }, { label: "實際媒體費", amount: 3332500 }] });
    expect(error?.message).toContain("對不起來");
    expect((await admin.from("company_expenses").select("id", { count: "exact", head: true }).eq("tenant_id", tA)).count).toBe(before);
  });

  it("廣告廠商抽成：39,990 ÷ 1.2 → 媒體費 33,325、服務費 6,665，兩項加起來等於總額", async () => {
    expect((await admin.rpc("vendor_cut", { p_total: 3999000 })).data).toEqual([{ media: 3332500, fee: 666500 }]);
    const { data: id, error } = await add(ownerA, tA, { p_kind: "ad", p_vendor: "廣告代理", p_amount: 3999000, p_vendor_cut: true });
    expect(error).toBeNull();
    const { data: items } = await ownerA.from("company_expense_items").select("label, amount").eq("expense_id", id as string).order("sort_order");
    expect(items).toEqual([{ label: "實際媒體費", amount: 3332500 }, { label: "廠商服務費", amount: 666500 }]);
  });

  it("選「歸某一個案件」卻沒指定案件會被擋；不能掛到別家的案件", async () => {
    expect((await add(ownerA, tA, { p_allocation: "case" })).error).not.toBeNull();
    expect((await add(ownerB, tB, { p_allocation: "case", p_order: orderA })).error).not.toBeNull();
    expect((await add(ownerA, tA, { p_allocation: "case", p_order: orderA, p_amount: 50000, p_paid_on: "2026-12-03" })).error).toBeNull();
  });

  it("當月公司費用：只算已付；儲值、預計扣款、作廢都不算；淨利扣掉公司費用", async () => {
    const m = "2027-01-15";
    await add(ownerA, tA, { p_kind: "subscription", p_paid_on: "2027-01-03", p_amount: 69000 });
    await add(ownerA, tA, { p_kind: "topup", p_paid_on: "2027-01-04", p_amount: 1000000 });
    await add(ownerA, tA, { p_kind: "subscription", p_paid_on: "2027-01-20", p_amount: 99000, p_status: "expected" });
    const { data: v } = await add(ownerA, tA, { p_paid_on: "2027-01-05", p_amount: 300000 });
    await ownerA.from("company_expenses").update({ status: "void" }).eq("id", v as string);
    const { data: pnl } = await ownerA.rpc("monthly_pnl", { p_tenant: tA, p_month: m });
    expect(pnl![0]).toMatchObject({ company: 69000, profit: -69000 });
  });
});

describe("修改支出（業主 12/17：輸入錯了要能改）", () => {
  it("日期、歸屬、備註、狀態可以直接改；金額不能直接改，要作廢舊的換成正確一筆，當月只算新的", async () => {
    const m = "2027-03-01";
    const { data: id } = await add(ownerA, tA, { p_vendor: "打錯的", p_paid_on: "2027-03-05", p_amount: 9999900 });
    // 直接改：日期、備註、歸屬
    const { data: upd, error: e1 } = await ownerA.from("company_expenses").update({ paid_on: "2027-03-06", note: "改備註", allocation: "case", order_id: orderA }).eq("id", id as string).select("paid_on, note, allocation");
    expect(e1).toBeNull();
    expect(upd).toEqual([{ paid_on: "2027-03-06", note: "改備註", allocation: "case" }]);
    // 金額、廠商不能直接改（明細要等於總額，只能透過新增支出）
    expect((await ownerA.from("company_expenses").update({ amount: 100 }).eq("id", id as string)).error).not.toBeNull();
    expect((await ownerA.from("company_expenses").update({ vendor: "x" }).eq("id", id as string)).error).not.toBeNull();
    // 更正：作廢舊的（備註標已更正）＋記正確的一筆
    expect((await ownerA.from("company_expenses").update({ status: "void", note: "已更正：改備註" }).eq("id", id as string).neq("status", "void").select("id")).data).toHaveLength(1);
    expect((await add(ownerA, tA, { p_vendor: "正確的", p_paid_on: "2027-03-06", p_amount: 99900 })).error).toBeNull();
    expect((await ownerA.rpc("monthly_pnl", { p_tenant: tA, p_month: m })).data![0]).toMatchObject({ company: 99900 });
    // 已作廢的不會被再作廢一次（重複送出不會出錯帳）
    expect((await ownerA.from("company_expenses").update({ status: "void" }).eq("id", id as string).neq("status", "void").select("id")).data).toHaveLength(0);
  });

  it("員工、別家改不了", async () => {
    const { data: id } = await add(ownerA, tA, { p_paid_on: "2027-03-07", p_amount: 50000 });
    expect((await staffA.from("company_expenses").update({ note: "x" }).eq("id", id as string).select("id")).data ?? []).toEqual([]);
    expect((await ownerB.from("company_expenses").update({ status: "void" }).eq("id", id as string).select("id")).data ?? []).toEqual([]);
    expect((await admin.from("company_expenses").select("status, note").eq("id", id as string).single()).data).toEqual({ status: "paid", note: "" });
  });
});

describe("權限", () => {
  it("員工、別家都看不到公司費用；也不能直接塞資料（只能透過新增支出）", async () => {
    expect((await staffA.from("company_expenses").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await ownerB.from("company_expenses").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await ownerB.from("company_expense_items").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await add(staffA, tA, {})).error).not.toBeNull();
    expect((await add(ownerB, tA, {})).error).not.toBeNull();
    expect((await ownerA.from("company_expenses").insert({ tenant_id: tA, kind: "other", paid_on: "2026-11-05", amount: 100 })).error).not.toBeNull();
    expect((await staffA.rpc("monthly_pnl", { p_tenant: tA, p_month: "2027-01-01" })).data ?? []).toEqual([]);
  });

  it("訂閱：老闆可以新增、改；員工、別家看不到也改不了；不能改金額以外的搬遷編號", async () => {
    const { data: s, error } = await ownerA.from("company_subscriptions").insert({ tenant_id: tA, name: "Canva", vendor: "Canva", amount: 39000, charge_day: 8, created_by: userA }).select("id").single();
    expect(error).toBeNull();
    expect((await staffA.from("company_subscriptions").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await ownerB.from("company_subscriptions").update({ amount: 1 }).eq("id", s!.id).select("id")).data ?? []).toEqual([]);
    expect((await ownerA.from("company_subscriptions").update({ legacy_ref: "x" } as never).eq("id", s!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("company_subscriptions").update({ amount: 41000 }).eq("id", s!.id).select("amount").single()).data).toEqual({ amount: 41000 });
  });
});

describe("多案共用分攤（跟均祐企業 allocate.py 一樣）", () => {
  const A = { id: "A", signed_on: "2026-11-03", due_on: "2026-11-28", service_start_on: "2026-12-02", service_end_on: "2027-02-02" };
  const B = { id: "B", signed_on: "2026-11-16", due_on: "2026-12-11", service_start_on: null, service_end_on: "2027-03-11" };
  const C = { id: "C", signed_on: "2026-12-01", due_on: "2026-12-26", service_start_on: null, service_end_on: null };

  it("服務期：手動開始日優先；沒有服務期的用「簽約隔天到準備到期日」，標暫定", () => {
    expect(serviceWindow(A)).toEqual({ start: "2026-12-02", end: "2027-02-02", provisional: false });
    expect(serviceWindow(B)).toEqual({ start: "2026-12-11", end: "2027-03-11", provisional: false });
    expect(serviceWindow(C)).toEqual({ start: "2026-12-02", end: "2026-12-26", provisional: true });
    expect(daysInMonth("2026-12-02", "2027-02-02", "2026-12")).toBe(30);
    expect(daysInMonth("2026-12-11", "2027-03-11", "2026-12")).toBe(21);
  });

  it("按當月服務天數攤，最大餘數法，加起來一分不差", () => {
    const { rows, unallocated } = allocateShared([{ id: "e", amount: 100001, paid_on: "2026-12-15" }], [A, B, C]);
    expect(unallocated).toEqual([]);
    expect(rows.map((r) => [r.orderId, r.days, r.provisional])).toEqual([["A", 30, false], ["B", 21, false], ["C", 25, true]]);
    expect(rows.reduce((a, r) => a + r.amount, 0)).toBe(100001);
    expect(split(100, [1, 1, 1])).toEqual([34, 33, 33]);
    expect(split(1, [0, 0])).toEqual([0, 0]);
  });

  it("當月沒有服務中的案件 → 留在公司費用，不攤", () => {
    const { rows, unallocated } = allocateShared([{ id: "e", amount: 5000, paid_on: "2026-10-05" }], [A, B, C]);
    expect(rows).toEqual([]);
    expect(unallocated[0].reason).toContain("2026-10");
  });

  it("訂閱下一次扣款日：當天算、月底不夠天用月底、年繳看開始月份", () => {
    expect(nextCharge(8, "monthly", null, "2026-12-08")).toBe("2026-12-08");
    expect(nextCharge(8, "monthly", null, "2026-12-09")).toBe("2027-01-08");
    expect(nextCharge(31, "monthly", null, "2027-02-01")).toBe("2027-02-28");
    expect(nextCharge(15, "yearly", "2026-03-15", "2026-12-12")).toBe("2027-03-15");
    expect(nextCharge(null, "monthly", null, "2026-12-12")).toBeNull();
  });
});

describe("均祐企業公司費用匯入", () => {
  const file = (): ExpensesFile => expensesFile.parse({
    kind: "junyo-expenses", version: 1, counts: { subscriptions: 1, payments: 5, paid_amount: 4068000 },
    subscriptions: [{ ref: "s1", name: "剪輯軟體", vendor: "某軟體", amount: 69000, cycle: "monthly", charge_day: 3, started_on: "2026-10-03", status: "active", assumed: false, note: "" }],
    payments: [
      { ref: "p1", kind: "ad", vendor: "廣告代理", paid_on: "2026-12-01", amount: 3999000, status: "paid", allocation: "case", case_ref: "old-car", subscription_ref: null, assumed: false, note: "",
        items: [{ label: "實際媒體費", amount: 3332500, note: "" }, { label: "廠商服務費", amount: 666500, note: "" }] },
      { ref: "p2", kind: "subscription", vendor: "某軟體", paid_on: "2026-12-03", amount: 69000, status: "paid", allocation: "shared", case_ref: null, subscription_ref: "s1", assumed: false, note: "", items: [] },
      { ref: "p3", kind: "subscription", vendor: "某軟體", paid_on: "2027-01-03", amount: 69000, status: "expected", allocation: "shared", case_ref: null, subscription_ref: "s1", assumed: true, note: "", items: [] },
      { ref: "p4", kind: "topup", vendor: "廣告帳戶", paid_on: "2026-12-02", amount: 500000, status: "paid", allocation: "company", case_ref: null, subscription_ref: null, assumed: false, note: "", items: [] },
      { ref: "p5", kind: "other", vendor: "加錯的", paid_on: "2026-12-05", amount: 3999000, status: "paid", allocation: "company", case_ref: null, subscription_ref: null, assumed: false, note: "",
        items: [{ label: "a", amount: 3332500, note: "" }, { label: "b", amount: 3332500, note: "" }] },
    ],
  });

  it("預覽不寫入；歸某一案但案件還沒搬 → 先歸公司並註明；明細對不起來的列出來不匯", async () => {
    const r = await importExpenses(admin, tB, userA, file(), true);
    expect(r).toMatchObject({ subscriptions: { added: 1 }, payments: { added: 4, caseMissing: 1, bad: ["加錯的 2026-12-05"] }, bos: null });
    expect((await admin.from("company_expenses").select("id").eq("tenant_id", tB)).data).toEqual([]);
  });

  it("匯入：案件找得到就歸那一案；已付合計（不含儲值、預計）兩邊一致；再匯一次不重複", async () => {
    const cases = casesFile.parse({ kind: "junyo-cases", version: 1, counts: { cases: 1, items: 0 }, skipped: [], items: [], account_links: [],
      cases: [{ ref: "old-car", brand: "車業乙", signed: "2026-11-16", mode: "calendar", holidays: [], work_days: 25, due: "2026-12-11", r7: "2026-12-04", r3: "2026-12-08", service_start: "2026-12-11", service_end: "2027-03-11", service_manual: false, service_months: 3, amount_minor: 3999000, title: "方案三", deliverables: [], done: false, note: "" }] });
    await importCases(admin, tB, userA, cases, false);
    const r = await importExpenses(admin, tB, userA, file(), false);
    expect(r).toMatchObject({ subscriptions: { added: 1, existed: 0 }, payments: { added: 4, existed: 0, caseMissing: 0 }, bos: { paidAmount: 4068000 } });
    const { data: ad } = await admin.from("company_expenses").select("allocation, order_id, company_expense_items(amount)").eq("tenant_id", tB).eq("legacy_ref", "p1").single();
    expect(ad!.allocation).toBe("case");
    expect(ad!.order_id).not.toBeNull();
    const { data: sub } = await admin.from("company_expenses").select("subscription_id").eq("tenant_id", tB).eq("legacy_ref", "p2").single();
    expect(sub!.subscription_id).not.toBeNull();
    const again = await importExpenses(admin, tB, userA, file(), false);
    expect(again).toMatchObject({ subscriptions: { added: 0, existed: 1 }, payments: { added: 0, existed: 4 }, bos: { paidAmount: 4068000 } });
    const { data: pnl } = await ownerB.rpc("monthly_pnl", { p_tenant: tB, p_month: "2026-12-01" });
    expect(pnl![0].company).toBe(3999000 + 69000);
  });
});

describe("案件匯入時補記收款", () => {
  it("勾選時補一筆全額、已確認的收款：案件變已收款，收入算在簽約那個月；再匯不會重複補；沒勾就不補", async () => {
    const one = (ref: string, brand: string) => ({ ref, brand, signed: "2026-10-20", mode: "calendar", holidays: [], work_days: 25, due: "2026-11-14", r7: null, r3: null, service_start: null, service_end: null, service_manual: false, service_months: 2, amount_minor: 2380000, title: "方案二", deliverables: [], done: false, note: "" });
    const f = casesFile.parse({ kind: "junyo-cases", version: 1, counts: { cases: 1, items: 0 }, skipped: [], items: [], account_links: [], cases: [one("pay-1", "玩具店丙")] });
    expect((await importCases(admin, tB, userA, f, true, { recordPayments: true })).payments).toBe(1);
    const r = await importCases(admin, tB, userA, f, false, { recordPayments: true });
    expect(r.payments).toBe(1);
    const { data: o } = await admin.from("orders").select("paid_total, status, paid_at").eq("id", r.cases[0].orderId!).single();
    expect(o).toMatchObject({ paid_total: 2380000, status: "paid" });
    expect(new Date(o!.paid_at as string).toISOString()).toBe("2026-10-20T04:00:00.000Z");
    const { data: pnl } = await ownerB.rpc("monthly_pnl", { p_tenant: tB, p_month: "2026-10-01" });
    expect(pnl![0]).toMatchObject({ income: 2380000, paid_orders: 1 });
    expect((await importCases(admin, tB, userA, f, false, { recordPayments: true })).payments).toBe(0);
    expect((await admin.from("payments").select("id", { count: "exact", head: true }).eq("order_id", r.cases[0].orderId!)).count).toBe(1);

    const g = casesFile.parse({ kind: "junyo-cases", version: 1, counts: { cases: 1, items: 0 }, skipped: [], items: [], account_links: [], cases: [one("pay-2", "通訊行丁")] });
    const r2 = await importCases(admin, tB, userA, g, false);
    expect(r2.payments).toBe(0);
    expect((await admin.from("orders").select("paid_total").eq("id", r2.cases[0].orderId!).single()).data).toEqual({ paid_total: 0 });
  });
});
