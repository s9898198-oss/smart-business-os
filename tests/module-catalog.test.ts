/**
 * 底層補強 A：功能目錄（D-047）
 * ① 只有平台管理員能新增、修改功能 ② 新增功能會一起建好使用權限與預設角色
 * ③ 新功能開通後，商家選單（my_tenant_access）就看得到 ④ 改成停售不會關掉已開通的商家
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, uniq } from "./helpers";

let platform: SupabaseClient, owner: SupabaseClient, staff: SupabaseClient;
let tenant: string;
const key = ("t_" + uniq("mod").replace(/[^a-z0-9]/g, "_")).slice(0, 30);

async function access(c: SupabaseClient) {
  const { data } = await c.rpc("my_tenant_access", { p_tenant: tenant });
  return data as { permissions: string[]; active_modules: string[] };
}

beforeAll(async () => {
  const [p, o, s] = await Promise.all([makeUser("mod-platform"), makeUser("mod-owner"), makeUser("mod-staff")]);
  await admin.from("platform_staff").insert({ user_id: p.id, platform_role: "owner" });
  tenant = (await admin.from("tenants").insert({ name: "功能目錄測試", slug: uniq("mod-t"), industry_key: "marketing_social" }).select("id").single()).data!.id;
  await admin.from("memberships").insert([
    { tenant_id: tenant, user_id: o.id, role_id: await roleId("owner") },
    { tenant_id: tenant, user_id: s.id, role_id: await roleId("staff") },
  ]);
  // 平台管理員需要兩步驟驗證（aal2）
  [platform, owner, staff] = await Promise.all([signIn(p, true), signIn(o, false), signIn(s, false)]);
});

describe("功能目錄", () => {
  it("大分類：商家後台 9 類、總平台 8 類，名稱照業主定案", async () => {
    const { data } = await admin.from("menu_groups").select("scope, name").order("sort_order");
    expect((data ?? []).filter((g) => g.scope === "tenant").map((g) => g.name)).toEqual(["營運首頁", "客戶與業務", "案件管理", "AI 智慧服務", "社群行銷", "財務管理", "預約與門市", "人員管理", "系統設定"]);
    expect((data ?? []).filter((g) => g.scope === "platform").map((g) => g.name)).toEqual(["營運首頁", "商家管理", "業務管理", "案件管理", "產品管理", "財務管理", "用量管理", "系統設定"]);
  });

  it("子功能不能掛在總平台的大分類或不存在的大分類", async () => {
    const r = await platform.rpc("register_module", { p_key: key.slice(0, 28) + "x", p_name: "x", p_description: "", p_group: "p_sales", p_dev_status: "planned", p_stage_label: "", p_depends_on: [], p_roles: [] });
    expect(r.error?.code).toBe("22023");
    const r2 = await platform.rpc("update_module_info", { p_key: "crm", p_name: "客戶", p_description: "", p_group: "nope", p_dev_status: "released", p_stage_label: "" });
    expect(r2.error?.code).toBe("22023");
  });

  it("目前功能已歸類：第二階段做好的是已上架、掛在對應大分類，其他是規劃中", async () => {
    const { data } = await admin.from("modules").select("key, group_key, dev_status").in("key", ["crm", "catalog", "order", "booking"]);
    const by = Object.fromEntries((data ?? []).map((m) => [m.key, m]));
    expect(by.crm).toMatchObject({ group_key: "t_customer", dev_status: "released" });
    expect(by.catalog).toMatchObject({ group_key: "t_customer", dev_status: "released" });
    expect(by.order).toMatchObject({ group_key: "t_case", dev_status: "released" });
    expect(by.booking).toMatchObject({ group_key: "t_booking", dev_status: "beta" }); // 美業 B1 開始測試
  });

  it("商家老闆不能新增或修改功能", async () => {
    const r1 = await owner.rpc("register_module", { p_key: key, p_name: "偷加", p_description: "", p_group: "t_settings", p_dev_status: "released", p_stage_label: "", p_depends_on: [], p_roles: [] });
    expect(r1.error?.code).toBe("42501");
    const r2 = await owner.rpc("update_module_info", { p_key: "crm", p_name: "改名", p_description: "", p_group: "t_settings", p_dev_status: "retired", p_stage_label: "" });
    expect(r2.error?.code).toBe("42501");
    const { error } = await owner.from("modules").update({ dev_status: "retired" }).eq("key", "crm");
    const { data } = await admin.from("modules").select("dev_status").eq("key", "crm").single();
    expect(error || data!.dev_status === "released").toBeTruthy();
    expect(data!.dev_status).toBe("released");
  });

  it("平台管理員新增功能：目錄、權限、預設角色一次建好", async () => {
    const { error } = await platform.rpc("register_module", {
      p_key: key, p_name: "案件追蹤測試", p_description: "測試用", p_group: "t_case", p_dev_status: "planned",
      p_stage_label: "測試", p_depends_on: ["crm"], p_roles: ["manager"],
    });
    expect(error).toBeNull();
    const { data: m } = await admin.from("modules").select("name, group_key, dev_status, depends_on").eq("key", key).single();
    expect(m).toMatchObject({ name: "案件追蹤測試", group_key: "t_case", dev_status: "planned", depends_on: ["crm"] });
    const { data: rp } = await admin.from("role_permissions").select("roles(key)").eq("permission_key", `module.${key}`);
    const roles = (rp ?? []).map((r) => (Array.isArray(r.roles) ? r.roles[0]?.key : (r.roles as { key: string } | null)?.key)).sort();
    expect(roles).toEqual(["manager", "owner"]);
    const dup = await platform.rpc("register_module", { p_key: key, p_name: "重複", p_description: "", p_group: "t_settings", p_dev_status: "planned", p_stage_label: "", p_depends_on: [], p_roles: [] });
    expect(dup.error?.code).toBe("23505");
    const bad = await platform.rpc("register_module", { p_key: "Bad Key", p_name: "x", p_description: "", p_group: "t_settings", p_dev_status: "planned", p_stage_label: "", p_depends_on: [], p_roles: [] });
    expect(bad.error).not.toBeNull();
  });

  it("開通後老闆看得到（依賴也要開），員工沒有預設權限就看不到", async () => {
    await platform.rpc("update_module_info", { p_key: key, p_name: "案件追蹤測試", p_description: "測試用", p_group: "t_case", p_dev_status: "released", p_stage_label: "測試" });
    await platform.rpc("set_manual_entitlement", { p_tenant: tenant, p_module: key, p_enabled: true, p_expires: null, p_note: "測試" });
    expect((await access(owner)).active_modules).not.toContain(key);   // 依賴的「客戶」還沒開
    await platform.rpc("set_manual_entitlement", { p_tenant: tenant, p_module: "crm", p_enabled: true, p_expires: null, p_note: "測試" });
    await admin.rpc("recompute_tenant_entitlements", { p_tenant: tenant });
    const a = await access(owner);
    expect(a.active_modules).toContain(key);
    expect(a.permissions).toContain(`module.${key}`);
    expect((await access(staff)).permissions).not.toContain(`module.${key}`);
  });

  it("改成停售：已開通的商家照常使用，資料不動", async () => {
    const { error } = await platform.rpc("update_module_info", { p_key: key, p_name: "案件追蹤測試", p_description: "", p_group: "t_case", p_dev_status: "retired", p_stage_label: "" });
    expect(error).toBeNull();
    expect((await access(owner)).active_modules).toContain(key);
    const { data } = await admin.from("entitlement_sources").select("status").eq("tenant_id", tenant).eq("module_key", key);
    expect((data ?? []).every((s) => s.status === "active")).toBe(true);
  });
});
