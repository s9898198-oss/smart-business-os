/**
 * F1 多產業底層：產業設定檔格式與版本、主行業＋兼營、多門店結構、新商家預設職務（D-055～D-058、D-062）
 * 重點：① 設定寫錯會被擋 ② 模板更新不會自動改到已開通商家，可選商家升級、退回
 * ③ 每家商家一家主店，營運資料自動記到主店，門店只能是自己商家的 ④ 門店權限函式
 * ⑤ 預設職務只給新商家，既有角色與權限完全不變
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, uniq } from "./helpers";
import { diffConfigs, mergeIndustryConfigs, parseIndustryConfig } from "@/lib/industry/config";

let platform: SupabaseClient, ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, tFresh: string;
let staffMembership: string;
const tplKey = ("zz_" + uniq("tpl").replace(/[^a-z0-9]/g, "_")).slice(0, 30);

beforeAll(async () => {
  const [p, oA, sA, oB] = await Promise.all([makeUser("f1-platform"), makeUser("f1-owner-a"), makeUser("f1-staff-a"), makeUser("f1-owner-b")]);
  await admin.from("platform_staff").insert({ user_id: p.id, platform_role: "owner" });
  const mk = async (name: string, industry: string) =>
    (await admin.from("tenants").insert({ name, slug: uniq(name), industry_key: industry }).select("id").single()).data!.id as string;
  [tA, tB, tFresh] = await Promise.all([mk("f1-a", "beauty"), mk("f1-b", "interior_design"), mk("f1-fresh", "beauty")]);
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  const { data: ms } = await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff },
    { tenant_id: tB, user_id: oB.id, role_id: owner },
  ]).select("id, user_id");
  staffMembership = ms!.find((m) => m.user_id === sA.id)!.id;
  [platform, ownerA, staffA, ownerB] = await Promise.all([signIn(p, true), signIn(oA, false), signIn(sA, false), signIn(oB, false)]);
});

afterAll(async () => {
  await admin.from("industry_templates").delete().eq("key", tplKey);
});

describe("產業設定檔與版本", () => {
  it("六個既有模板都有第 1 版（原設定）與第 2 版（加細類、規模、推薦功能），稱呼與首頁設定不變", async () => {
    const { data } = await admin.from("industry_template_versions").select("template_key, version, config").order("template_key").order("version");
    const v = (k: string, n: number) => data!.find((x) => x.template_key === k && x.version === n)?.config;
    for (const k of ["beauty", "car_detailing", "wedding_photo", "interior_design", "marketing_social", "other"]) {
      expect(v(k, 1), k).toBeTruthy();
      expect(v(k, 2), k).toMatchObject({ scales: expect.any(Array), modules: expect.any(Object) });
      expect(v(k, 1).modules).toBeUndefined();
    }
    expect(v("beauty", 1)).toEqual({ home: "beauty", mobile_tabs: ["home", "booking", "new", "crm", "more"], service_label: "服務項目", customer_label: "顧客", resource_label: "服務人員" });
    expect(v("beauty", 2)).toMatchObject({ home: "beauty", customer_label: "顧客", resource_label: "服務人員" });
    expect(v("interior_design", 2).customer_label).toBe("屋主");
  });

  it("設定檔寫錯會被擋下，每一種錯都回中文說明（錯誤代碼 22023），擋下的不會變成新版", async () => {
    const bad = async (config: unknown) => (await admin.from("industry_templates").update({ config }).eq("key", "other")).error;
    const cases: [unknown, string][] = [
      [{ custmer_label: "客戶" }, "不認得的設定項目：custmer_label"],
      [{ customer_label: "這是一個超過十個字的顧客稱呼" }, "customer_label 要是 1～10 個字的文字"],
      [{ modules: { required: ["nope"] } }, 'modules.required 有不存在的功能："nope"'],
      [{ modules: { required: "crm" } }, "modules.required 要是清單"],
      [{ modules: { required: ["crm"], optional: ["crm"] } }, "功能 crm 重複列在必要／建議／可選"],
      [{ subcategories: [{ key: "A B", name: "x" }] }, "細分類格式錯誤："],
      [{ subcategories: [{ key: "a", name: "甲" }, { key: "a", name: "乙" }] }, "細分類代號重複：a"],
      // 下面五種是固定文字的提示：之前會變成資料庫原生錯誤 22P02（malformed array literal），看不到中文說明
      [{ home: "restaurant" }, 'home 目前只能是 "beauty"'],
      [{ mobile_tabs: ["only_one"] }, "mobile_tabs 要是 2～5 個分頁代號"],
      [{ subcategories: "nail" }, "subcategories 要是最多 30 項的清單"],
      [{ scales: ["big"] }, "scales 只能從 solo、individual、team 挑，不可重複"],
      [{ modules: { must: ["crm"] } }, "modules 只能有 required、recommended、optional 三組"],
    ];
    for (const [config, msg] of cases) {
      const e = await bad(config);
      expect(e?.code, msg).toBe("22023");
      expect(e?.message, msg).toContain(`產業設定檔格式錯誤：${msg}`);
    }
    const two = await bad({ home: "x", scales: ["big"] }); // 一次錯兩項：兩項都列出
    expect(two?.message).toBe('產業設定檔格式錯誤：home 目前只能是 "beauty"；scales 只能從 solo、individual、team 挑，不可重複');
    expect((await bad([1]))?.message).toContain("設定檔必須是物件");
    // 直接寫版本表也一樣檢查
    const v = await admin.from("industry_template_versions").insert({ template_key: "other", version: 99, config: { scales: [] } });
    expect(v.error?.code).toBe("22023");
    expect(v.error?.message).toContain("scales 只能從");
    const { data } = await admin.from("industry_templates").select("version").eq("key", "other").single();
    expect(data!.version).toBe(2); // 擋下的不會變成新版
    const { data: vs } = await admin.from("industry_template_versions").select("version").eq("template_key", "other");
    expect(vs!.map((x) => x.version).sort()).toEqual([1, 2]);
  });

  it("改設定自動存成新的一版；舊版保留且不能修改；只改名稱不算新版", async () => {
    await admin.from("industry_templates").insert({ key: tplKey, name: "測試模板", sort_order: 999, config: { customer_label: "學員" } });
    await admin.from("industry_templates").update({ name: "測試模板二" }).eq("key", tplKey);
    expect((await admin.from("industry_templates").select("version").eq("key", tplKey).single()).data!.version).toBe(1);
    await admin.from("industry_templates").update({ config: { customer_label: "學生", scales: ["team"] } }).eq("key", tplKey);
    const { data: vs } = await admin.from("industry_template_versions").select("version, config").eq("template_key", tplKey).order("version");
    expect(vs!.map((v) => v.version)).toEqual([1, 2]);
    expect(vs![0].config).toEqual({ customer_label: "學員" });
    const frozen = await admin.from("industry_template_versions").update({ config: {} }).eq("template_key", tplKey).eq("version", 1);
    expect(frozen.error?.message).toContain("不能修改");
    const { data: diff } = await platform.rpc("industry_template_diff", { p_key: tplKey, p_from: 1, p_to: 2 });
    expect((diff as { item: string }[]).map((d) => d.item)).toEqual(["customer_label", "scales"]);
  });

  it("程式端同樣檢查格式；錯誤時退回預設畫面；合併主行業與兼營；列出兩版差異", () => {
    expect(parseIndustryConfig({ customer_label: "顧客", home: "beauty" }).ok).toBe(true);
    const badParse = parseIndustryConfig({ customer_lable: "x" });
    expect(badParse.ok).toBe(false);
    expect(badParse.config).toEqual({});
    const merged = mergeIndustryConfigs([
      { key: "beauty", name: "美業", kind: "primary", subcategory: "nail", version: 2, config: { customer_label: "顧客", home: "beauty", modules: { required: ["booking"], recommended: ["crm"] } } },
      { key: "interior_design", name: "室內設計", kind: "secondary", subcategory: null, version: 2, config: { customer_label: "屋主", modules: { required: ["crm"], recommended: ["order"] } } },
    ]);
    expect(merged.customer_label).toBe("顧客");
    expect(merged.home).toBe("beauty");
    expect(merged.modules).toEqual({ required: ["booking", "crm"], recommended: ["order"], optional: [] });
    expect(diffConfigs({ customer_label: "顧客" }, { customer_label: "顧客", scales: ["solo"] })).toEqual(["經營規模"]);
  });
});

describe("商家產業：主行業＋兼營、模板版本", () => {
  it("新商家自動記主行業，用當時最新版", async () => {
    const { data } = await admin.from("tenant_industries").select("industry_key, kind, template_version").eq("tenant_id", tA);
    expect(data).toEqual([{ industry_key: "beauty", kind: "primary", template_version: 2 }]);
  });

  it("成員讀得到自己商家的產業與那一版設定（跟程式讀法一樣），讀不到別家", async () => {
    const { data, error } = await ownerA.from("tenant_industries")
      .select("industry_key, kind, subcategory, template_version, industry_template_versions(config, industry_templates(name))").eq("tenant_id", tA);
    expect(error).toBeNull();
    expect(data![0]).toMatchObject({ industry_key: "beauty", template_version: 2 });
    const ver = data![0].industry_template_versions as unknown as { config: { home: string }; industry_templates: { name: string } };
    expect(ver.config.home).toBe("beauty");
    expect(ver.industry_templates.name).toContain("美業");
    expect((await ownerA.from("tenant_industries").select("tenant_id").eq("tenant_id", tB)).data).toEqual([]);
    expect((await anon().from("tenant_industries").select("tenant_id")).data ?? []).toEqual([]);
  });

  it("部署前的程式查詢照樣能用：商家＋產業名稱、成員＋角色、商家＋門店的關聯沒有變得模稜兩可", async () => {
    // 正式站部署順序是「先跑資料庫、再上新程式」，中間舊程式還在線上，這些查詢不能壞
    const t = await ownerA.from("tenants").select("id, industry_templates(name, config), tenant_branding(primary_color)").eq("id", tA).single();
    expect(t.error).toBeNull();
    expect((t.data!.industry_templates as unknown as { name: string }).name).toContain("美業");
    const a = await platform.from("tenants").select("id, industry_templates(name), tenant_entitlements(module_key), memberships(status, roles(key))").eq("id", tA).single();
    expect(a.error).toBeNull();
    expect((await ownerA.from("memberships").select("status, roles(key, name, rank)").eq("tenant_id", tA)).error).toBeNull();
    expect((await ownerA.from("tenants").select("id, stores(name)").eq("id", tA).single()).error).toBeNull();
  });

  it("商家自己不能改產業或版本（只有平台管理員）", async () => {
    expect((await ownerA.from("tenant_industries").update({ template_version: 1 }).eq("tenant_id", tA)).error).toBeTruthy();
    expect((await ownerA.from("tenant_industries").insert({ tenant_id: tA, industry_key: "other", kind: "secondary" })).error).toBeTruthy();
    expect((await ownerA.rpc("set_tenant_template_version", { p_tenant: tA, p_industry: "beauty", p_version: 1 })).error?.code).toBe("42501");
    expect((await ownerA.rpc("upsert_tenant_industry", { p_tenant: tA, p_industry: "other" })).error?.code).toBe("42501");
    expect((await ownerA.from("tenants").update({ business_scale: "team" }).eq("id", tA)).error).toBeTruthy();
  });

  it("平台管理員：退回第 1 版、再升級回第 2 版，每次都留操作紀錄；不存在的版本擋下", async () => {
    const down = await platform.rpc("set_tenant_template_version", { p_tenant: tA, p_industry: "beauty", p_version: 1, p_note: "驗收退回" });
    expect(down.data).toMatchObject({ from: 2, to: 1, changed: true });
    expect((await platform.rpc("set_tenant_template_version", { p_tenant: tA, p_industry: "beauty", p_version: 9 })).error?.message).toContain("第 9 版");
    const up = await platform.rpc("set_tenant_template_version", { p_tenant: tA, p_industry: "beauty", p_version: 2 });
    expect(up.data).toMatchObject({ from: 1, to: 2, changed: true });
    const { data: logs } = await admin.from("audit_logs").select("action, summary, source, actor_email").eq("tenant_id", tA).eq("action", "industry.version").order("id");
    expect(logs!.map((l) => l.summary)).toEqual([expect.stringContaining("由第 2 版退回第 1 版：驗收退回"), expect.stringContaining("由第 1 版升級到第 2 版")]);
    expect(logs![0].actor_email).toContain("f1-platform");
  });

  it("加兼營（含細類）、細類要是模板裡有的、主行業不能移除、兼營可以移除", async () => {
    expect((await platform.rpc("upsert_tenant_industry", { p_tenant: tA, p_industry: "interior_design", p_subcategory: "residential" })).error).toBeNull();
    expect((await platform.rpc("upsert_tenant_industry", { p_tenant: tA, p_industry: "beauty", p_subcategory: "nail" })).error).toBeNull();
    expect((await platform.rpc("upsert_tenant_industry", { p_tenant: tA, p_industry: "beauty", p_subcategory: "tattoo" })).error?.message).toContain("沒有「tattoo」這個細類");
    const { data } = await admin.from("tenant_industries").select("industry_key, kind, subcategory, template_version").eq("tenant_id", tA).order("kind");
    expect(data).toEqual([
      { industry_key: "beauty", kind: "primary", subcategory: "nail", template_version: 2 },
      { industry_key: "interior_design", kind: "secondary", subcategory: "residential", template_version: 2 },
    ]);
    expect((await platform.rpc("remove_tenant_industry", { p_tenant: tA, p_industry: "beauty" })).error?.message).toContain("主行業不能移除");
    // 主行業改成原本的兼營：兼營升主行業，保留細類與版本
    await admin.from("tenants").update({ industry_key: "interior_design" }).eq("id", tA);
    const { data: after } = await admin.from("tenant_industries").select("industry_key, kind, subcategory").eq("tenant_id", tA);
    expect(after).toEqual([{ industry_key: "interior_design", kind: "primary", subcategory: "residential" }]);
    await admin.from("tenants").update({ industry_key: "beauty" }).eq("id", tA);
    expect((await platform.rpc("upsert_tenant_industry", { p_tenant: tA, p_industry: "other" })).error).toBeNull();
    expect((await platform.rpc("remove_tenant_industry", { p_tenant: tA, p_industry: "other" })).error).toBeNull();
    const { data: final } = await admin.from("tenant_industries").select("industry_key, kind").eq("tenant_id", tA);
    expect(final).toEqual([{ industry_key: "beauty", kind: "primary" }]);
  });
});

describe("多門店結構", () => {
  let mainA: string, secondA: string, mainB: string;

  it("每家商家一家主店（名稱＝商家名稱），新商家自動建立", async () => {
    const { data } = await admin.from("stores").select("id, tenant_id, name, is_main, status").in("tenant_id", [tA, tB]);
    expect(data!.filter((s) => s.tenant_id === tA)).toEqual([expect.objectContaining({ name: "f1-a", is_main: true, status: "active" })]);
    mainA = data!.find((s) => s.tenant_id === tA)!.id;
    mainB = data!.find((s) => s.tenant_id === tB)!.id;
    const { data: all } = await admin.rpc("main_store_id", { p_tenant: tB });
    expect(all).toBe(mainB);
  });

  it("查主店受商家隔離：自己商家查得到；別家商家、未登入查不到；平台管理員與系統可查", async () => {
    expect((await ownerA.rpc("main_store_id", { p_tenant: tA })).data).toBe(mainA);
    expect((await staffA.rpc("main_store_id", { p_tenant: tA })).data).toBe(mainA);
    const cross = await ownerA.rpc("main_store_id", { p_tenant: tB });
    expect(cross.error).toBeNull();
    expect(cross.data).toBeNull();
    expect((await ownerB.rpc("main_store_id", { p_tenant: tA })).data).toBeNull();
    const a = await anon().rpc("main_store_id", { p_tenant: tA });
    expect(a.error?.code).toBe("42501");
    expect(a.data ?? null).toBeNull();
    expect((await platform.rpc("main_store_id", { p_tenant: tB })).data).toBe(mainB);
    expect((await admin.rpc("main_store_id", { p_tenant: tA })).data).toBe(mainA);
  });

  it("商家自己新增資料時也會自動記到主店（不是只有系統帳號）；填別家的門店會被擋", async () => {
    await admin.from("tenant_entitlements").insert({ tenant_id: tA, module_key: "booking_page", expires_on: "2099-12-31" });
    const r = await ownerA.from("booking_links").insert({ tenant_id: tA, label: "老闆自己建", channel: "direct" }).select("store_id").single();
    expect(r.error).toBeNull();
    expect(r.data!.store_id).toBe(mainA);
    const x = await ownerA.from("booking_links").insert({ tenant_id: tA, label: "偷放別家", channel: "direct", store_id: mainB });
    expect(x.error).toBeTruthy();
  });

  it("營運資料沒帶門店時自動記到主店（服務人員、班表、營業時間、來源連結）", async () => {
    const st = (await admin.from("staff_members").insert({ tenant_id: tA, display_name: "安安" }).select("id, store_id").single()).data!;
    expect(st.store_id).toBe(mainA);
    const sh = (await admin.from("staff_shifts").insert({ tenant_id: tA, staff_id: st.id, weekday: 1, start_time: "10:00", end_time: "18:00" }).select("store_id").single()).data!;
    expect(sh.store_id).toBe(mainA);
    const bh = (await admin.from("business_hours").insert({ tenant_id: tA, weekday: 1, open_time: "10:00", close_time: "20:00" }).select("store_id").single()).data!;
    expect(bh.store_id).toBe(mainA);
    const ln = (await admin.from("booking_links").insert({ tenant_id: tA, label: "IG", channel: "instagram" }).select("store_id").single()).data!;
    expect(ln.store_id).toBe(mainA);
  });

  it("門店一定要是同一家商家的店：填別家的門店會被擋", async () => {
    const r = await admin.from("booking_links").insert({ tenant_id: tA, label: "偷放", channel: "direct", store_id: mainB });
    expect(r.error?.code).toBe("23503");
  });

  it("門店：成員只看得到自己商家的；商家不能自己新增或刪除門店；主店不能停用、不能沒有主店", async () => {
    expect((await ownerA.from("stores").select("id").eq("tenant_id", tB)).data).toEqual([]);
    expect((await ownerA.from("stores").select("id").eq("tenant_id", tA)).data!.length).toBe(1);
    expect((await anon().from("stores").select("id")).data ?? []).toEqual([]);
    expect((await ownerA.from("stores").insert({ tenant_id: tA, name: "自己開二店" })).error).toBeTruthy();
    expect((await ownerA.from("stores").delete().eq("id", mainA)).error).toBeTruthy();
    expect((await admin.from("stores").update({ status: "closed" }).eq("id", mainA)).error?.message).toContain("主店不能停用");
    expect((await admin.from("stores").update({ is_main: false }).eq("id", mainA)).error?.message).toContain("要有一家主店");
    const r = await platform.from("stores").insert({ tenant_id: tA, name: "f1-a 二店", region: "北區" }).select("id").single();
    expect(r.error).toBeNull();
    secondA = r.data!.id;
  });

  it("門店權限：老闆（全部門店）兩家都能管；限定門店的員工只能管被指派的那家；別家商家都不行", async () => {
    const can = async (c: SupabaseClient, s: string) => (await c.rpc("can_access_store", { p_tenant: tA, p_store: s })).data;
    expect(await can(ownerA, mainA)).toBe(true);
    expect(await can(ownerA, secondA)).toBe(true);
    expect(await can(staffA, mainA)).toBe(true);     // 既有成員預設 all：跟現在一樣
    await admin.from("memberships").update({ store_scope: "listed" }).eq("id", staffMembership);
    await admin.from("member_stores").insert({ tenant_id: tA, membership_id: staffMembership, store_id: secondA });
    expect(await can(staffA, mainA)).toBe(false);
    expect(await can(staffA, secondA)).toBe(true);
    expect((await staffA.rpc("my_store_ids", { p_tenant: tA })).data).toEqual([secondA]);
    expect((await ownerA.rpc("my_store_ids", { p_tenant: tA })).data).toEqual([mainA, secondA]);
    expect(await can(ownerB, mainA)).toBe(false);
    expect((await ownerB.rpc("can_access_store", { p_tenant: tB, p_store: mainA })).data).toBe(false); // 用自己商家代號查別家的店
    // 成員只讀得到自己的門店指派；有員工管理權限的老闆讀得到全部
    expect((await staffA.from("member_stores").select("store_id")).data).toEqual([{ store_id: secondA }]);
    expect((await ownerA.from("member_stores").select("store_id").eq("tenant_id", tA)).data!.length).toBe(1);
    expect((await ownerB.from("member_stores").select("store_id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await ownerA.from("member_stores").insert({ tenant_id: tA, membership_id: staffMembership, store_id: mainA })).error).toBeTruthy();
  });

  it("換主店要先取消舊主店：直接把第二家設成主店會被擋（一家商家只能有一家主店）", async () => {
    expect((await admin.from("stores").update({ is_main: true }).eq("id", secondA)).error).toBeTruthy();
  });
});

describe("新商家預設職務與敏感權限", () => {
  const NEW_PERMS = ["finance.amount", "finance.revenue", "finance.cost", "finance.profit", "price.override", "payment.collect", "payment.refund",
    "data.export", "data.delete", "customer.contact", "customers.all", "staff.performance", "campaign.manage", "campaign.report"];

  it("權限清單有十四項敏感資料權限", async () => {
    const { data } = await admin.from("permissions").select("key").in("key", NEW_PERMS);
    expect(data!.map((p) => p.key).sort()).toEqual([...NEW_PERMS].sort());
  });

  it("既有角色（老闆、店長、員工）的權限完全沒變：沒有拿到任何新權限，也沒有幫既有商家建新職務", async () => {
    const { data } = await admin.from("role_permissions").select("permission_key, roles!inner(key, tenant_id)").is("roles.tenant_id", null).in("permission_key", NEW_PERMS);
    expect(data).toEqual([]);
    const { count } = await admin.from("roles").select("id", { count: "exact", head: true }).in("tenant_id", [tA, tB]);
    expect(count).toBe(0);
  });

  it("六種預設職務：老闆全部、店長管自己門店、副店長由老闆勾選、員工看不到金額、櫃檯可結帳、行銷看成效", async () => {
    const { data } = await admin.from("role_templates").select("key, name, store_scope, grants_all, owner_adjusts, role_template_permissions(permission_key)").is("industry_key", null).order("sort_order");
    const perms = (k: string) => data!.find((r) => r.key === k)!.role_template_permissions.map((p: { permission_key: string }) => p.permission_key);
    expect(data!.map((r) => r.name)).toEqual(["老闆", "店長", "副店長", "員工", "櫃檯", "行銷"]);
    expect(data!.find((r) => r.key === "owner")).toMatchObject({ grants_all: true, store_scope: "all" });
    expect(data!.find((r) => r.key === "store_manager")!.store_scope).toBe("listed");
    expect(data!.find((r) => r.key === "deputy_manager")!.owner_adjusts).toBe(true);
    expect(perms("store_manager")).toEqual(expect.arrayContaining(["finance.revenue", "staff.performance", "booking.all"]));
    for (const p of ["finance.cost", "finance.profit", "data.export", "data.delete", "payment.refund", "staff.manage", "settings.manage"]) expect(perms("store_manager")).not.toContain(p);
    expect(perms("staff").sort()).toEqual(["module.booking", "module.crm"]);
    expect(perms("front_desk")).toEqual(expect.arrayContaining(["payment.collect", "booking.all", "customer.contact"]));
    for (const p of ["finance.revenue", "price.override", "payment.refund"]) expect(perms("front_desk")).not.toContain(p);
    expect(perms("marketing").sort()).toEqual(["campaign.manage", "campaign.report", "module.booking_page", "module.social"]);
  });

  it("替新商家建立預設職務：只有平台管理員能做；重跑不重複、不蓋掉老闆改過的權限", async () => {
    expect((await ownerA.rpc("install_role_templates", { p_tenant: tFresh })).error?.code).toBe("42501");
    expect((await platform.rpc("install_role_templates", { p_tenant: tFresh })).data).toBe(6);
    const { data: roles } = await admin.from("roles").select("id, key, name, is_system, role_permissions(permission_key)").eq("tenant_id", tFresh);
    expect(roles!.map((r) => r.name).sort()).toEqual(["副店長", "員工", "店長", "櫃檯", "行銷", "老闆"].sort());
    expect(roles!.every((r) => !r.is_system)).toBe(true);
    const { count: allPerms } = await admin.from("permissions").select("key", { count: "exact", head: true });
    expect(roles!.find((r) => r.key === "owner")!.role_permissions.length).toBe(allPerms);
    const staffRole = roles!.find((r) => r.key === "staff")!;
    await admin.from("role_permissions").insert({ role_id: staffRole.id, permission_key: "customer.contact" }); // 老闆幫員工加開聯絡資料
    expect((await platform.rpc("install_role_templates", { p_tenant: tFresh })).data).toBe(0);
    const { data: again } = await admin.from("role_permissions").select("permission_key").eq("role_id", staffRole.id);
    expect(again!.map((p) => p.permission_key).sort()).toEqual(["customer.contact", "module.booking", "module.crm"]);
  });
});
