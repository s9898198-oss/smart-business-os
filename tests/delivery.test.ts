/**
 * 交付逐件紀錄＋案件搬遷：交付數字自動從社群排程與逐件紀錄算；均祐企業案件匯入（先預覽、不重複、日期對得上）。
 * 全部是假資料。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { casesFile, importCases, type CasesFile } from "@/lib/legacy/cases";

let ownerA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, userA: string, orderA: string, accA: string, accA2: string;

const deliv = async (order: string) => {
  const { data } = await admin.from("order_deliverables").select("label, target_qty, scheduled_qty, done_qty, auto_source").eq("order_id", order).order("sort_order");
  return Object.fromEntries((data ?? []).map((d) => [d.label, { s: d.scheduled_qty, d: d.done_qty, auto: d.auto_source }]));
};
let n = 0;
async function post(t: string, at: string, targets: [string, string][], status = "scheduled") {
  const { data: p } = await admin.from("social_posts").insert({ tenant_id: t, provider: "postforme", external_id: `p${n++}-${Date.now()}`, caption: "假貼文", scheduled_at: at, status }).select("id").single();
  await admin.from("social_post_targets").insert(targets.map(([account_id, result]) => ({ tenant_id: t, post_id: p!.id, account_id, result })));
  return p!.id as string;
}

beforeAll(async () => {
  const [oA, oB] = await Promise.all([makeUser("dlv-owner-a"), makeUser("dlv-owner-b")]);
  userA = oA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("dlv-a"), mk("dlv-b")]);
  await admin.from("tenant_entitlements").insert([tA, tB].flatMap((t) => ["crm", "order", "social"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const owner = await roleId("owner");
  await admin.from("memberships").insert([{ tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tB, user_id: oB.id, role_id: owner }]);
  [ownerA, ownerB] = await Promise.all([signIn(oA, false), signIn(oB, false)]);
  const c = (await admin.from("customers").insert({ tenant_id: tA, name: "玩具店" }).select("id").single()).data!.id;
  orderA = (await admin.from("orders").insert({ tenant_id: tA, customer_id: c, title: "方案三", signed_on: "2026-11-14", work_days: 25, day_mode: "calendar", service_months: 3 }).select("id").single()).data!.id;
  await admin.from("order_deliverables").insert([{ tenant_id: tA, order_id: orderA, label: "短影音", target_qty: 30, sort_order: 1 }, { tenant_id: tA, order_id: orderA, label: "圖文", target_qty: 30, sort_order: 2 }]);
  [accA, accA2] = await Promise.all(["spc_toy", "spc_toy_fb"].map(async (x) => (await admin.from("social_accounts").insert({ tenant_id: tA, provider: "postforme", external_id: x, username: x }).select("id").single()).data!.id as string));
});

describe("服務期", () => {
  it("服務開始日空白＝準備到期日；手動設定服務開始日時從那天起算（均祐企業保健食品 12/02 → 2/02）", async () => {
    const { data: o } = await admin.from("orders").select("due_on, service_end_on").eq("id", orderA).single();
    expect(o).toEqual({ due_on: "2026-12-09", service_end_on: "2027-03-09" });
    const c = (await admin.from("customers").insert({ tenant_id: tA, name: "保健食品" }).select("id").single()).data!.id;
    const { data: o2 } = await admin.from("orders").insert({ tenant_id: tA, customer_id: c, title: "代操", signed_on: "2026-11-03", work_days: 25, day_mode: "calendar", service_months: 2, service_start_on: "2026-12-02" }).select("id, due_on, service_end_on").single();
    expect(o2).toMatchObject({ due_on: "2026-11-28", service_end_on: "2027-02-02" });
    const { data: o3 } = await ownerA.from("orders").update({ service_start_on: null }).eq("id", o2!.id).select("service_end_on").single();
    expect(o3!.service_end_on).toBe("2027-01-28");
  });
});

describe("交付數字自動計算", () => {
  it("帳號綁到案件 → 圖文改成自動：服務期內才算、一篇投兩個帳號只算一篇、成功才算完成、失敗不算", async () => {
    await post(tA, "2026-12-10T03:00:00Z", [[accA, "success"]], "published");
    await post(tA, "2026-12-20T03:00:00Z", [[accA, "pending"], [accA2, "pending"]]);          // 投兩個帳號
    await post(tA, "2026-12-21T03:00:00Z", [[accA, "failed"]], "failed");
    await post(tA, "2027-03-09T15:30:00Z", [[accA, "pending"]]);                               // 台灣 3/9 23:30，服務期最後一天，算
    await post(tA, "2027-03-09T16:30:00Z", [[accA, "pending"]]);                               // 台灣 3/10 00:30，超過服務期，不算
    expect((await deliv(orderA))["圖文"]).toEqual({ s: 0, d: 0, auto: "" });
    await admin.from("social_accounts").update({ order_id: orderA }).in("id", [accA, accA2]);
    expect((await deliv(orderA))["圖文"]).toEqual({ s: 3, d: 1, auto: "social" });
    expect((await deliv(orderA))["短影音"]).toEqual({ s: 0, d: 0, auto: "" });
  });

  it("社群同步後重算（refresh_tenant_delivery）", async () => {
    await post(tA, "2027-01-05T03:00:00Z", [[accA, "pending"]]);
    await admin.rpc("refresh_tenant_delivery", { p_tenant: tA });
    expect((await deliv(orderA))["圖文"]).toMatchObject({ s: 4, d: 1 });
  });

  it("用其他方式交付的短影音逐件記：今天交的算完成、排定日期還沒到的只算已排、還沒交的不算；同標題（大小寫、空白不同）只算一件", async () => {
    const add = (title: string, delivered_on: string | null) => ownerA.from("delivery_items").insert({ tenant_id: tA, order_id: orderA, kind: "video", title, delivered_on, how: delivered_on ? "other" : "", created_by: userA });
    expect((await add("第 1 支 開箱", taipeiDate(0))).error).toBeNull();
    expect((await add("第 2 支 教學", taipeiDate(5))).error).toBeNull();
    expect((await add("第 3 支 花絮", null)).error).toBeNull();
    expect((await add(" 第 1 支 開箱 ", null)).error?.code).toBe("23505");
    expect((await deliv(orderA))["短影音"]).toEqual({ s: 2, d: 1, auto: "items" });
    const { data: x } = await ownerA.from("delivery_items").select("id").eq("title", "第 3 支 花絮").single();
    await ownerA.from("delivery_items").delete().eq("id", x!.id);
    expect((await deliv(orderA))["短影音"]).toEqual({ s: 2, d: 1, auto: "items" });
  });

  it("帳號取消對應 → 圖文改回手填（數字保留）", async () => {
    await admin.from("social_accounts").update({ order_id: null }).in("id", [accA, accA2]);
    expect((await deliv(orderA))["圖文"]).toMatchObject({ s: 4, d: 1, auto: "" });
    await admin.from("social_accounts").update({ order_id: orderA }).in("id", [accA]);
    expect((await deliv(orderA))["圖文"]).toMatchObject({ auto: "social" });
  });
});

describe("第一篇發布成功 → 自動開始營運（業主 12/19：水晶案件已發布、排程了，案件都沒更新）", () => {
  let o: string, acc: string;
  const started = async () => (await admin.from("orders").select("started_on, started_note").eq("id", o).single()).data;
  beforeAll(async () => {
    const c = (await admin.from("customers").insert({ tenant_id: tA, name: "水晶原礦" }).select("id").single()).data!.id;
    o = (await admin.from("orders").insert({ tenant_id: tA, customer_id: c, title: "品牌短影音｜方案三", signed_on: "2026-11-25", work_days: 25, day_mode: "calendar", service_months: 3 }).select("id").single()).data!.id;
    await admin.from("order_deliverables").insert([{ tenant_id: tA, order_id: o, label: "短影音", target_qty: 30, sort_order: 1 }, { tenant_id: tA, order_id: o, label: "圖文", target_qty: 30, sort_order: 2 }]);
    acc = (await admin.from("social_accounts").insert({ tenant_id: tA, provider: "postforme", external_id: `spc_terra-${Date.now()}`, username: "TERRA礦境", platform: "facebook" }).select("id").single()).data!.id;
  });

  it("帳號還沒對應：已發布、已排程都不算，案件也不會自動開始", async () => {
    await post(tA, "2026-12-19T15:00:00Z", [[acc, "success"]], "published");   // 台灣 12/19 23:00 已發布
    await post(tA, "2026-12-21T15:00:00Z", [[acc, "pending"]]);
    await post(tA, "2026-12-23T15:00:00Z", [[acc, "pending"]]);
    await admin.rpc("refresh_tenant_delivery", { p_tenant: tA });
    expect((await deliv(o))["圖文"]).toEqual({ s: 0, d: 0, auto: "" });
    expect(await started()).toEqual({ started_on: null, started_note: "" });
  });

  it("對應到案件 → 立刻重算：圖文 1／排程 3，開始營運日＝第一篇發布那天（台灣日期）", async () => {
    await admin.from("social_accounts").update({ order_id: o }).eq("id", acc);
    expect((await deliv(o))["圖文"]).toEqual({ s: 3, d: 1, auto: "social" });
    expect(await started()).toEqual({ started_on: "2026-12-19", started_note: "第一篇已發布（系統自動）" });
  });

  it("手動填過開始營運日的不會被蓋掉；只有排程、還沒發布成功的不會自動開始", async () => {
    await admin.from("orders").update({ started_on: "2026-12-18", started_note: "手動" }).eq("id", o);
    await post(tA, "2026-12-10T03:00:00Z", [[acc, "success"]], "published");
    await admin.rpc("refresh_tenant_delivery", { p_tenant: tA });
    expect(await started()).toEqual({ started_on: "2026-12-18", started_note: "手動" });

    const c = (await admin.from("customers").insert({ tenant_id: tA, name: "只排程" }).select("id").single()).data!.id;
    const o2 = (await admin.from("orders").insert({ tenant_id: tA, customer_id: c, title: "代操", signed_on: "2026-12-01", work_days: 25, day_mode: "calendar", service_months: 3 }).select("id").single()).data!.id;
    await admin.from("order_deliverables").insert({ tenant_id: tA, order_id: o2, label: "圖文", target_qty: 12, sort_order: 1 });
    const acc2 = (await admin.from("social_accounts").insert({ tenant_id: tA, provider: "postforme", external_id: `spc_sched-${Date.now()}`, username: "只排程", order_id: o2 }).select("id").single()).data!.id;
    await post(tA, "2027-01-05T03:00:00Z", [[acc2, "pending"]]);
    await admin.rpc("refresh_tenant_delivery", { p_tenant: tA });
    expect((await deliv(o2))["圖文"]).toEqual({ s: 1, d: 0, auto: "social" });
    expect((await admin.from("orders").select("started_on").eq("id", o2).single()).data!.started_on).toBeNull();
  });
});

describe("交付紀錄的權限", () => {
  it("別家看不到、也不能塞紀錄到別家的案件；不能改案件或搬遷編號", async () => {
    expect((await ownerB.from("delivery_items").select("id").eq("order_id", orderA)).data).toEqual([]);
    const cB = (await admin.from("customers").insert({ tenant_id: tB, name: "B" }).select("id").single()).data!.id;
    const oB = (await admin.from("orders").insert({ tenant_id: tB, customer_id: cB, title: "B 案" }).select("id").single()).data!.id;
    const bUser = (await ownerB.auth.getUser()).data.user!.id;
    expect((await ownerB.from("delivery_items").insert({ tenant_id: tB, order_id: orderA, kind: "video", title: "偷塞", created_by: bUser })).error).not.toBeNull();
    expect((await ownerB.from("delivery_items").insert({ tenant_id: tA, order_id: orderA, kind: "video", title: "偷塞", created_by: bUser })).error).not.toBeNull();
    const { data: x } = await ownerA.from("delivery_items").select("id").limit(1).single();
    expect((await ownerA.from("delivery_items").update({ order_id: oB } as never).eq("id", x!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("delivery_items").update({ legacy_ref: "x" } as never).eq("id", x!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("orders").update({ legacy_ref: "x" } as never).eq("id", orderA).select("id")).error).not.toBeNull();
    expect((await ownerB.from("delivery_items").delete().eq("id", x!.id).select("id")).data ?? []).toEqual([]);
  });
});

describe("均祐企業案件匯入", () => {
  const file = (): CasesFile => casesFile.parse({
    kind: "junyo-cases", version: 1, counts: { cases: 3, items: 2 },
    cases: [
      { ref: "old-1", brand: "保健食品甲", signed: "2026-11-03", mode: "calendar", holidays: [], work_days: 25, due: "2026-11-28", r7: "2026-11-21", r3: "2026-11-25", service_start: "2026-12-02", service_end: "2027-02-02", service_manual: true, service_months: 2, amount_minor: 2300000, title: "社群代操", deliverables: [], done: false, note: "" },
      { ref: "old-2", brand: "車業乙", signed: "2026-11-16", mode: "calendar", holidays: [], work_days: 25, due: "2026-12-11", r7: "2026-12-04", r3: "2026-12-08", service_start: "2026-12-11", service_end: "2027-03-11", service_manual: false, service_months: 3, amount_minor: 3999000, title: "品牌短影音｜方案三（優惠價）", deliverables: [{ label: "短影音", qty: 30 }, { label: "圖文", qty: 30 }], done: false, note: "" },
      { ref: "old-3", brand: "已手動建過", signed: "2026-12-01", mode: "calendar", holidays: [], work_days: 25, due: "2026-12-26", r7: null, r3: null, service_start: null, service_end: null, service_manual: false, service_months: null, amount_minor: 4500000, title: "社群代操", deliverables: [], done: false, note: "" },
    ],
    skipped: [{ ref: "t1", brand: "同步測試", why: "已排除（測試用）" }],
    items: [
      { ref: "i1", case_ref: "old-2", kind: "video", title: "開箱短片", made_on: "2026-12-02", delivered_on: null, note: "" },
      { ref: "i2", case_ref: "old-2", kind: "post", title: "第一篇", made_on: "2026-12-01", delivered_on: "2026-12-06", note: "" },
    ],
    account_links: [{ account: "spc_car", case_ref: "old-2" }, { account: "spc_not_synced", case_ref: "old-1" }],
  });

  it("預覽不寫入任何東西", async () => {
    const before = (await admin.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", tB)).count;
    const r = await importCases(admin, tB, userA, file(), true);
    expect(r.created).toBe(3);
    expect((await admin.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", tB)).count).toBe(before);
    expect((await admin.from("customers").select("id").eq("tenant_id", tB).eq("name", "車業乙")).data).toEqual([]);
  });

  it("匯入：日期全部和均祐企業一致、已手動建過的略過、交付紀錄與帳號對應都進來；再匯一次不重複", async () => {
    const cDup = (await admin.from("customers").insert({ tenant_id: tB, name: "已手動建過" }).select("id").single()).data!.id;
    await admin.from("orders").insert({ tenant_id: tB, customer_id: cDup, title: "手動", signed_on: "2026-12-01" });
    await admin.from("social_accounts").insert({ tenant_id: tB, provider: "postforme", external_id: "spc_car", username: "b263097" });
    const r = await importCases(admin, tB, userA, file(), false);
    expect(r).toMatchObject({ created: 2, duplicates: 1, existed: 0, newCustomers: 2, items: { added: 2, existed: 0, noCase: 0 }, links: { linked: 1, notSynced: 1 } });
    expect(r.cases.flatMap((c) => c.diffs)).toEqual([]);
    const car = r.cases.find((c) => c.brand === "車業乙")!;
    const { data: o } = await admin.from("orders").select("total, service_end_on, started_on, legacy_ref, source").eq("id", car.orderId!).single();
    expect(o).toMatchObject({ total: 3999000, service_end_on: "2027-03-11", started_on: "2026-12-11", legacy_ref: "old-2", source: "legacy" });
    expect(await deliv(car.orderId!)).toEqual({ "短影音": { s: 0, d: 0, auto: "items" }, "圖文": { s: 1, d: 1, auto: "social" } });
    const again = await importCases(admin, tB, userA, file(), false);
    expect(again).toMatchObject({ created: 0, existed: 2, duplicates: 1, newCustomers: 0, items: { added: 0, existed: 2 }, links: { linked: 0, already: 1 } });
    expect((await admin.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", tB).neq("legacy_ref", "")).count).toBe(2);
  });

  it("檔案格式檢查：亂填的日期、類型會被擋", () => {
    const bad = JSON.parse(JSON.stringify(file()));
    bad.cases[0].signed = "11/03";
    expect(casesFile.safeParse(bad).success).toBe(false);
    const bad2 = JSON.parse(JSON.stringify(file()));
    bad2.items[0].kind = "hack";
    expect(casesFile.safeParse(bad2).success).toBe(false);
  });
});
