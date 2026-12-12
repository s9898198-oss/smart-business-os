/**
 * 準備期：跟均祐企業（社群圖文工作室 deadlines.py）同一套算法。
 * 用均祐企業裡的真實日期當答案（2026-12-12 唯讀備份核對）：
 *   保健食品 11/03 簽、日曆天 → 11/28 到期
 *   車業     11/16 簽、日曆天 → 剩 7 天 12/04、剩 3 天 12/08、到期 12/11、服務到 2027/03/11（方案三 3 個月）
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { dueLabel, parseHolidays, prepStage } from "@/app/app/[slug]/order/labels";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, custA: string, uStaffA: string;

beforeAll(async () => {
  const [oA, sA, oB] = await Promise.all([makeUser("prep-owner-a"), makeUser("prep-staff-a"), makeUser("prep-owner-b")]);
  uStaffA = sA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  const [a, b] = await Promise.all([mk("prep-a"), mk("prep-b")]);
  tA = a;
  await admin.from("tenant_entitlements").insert([a, b].flatMap((t) => ["catalog", "crm", "order"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: a, user_id: oA.id, role_id: owner }, { tenant_id: a, user_id: sA.id, role_id: staff }, { tenant_id: b, user_id: oB.id, role_id: owner },
  ]);
  [ownerA, staffA, ownerB] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false)]);
  custA = (await staffA.from("customers").insert({ tenant_id: a, name: "車業", created_by: uStaffA }).select("id").single()).data!.id;
});

const create = (c: SupabaseClient, extra: Record<string, unknown>) =>
  c.rpc("create_manual_order", { p_customer: custA, p_title: "品牌短影音｜方案三", p_amount: 3999000, p_work_days: 25, p_deliverables: [], ...extra });

describe("準備期算法（與均祐企業一致）", () => {
  it("保健食品：11/03 簽、日曆天 25 天 → 11/28 到期", async () => {
    const { data } = await ownerA.rpc("prep_days", { p_start: "2026-11-03", p_days: 25, p_mode: "calendar", p_holidays: [] });
    expect((data as string[]).at(-1)).toBe("2026-11-28");
  });

  it("車業：11/16 簽、日曆天、方案三 → 剩 7 天 12/04、剩 3 天 12/08、到期 12/11、服務到 2027/03/11", async () => {
    const { data: id, error } = await staffA.rpc("create_manual_order", {
      p_customer: custA, p_title: "品牌短影音｜方案三", p_amount: 3999000, p_signed_on: "2026-11-16", p_work_days: 25, p_deliverables: [],
      p_day_mode: "calendar", p_service_months: 3,
    });
    expect(error).toBeNull();
    const { data: o } = await staffA.from("orders").select("due_on, prep_r7_on, prep_r3_on, service_end_on, day_mode").eq("id", id as string).single();
    expect(o).toEqual({ due_on: "2026-12-11", prep_r7_on: "2026-12-04", prep_r3_on: "2026-12-08", service_end_on: "2027-03-11", day_mode: "calendar" });
  });

  it("工作天：12/25 簽 → 2027/01/29；把 1/1 排休 → 往後延一天到 2/1", async () => {
    const { data: id } = await create(staffA, { p_signed_on: "2026-12-25" });
    const { data: o } = await staffA.from("orders").select("due_on, day_mode").eq("id", id as string).single();
    expect(o).toEqual({ due_on: "2027-01-29", day_mode: "business" });
    await staffA.from("orders").update({ holidays: ["2027-01-01"] }).eq("id", id as string);
    const { data: o2 } = await staffA.from("orders").select("due_on, prep_r7_on, prep_r3_on").eq("id", id as string).single();
    expect(o2).toEqual({ due_on: "2027-02-01", prep_r7_on: "2027-01-21", prep_r3_on: "2027-01-27" });
  });

  it("改成日曆天 → 休假日不再扣，到期日重算", async () => {
    const { data: id } = await create(staffA, { p_signed_on: "2026-12-25", p_holidays: ["2027-01-01"] });
    await staffA.from("orders").update({ day_mode: "calendar" }).eq("id", id as string);
    const { data: o } = await staffA.from("orders").select("due_on").eq("id", id as string).single();
    expect(o!.due_on).toBe("2027-01-19");
  });

  it("報價成交 → 案件自動帶入方案的服務月數，服務期從準備到期日算", async () => {
    const { data: p } = await ownerA.from("products").insert({ tenant_id: tA, name: "方案三" }).select("id").single();
    const { data: pl } = await ownerA.from("price_plans").insert({ tenant_id: tA, product_id: p!.id, name: "原價", billing: "one_time", amount: 4980000, service_months: 3, is_default: true }).select("id").single();
    const { data: q } = await staffA.from("quotes").insert({ tenant_id: tA, customer_id: custA, created_by: uStaffA }).select("id").single();
    await staffA.rpc("add_quote_item", { p_quote: q!.id, p_plan: pl!.id, p_quantity: 1 });
    const { data: oid } = await staffA.rpc("convert_quote_to_order", { p_quote: q!.id, p_service_start: "2026-12-25" });
    const { data: o } = await staffA.from("orders").select("due_on, service_months, service_end_on").eq("id", oid as string).single();
    expect(o).toEqual({ due_on: "2027-01-29", service_months: 3, service_end_on: "2027-04-29" });
  });

  it("剩幾天：依案件的算法計算（日曆天到期日是明天 → 剩 1 天）", async () => {
    const { data } = await ownerA.rpc("prep_days_left", { p_due: taipeiDate(1), p_mode: "calendar", p_holidays: [] });
    expect(data).toBe(1);
    const { data: past } = await ownerA.rpc("prep_days_left", { p_due: taipeiDate(-2), p_mode: "business", p_holidays: [] });
    expect(past).toBe(-2);
  });

  it("B 商家不能替 A 的客人建案件，也看不到 A 的案件", async () => {
    const { error } = await create(ownerB, { p_signed_on: "2026-12-25" });
    expect(error).not.toBeNull();
    expect(((await ownerB.from("orders").select("tenant_id")).data ?? []).some((r) => r.tenant_id === tA)).toBe(false);
  });

  it("算法欄位只能是日曆天或工作天", async () => {
    const { error } = await create(staffA, { p_signed_on: "2026-12-25", p_day_mode: "lunar" });
    expect(error).not.toBeNull();
  });
});

describe("提醒階段（剩 7 天、剩 3 天、當天；已開始營運不報逾期）", () => {
  const o = { due_on: "2026-12-11", prep_r7_on: "2026-12-04", prep_r3_on: "2026-12-08", day_mode: "calendar" };
  it.each([
    ["2026-12-03", 8, "normal"], ["2026-12-04", 7, "r7"], ["2026-12-07", 4, "r7"], ["2026-12-08", 3, "r3"],
    ["2026-12-11", 0, "today"], ["2026-12-12", -1, "overdue"],
  ] as const)("%s（剩 %i）→ %s", (today, left, stage) => {
    expect(prepStage(o, left, today)).toBe(stage);
  });
  it("已開始營運 → 不報逾期，顯示開始日", () => {
    const r = dueLabel(-5, "2026-12-11", { ...o, started_on: "2026-12-02" }, "2026-12-16");
    expect(r.stage).toBe("started");
    expect(r.tone).toBe("ok");
  });
  it("休假日格式：接受 2026/1/1 與逗號、空白，去重排序；格式錯回傳 null", () => {
    expect(parseHolidays("2027/1/1, 2026-12-25 2027-01-01")).toEqual(["2026-12-25", "2027-01-01"]);
    expect(parseHolidays("")).toEqual([]);
    expect(parseHolidays("12/25")).toBeNull();
    expect(parseHolidays("2026-02-30")).toBeNull();
  });
});
