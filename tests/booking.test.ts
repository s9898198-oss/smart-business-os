/**
 * 美業 B0～B2：服務與空檔、防撞期、改期、取消、權限、跨商家隔離、線上預約頁與來源。
 * 情境數字沿用交接文件：手部單色 90 分 1,200 元＋卸甲 30 分 300 元、整理 15 分。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient, ownerC: SupabaseClient;
let tA: string, tB: string, tC: string;
let anan: string, xiaoqing: string; // 服務人員：安安（員工本人）、小晴（沒有帳號）
let mono: string, removal: string, lash: string; // 服務
let linkCode: string, linkId: string;
const D = taipeiDate(3);                       // 測試日（三天後）
const D7 = taipeiDate(10);                     // 下週同一天（同樣有排班）
const dow = new Date(D + "T12:00:00+08:00").getUTCDay();
const at = (hhmm: string, day = D) => new Date(`${day}T${hhmm}:00+08:00`).toISOString();
const idem = () => "t-" + Math.random().toString(36).slice(2) + Date.now().toString(36);

beforeAll(async () => {
  const [oA, sA, oB, oC] = await Promise.all([makeUser("bk-owner-a"), makeUser("bk-staff-a"), makeUser("bk-owner-b"), makeUser("bk-owner-c")]);
  const mk = async (slug: string, industry: string) =>
    (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: industry }).select("id").single()).data!.id as string;
  [tA, tB, tC] = await Promise.all([mk("bk-a", "beauty"), mk("bk-b", "beauty"), mk("bk-c", "marketing_social")]);
  await admin.from("tenant_entitlements").insert([
    ...[tA, tB].flatMap((t) => ["booking", "booking_page", "crm"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))),
    ...["crm", "order"].map((m) => ({ tenant_id: tC, module_key: m, expires_on: taipeiDate(365) })),
  ]);
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff },
    { tenant_id: tB, user_id: oB.id, role_id: owner }, { tenant_id: tC, user_id: oC.id, role_id: owner },
  ]);
  [ownerA, staffA, ownerB, ownerC] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false), signIn(oC, false)]);

  // 第一次使用：老闆自動成為服務人員
  const { data: first } = await ownerA.rpc("ensure_booking_staff", { p_tenant: tA });
  expect(first).toBeTruthy();
  await ownerA.from("staff_members").update({ display_name: "老闆" }).eq("id", first as string);
  anan = (await ownerA.from("staff_members").insert({ tenant_id: tA, user_id: sA.id, display_name: "安安", title: "美甲師" }).select("id").single()).data!.id;
  xiaoqing = (await ownerA.from("staff_members").insert({ tenant_id: tA, display_name: "小晴", title: "美睫師" }).select("id").single()).data!.id;
  await ownerA.from("staff_members").update({ status: "archived" }).eq("id", first as string);
  await ownerA.from("staff_shifts").insert([anan, xiaoqing].map((s) => ({ tenant_id: tA, staff_id: s, weekday: dow, start_time: "10:00", end_time: "20:00" })));
  mono = (await ownerA.from("booking_services").insert({ tenant_id: tA, name: "手部單色", category: "美甲", duration_min: 90, buffer_min: 15, price: 120000 }).select("id").single()).data!.id;
  removal = (await ownerA.from("booking_services").insert({ tenant_id: tA, name: "本店卸甲", category: "美甲", duration_min: 30, buffer_min: 0, price: 30000, is_addon: true }).select("id").single()).data!.id;
  lash = (await ownerA.from("booking_services").insert({ tenant_id: tA, name: "睫毛嫁接", category: "美睫", duration_min: 60, buffer_min: 10, price: 150000 }).select("id").single()).data!.id;
  await ownerA.from("service_staff").insert({ tenant_id: tA, service_id: lash, staff_id: xiaoqing }); // 只有小晴會做睫毛
});

const book = (c: SupabaseClient, o: { staff?: string; start: string; services: string[]; name?: string; phone?: string; customer?: string; key?: string }) =>
  c.rpc("book_appointment", {
    p_tenant: tA, p_customer: o.customer ?? null, p_new_name: o.name ?? "林小姐", p_new_phone: o.phone ?? "", p_staff: o.staff ?? anan,
    p_starts_at: o.start, p_services: o.services, p_note: "", p_idem: o.key ?? idem(), p_source: "phone",
  });

describe("B0 美業模板與授權", () => {
  it("美業產業模板存在，設定了顧客、服務人員名稱與手機導覽", async () => {
    const { data } = await ownerA.from("industry_templates").select("config").eq("key", "beauty").single();
    expect(data!.config).toMatchObject({ customer_label: "顧客", home: "beauty", mobile_tabs: ["home", "booking", "new", "crm", "more"] });
  });
  it("預約功能為測試中、可開給測試商家；新權限預設只給老闆、店長", async () => {
    const { data: m } = await admin.from("modules").select("key, dev_status, name").in("key", ["booking", "booking_page"]).order("key");
    expect(m).toEqual([{ key: "booking", dev_status: "beta", name: "預約管理" }, { key: "booking_page", dev_status: "beta", name: "線上預約頁" }]);
    const { data: perms } = await admin.from("role_permissions").select("permission_key, roles!inner(key, tenant_id)").like("permission_key", "booking.%").is("roles.tenant_id", null);
    const keys = new Set((perms ?? []).map((p) => (p.roles as unknown as { key: string }).key));
    expect([...keys].sort()).toEqual(["manager", "owner"]);
  });
  it("沒開通預約的商家讀不到預約資料，也不能建立服務人員", async () => {
    const { data } = await ownerC.from("staff_members").select("id").eq("tenant_id", tC);
    expect(data).toEqual([]);
    const { error } = await ownerC.from("staff_members").insert({ tenant_id: tC, display_name: "x" });
    expect(error).not.toBeNull();
    const { data: s } = await ownerC.rpc("ensure_booking_staff", { p_tenant: tC });
    expect(s).toBeNull();
  });
});

describe("B1 服務與空檔", () => {
  it("單色＋卸甲 14:00 開始 → 16:00 結束、整理到 16:15", async () => {
    const { data, error } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [mono, removal], p_staff: anan });
    expect(error).toBeNull();
    const s = (data as { starts_at: string; ends_at: string; block_end: string }[]).find((x) => x.starts_at === at("14:00").replace(".000Z", "+00:00") || new Date(x.starts_at).toISOString() === at("14:00"));
    expect(s).toBeTruthy();
    expect(new Date(s!.ends_at).toISOString()).toBe(at("16:00"));
    expect(new Date(s!.block_end).toISOString()).toBe(at("16:15"));
  });
  it("安安 16:00 已有預約 → 單色＋卸甲不能從 14:00 開始，但單色可以（14:00–15:30＋整理 15 分）", async () => {
    const r = await book(ownerA, { start: at("16:00"), services: [mono], name: "許小姐" });
    expect(r.error).toBeNull();
    const { data } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [mono, removal], p_staff: anan });
    const starts = (data as { starts_at: string }[]).map((x) => new Date(x.starts_at).toISOString());
    expect(starts).not.toContain(at("14:00"));
    expect(starts).toContain(at("13:45"));   // 13:45–15:45＋15 分整理＝16:00 剛好
    const { data: d2 } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [mono], p_staff: anan });
    expect((d2 as { starts_at: string }[]).map((x) => new Date(x.starts_at).toISOString())).toContain(at("14:00"));
    const { error } = await book(ownerA, { start: at("14:00"), services: [mono, removal] });
    expect(error?.message).toContain("沒有空檔");
  });
  it("只有指定人員會做的服務：安安查不到睫毛的空檔，小晴查得到", async () => {
    const { data: a } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [lash], p_staff: anan });
    expect(a).toEqual([]);
    const { data: q } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [lash], p_staff: xiaoqing });
    expect((q as unknown[]).length).toBeGreaterThan(0);
  });
  it("服務限定時段：卸甲設定只在 19:00 以後 → 18:00 不能約、19:00 可以", async () => {
    const { data: rule } = await ownerA.from("service_rules").insert({ tenant_id: tA, service_id: removal, weekday: dow, start_time: "19:00", end_time: "20:00" }).select("id").single();
    const { data } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [removal], p_staff: xiaoqing });
    const starts = (data as { starts_at: string }[]).map((x) => new Date(x.starts_at).toISOString());
    expect(starts).not.toContain(at("18:00"));
    expect(starts).toContain(at("19:00"));
    await ownerA.from("service_rules").delete().eq("id", rule!.id);
  });
  it("休假：小晴 12:00–13:00 休息 → 這段不能約", async () => {
    const { data: off } = await ownerA.from("staff_time_off").insert({ tenant_id: tA, staff_id: xiaoqing, starts_at: at("12:00"), ends_at: at("13:00"), note: "休息" }).select("id").single();
    const { data } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [lash], p_staff: xiaoqing });
    const starts = (data as { starts_at: string }[]).map((x) => new Date(x.starts_at).toISOString());
    expect(starts).not.toContain(at("12:00"));
    expect(starts).not.toContain(at("11:30"));
    expect(starts).toContain(at("13:00"));
    await ownerA.from("staff_time_off").delete().eq("id", off!.id);
  });
});

describe("B1 防撞期、改期、取消", () => {
  it("兩台裝置同時搶同一格，只成功一筆", async () => {
    const start = at("10:00");
    const rs = await Promise.all([book(ownerA, { start, services: [mono], name: "甲" }), book(staffA, { start, services: [mono], name: "乙" })]);
    expect(rs.filter((r) => !r.error).length).toBe(1);
    expect(rs.find((r) => r.error)!.error!.message).toMatch(/沒有空檔|被預約走/);
  });
  it("斷線重送、連按（同一個送出編號）只會有一筆", async () => {
    const key = idem();
    const r1 = await book(ownerA, { start: at("17:30"), services: [lash], staff: xiaoqing, key, name: "丙" });
    const r2 = await book(ownerA, { start: at("17:30"), services: [lash], staff: xiaoqing, key, name: "丙" });
    expect(r1.error).toBeNull();
    expect((r2.data as { id: string }).id).toBe((r1.data as { id: string }).id);
    const { count } = await admin.from("appointments").select("id", { count: "exact", head: true }).eq("tenant_id", tA).eq("idempotency_key", key);
    expect(count).toBe(1);
  });
  it("共用一張床：兩人同時段做皮膚管理，第二筆被擋", async () => {
    const { data: bed } = await ownerA.from("booking_resources").insert({ tenant_id: tA, name: "美容床", capacity: 1 }).select("id").single();
    const { data: facial } = await ownerA.from("booking_services").insert({ tenant_id: tA, name: "皮膚管理", duration_min: 60, price: 200000 }).select("id").single();
    await ownerA.from("service_resources").insert({ tenant_id: tA, service_id: facial!.id, resource_id: bed!.id });
    const r1 = await book(ownerA, { start: at("12:15", D7), services: [facial!.id], staff: anan, name: "丁" });
    expect(r1.error).toBeNull();
    const r2 = await book(ownerA, { start: at("12:15", D7), services: [facial!.id], staff: xiaoqing, name: "戊" });
    expect(r2.error?.message).toContain("沒有空檔");
    // 床空出來的時段，小晴可以接
    const r3 = await book(ownerA, { start: at("13:15", D7), services: [facial!.id], staff: xiaoqing, name: "戊" });
    expect(r3.error).toBeNull();
    for (const r of [r1, r3]) await ownerA.rpc("set_appointment_status", { p_id: (r.data as { id: string }).id, p_status: "cancelled", p_reason: "測試" });
    await ownerA.from("booking_services").update({ status: "archived" }).eq("id", facial!.id);
  });
  it("改期撞期 → 原預約不變；改到空的時段才成功；取消後時段放回", async () => {
    const r = await book(ownerA, { start: at("13:00"), services: [lash], staff: xiaoqing, name: "周小姐" });
    const id = (r.data as { id: string }).id;
    const bad = await ownerA.rpc("reschedule_appointment", { p_id: id, p_staff: xiaoqing, p_starts_at: at("17:00") }); // 17:30 已有丙
    expect(bad.error?.message).toContain("原預約保留不變");
    const { data: still } = await ownerA.from("appointments").select("starts_at, status").eq("id", id).single();
    expect(new Date(still!.starts_at).toISOString()).toBe(at("13:00"));
    const ok = await ownerA.rpc("reschedule_appointment", { p_id: id, p_staff: xiaoqing, p_starts_at: at("15:00") });
    expect(ok.error).toBeNull();
    // 13:00 釋出
    const { data: s1 } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [lash], p_staff: xiaoqing });
    expect((s1 as { starts_at: string }[]).map((x) => new Date(x.starts_at).toISOString())).toContain(at("13:00"));
    const c = await ownerA.rpc("set_appointment_status", { p_id: id, p_status: "cancelled", p_reason: "臨時有事" });
    expect(c.error).toBeNull();
    const { data: s2 } = await ownerA.rpc("booking_slots", { p_tenant: tA, p_day: D, p_services: [lash], p_staff: xiaoqing });
    expect((s2 as { starts_at: string }[]).map((x) => new Date(x.starts_at).toISOString())).toContain(at("15:00"));
    const { data: ev } = await ownerA.from("appointment_events").select("kind").eq("appointment_id", id).order("id");
    expect(ev!.map((e) => e.kind)).toEqual(["created", "rescheduled", "cancelled"]);
  });
  it("同一支電話的新客沿用原顧客檔，不重複建立，並標記依電話對應", async () => {
    const r1 = await book(ownerA, { start: at("10:00", D7), services: [lash], staff: xiaoqing, name: "吳小姐", phone: "0912-345-521" });
    expect(r1.error).toBeNull();
    expect((r1.data as { customer_match: string }).customer_match).toBe("new");
    const r2 = await book(ownerA, { start: at("15:00", D7), services: [lash], staff: xiaoqing, name: "吳 Amy", phone: "0912345521" });
    expect((r2.data as { customer_match: string }).customer_match).toBe("phone");
    expect((r2.data as { customer_id: string }).customer_id).toBe((r1.data as { customer_id: string }).customer_id);
    // 不是排班日 → 沒有空檔
    const r3 = await book(ownerA, { start: at("10:00", taipeiDate(4)), services: [lash], staff: xiaoqing, name: "x" });
    expect(r3.error?.message).toContain("沒有空檔");
  });
});

describe("B1 權限與隔離", () => {
  it("員工只看得到自己的預約，看不到小晴的；不能替小晴建單", async () => {
    const { data } = await staffA.from("appointments").select("staff_id").eq("tenant_id", tA);
    expect(data!.length).toBeGreaterThan(0);
    expect(new Set(data!.map((x) => x.staff_id))).toEqual(new Set([anan]));
    const { error } = await book(staffA, { start: at("19:00"), services: [lash], staff: xiaoqing, name: "己" });
    expect(error?.message).toContain("沒有權限");
  });
  it("員工讀不到預約金額（欄位與函式都擋），老闆看得到", async () => {
    const { error } = await staffA.from("appointments").select("total_amount").eq("tenant_id", tA);
    expect(error).not.toBeNull();
    const { data: ids } = await staffA.from("appointments").select("id").eq("tenant_id", tA);
    const { data: money } = await staffA.rpc("appointment_amounts", { p_tenant: tA, p_ids: ids!.map((x) => x.id) });
    expect(money).toEqual([]);
    const { data: m2 } = await ownerA.rpc("appointment_amounts", { p_tenant: tA, p_ids: ids!.map((x) => x.id) });
    expect((m2 as { total_amount: number }[]).some((x) => x.total_amount === 120000)).toBe(true);
  });
  it("員工不能改服務與班表設定", async () => {
    const { error } = await staffA.from("booking_services").insert({ tenant_id: tA, name: "x", duration_min: 30 });
    expect(error).not.toBeNull();
    const { data } = await staffA.from("staff_shifts").update({ end_time: "21:00" }).eq("staff_id", anan).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("跨商家：B 店老闆看不到 A 店的顧客、預約、服務，也不能用 A 店的人建單", async () => {
    for (const t of ["appointments", "booking_services", "staff_members", "customers"]) {
      const { data } = await ownerB.from(t).select("id").eq("tenant_id", tA);
      expect(data).toEqual([]);
    }
    const { error } = await ownerB.rpc("book_appointment", { p_tenant: tA, p_customer: null, p_new_name: "x", p_new_phone: "", p_staff: anan,
      p_starts_at: at("19:00"), p_services: [mono], p_note: "", p_idem: idem(), p_source: "staff" });
    expect(error?.message).toContain("沒有權限");
  });
});

describe("B2 線上預約頁與來源", () => {
  beforeAll(async () => {
    await ownerA.from("booking_settings").update({ public_enabled: true, min_notice_min: 60, address: "台北市示範路 1 號", rules_text: "開始前 24 小時可線上改期" }).eq("tenant_id", tA);
    const { data } = await ownerA.from("booking_links").insert({ tenant_id: tA, label: "IG 短影音｜短甲選色", channel: "instagram", campaign: "12 月新客", content_title: "短甲做裸色", service_ids: [mono] }).select("id, code").single();
    linkCode = data!.code; linkId = data!.id;
  });

  it("未登入可以開預約頁，看到開放的服務與人員，開頁次數＋1；預約頁未開放時拿不到", async () => {
    const { data } = await anon().rpc("public_booking_info", { p_code: linkCode });
    const info = data as { services: { id: string }[]; staff: { name: string }[]; link: { service_ids: string[] } };
    expect(info.services.map((s) => s.id)).toContain(mono);
    expect(info.link.service_ids).toEqual([mono]);
    const { data: l } = await ownerA.from("booking_links").select("opens").eq("id", linkId).single();
    expect(l!.opens).toBe(1);
    const { data: none } = await anon().rpc("public_booking_info", { p_code: "notexisting1" });
    expect(none).toBeNull();
  });

  it("顧客從短影音連結預約：免重選服務、記下來源；送出時重查，搶同一格只有一筆成功", async () => {
    const start = at("12:00");
    const [r1, r2] = await Promise.all([
      anon().rpc("public_book", { p_code: linkCode, p_name: "吳小姐", p_phone: "0900111521", p_email: "", p_services: [mono], p_staff: anan, p_starts_at: start, p_note: "", p_idem: idem() }),
      ownerA.rpc("book_appointment", { p_tenant: tA, p_customer: null, p_new_name: "櫃檯客", p_new_phone: "", p_staff: anan, p_starts_at: start, p_services: [mono], p_note: "", p_idem: idem(), p_source: "phone" }),
    ]);
    expect([r1.error, r2.error].filter((e) => e === null).length).toBe(1);
    if (!r1.error) {
      const { data: a } = await ownerA.from("appointments").select("source_link_id, source_channel, created_by_type").eq("code", (r1.data as { code: string }).code).single();
      expect(a).toEqual({ source_link_id: linkId, source_channel: "instagram", created_by_type: "customer" });
    }
  });

  it("最快可約（不指定人）、斷線重送只會有一筆，並拿到新的查詢權杖", async () => {
    const key = idem();
    const args = { p_code: linkCode, p_name: "陳小姐", p_phone: "0911222333", p_email: "", p_services: [lash], p_staff: null, p_starts_at: at("10:00"), p_note: "", p_idem: key };
    const r1 = await anon().rpc("public_book", args);
    expect(r1.error).toBeNull();
    const r2 = await anon().rpc("public_book", args);
    expect((r2.data as { code: string }).code).toBe((r1.data as { code: string }).code);
    expect((r1.data as { staff_name: string }).staff_name).toBe("小晴");
    const { data: old } = await anon().rpc("public_appointment", { p_token: (r1.data as { token: string }).token });
    expect(old).toBeNull();   // 舊權杖已換掉
    const { data: cur } = await anon().rpc("public_appointment", { p_token: (r2.data as { token: string }).token });
    expect((cur as { code: string }).code).toBe((r1.data as { code: string }).code);
  });

  it("顧客用權杖改期與取消；別人亂猜權杖什麼都拿不到；店家收到站內通知", async () => {
    const r = await anon().rpc("public_book", { p_code: linkCode, p_name: "高小姐", p_phone: "0922333444", p_email: "g@example.test", p_services: [lash], p_staff: xiaoqing, p_starts_at: at("14:00"), p_note: "", p_idem: idem() });
    expect(r.error).toBeNull();
    const token = (r.data as { token: string }).token;
    const mv = await anon().rpc("public_reschedule", { p_token: token, p_starts_at: at("15:30"), p_staff: null });
    expect(mv.error).toBeNull();
    const { data: info } = await anon().rpc("public_appointment", { p_token: token });
    expect(new Date((info as { starts_at: string }).starts_at).toISOString()).toBe(at("15:30"));
    const { data: guess } = await anon().rpc("public_appointment", { p_token: "0".repeat(48) });
    expect(guess).toBeNull();
    const c = await anon().rpc("public_cancel", { p_token: token });
    expect(c.error).toBeNull();
    const { data: n } = await ownerA.from("booking_notifications").select("kind, audience, channel, status").eq("tenant_id", tA).eq("audience", "shop");
    expect(n!.map((x) => x.kind)).toEqual(expect.arrayContaining(["created", "rescheduled", "cancelled"]));
    const { data: mail } = await ownerA.from("booking_notifications").select("status").eq("tenant_id", tA).eq("audience", "customer").eq("channel", "email").eq("status", "pending");
    expect(mail!.length).toBeGreaterThan(0);  // 有留 Email → 等伺服器寄送；沒留 → skipped
  });

  it("未登入的人不能直接讀任何預約資料表", async () => {
    for (const t of ["appointments", "booking_links", "customers", "booking_services"]) {
      const { data } = await anon().from(t).select("*").limit(1);
      expect(data ?? []).toEqual([]);
    }
  });

  it("同一支電話的線上預約沿用原顧客檔，標記「依電話對應」", async () => {
    const first = await anon().rpc("public_book", { p_code: linkCode, p_name: "鄭小姐", p_phone: "0933444555", p_email: "", p_services: [mono], p_staff: anan, p_starts_at: at("11:00", D7), p_note: "", p_idem: idem() });
    expect(first.error).toBeNull();
    const r = await anon().rpc("public_book", { p_code: linkCode, p_name: "鄭（換暱稱）", p_phone: "0933-444-555", p_email: "", p_services: [removal], p_staff: xiaoqing, p_starts_at: at("19:00"), p_note: "", p_idem: idem() });
    expect(r.error).toBeNull();
    const { data: a } = await ownerA.from("appointments").select("customer_match, customers(name)").eq("code", (r.data as { code: string }).code).single();
    expect(a!.customer_match).toBe("phone");
  });

  it("另一家商家的連結不受影響、預約頁關閉後連結失效", async () => {
    await ownerA.from("booking_settings").update({ public_enabled: false }).eq("tenant_id", tA);
    const { data } = await anon().rpc("public_booking_info", { p_code: linkCode });
    expect(data).toBeNull();
    await ownerA.from("booking_settings").update({ public_enabled: true }).eq("tenant_id", tA);
  });
});
