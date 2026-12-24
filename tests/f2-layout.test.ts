/**
 * F2 選單、手機分頁、角色首頁改讀產業設定檔＋個人偏好＋功能改名
 * 重點：① 非美業商家的選單、手機分頁、「更多」跟 F1 一模一樣（拿 F1 的選單程式逐一比對）
 * ② 美業跟 F1 只差在「新增客戶」改叫「新增顧客」 ③ 設定檔可以改卡片、順序、分頁，寫錯會被擋
 * ④ 個人偏好存在帳號上（換裝置還在）、只能讀寫自己的 ⑤ 改名只改顯示名稱
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, uniq } from "./helpers";
import type { ModuleInfo, TenantContext } from "@/lib/tenant";
import { parseIndustryConfig, type IndustryConfig } from "@/lib/industry/config";
import { customerWord, resolveRoleLayout } from "@/lib/industry/layout";
import { buildTenantNav } from "@/lib/tenant-nav";
import { buildTenantNavF1 } from "./fixtures/tenant-nav-f1";

let modules: ModuleInfo[] = [];
let roles: { key: string; name: string; perms: string[] }[] = [];
let configs: { name: string; config: IndustryConfig }[] = [];

beforeAll(async () => {
  const [{ data: m }, { data: r }, { data: v }] = await Promise.all([
    admin.from("modules").select("key, name, description, depends_on, sort_order, group_key, dev_status, stage_label").order("sort_order"),
    admin.from("roles").select("key, name, role_permissions(permission_key)").is("tenant_id", null),
    // 只拿正式的六個產業模板（其他測試檔會暫時建測試用模板）
    admin.from("industry_template_versions").select("template_key, version, config").in("template_key", ["beauty", "car_detailing", "interior_design", "marketing_social", "other", "wedding_photo"]).order("template_key").order("version"),
  ]);
  modules = (m ?? []) as ModuleInfo[];
  roles = (r ?? []).map((x) => ({ key: x.key, name: x.name, perms: (x.role_permissions as { permission_key: string }[]).map((p) => p.permission_key) }));
  // 自訂角色：老闆權限但沒有預約（美業商家裡不能用預約的人）
  const owner = roles.find((x) => x.key === "owner")!;
  roles.push({ key: "custom_no_booking", name: "自訂", perms: owner.perms.filter((p) => !p.startsWith("module.booking")) });
  roles.push({ key: "custom_crm_only", name: "只看客戶", perms: ["module.crm"] });
  configs = [{ name: "沒有設定", config: {} }, ...(v ?? []).map((x) => {
    const p = parseIndustryConfig(x.config);
    expect(p.ok, `${x.template_key} 第 ${x.version} 版`).toBe(true);
    return { name: `${x.template_key} v${x.version}`, config: p.config };
  })];
});

const FUTURE = "2099-12-31", PAST = "2020-01-01";
function makeCtx(o: { config: IndustryConfig; perms: string[]; active: string[]; expired?: string[]; platform?: boolean; roleName?: string }): TenantContext {
  return {
    user: { id: "u1", email: "u@example.test", aal: "aal1", isPlatformStaff: false, isPlatformAdmin: false, mfaRequired: false, hasVerifiedFactor: false } as unknown as TenantContext["user"],
    tenant: {
      id: "t1", slug: "shop", name: "測試店", status: "active", isPlatform: !!o.platform, industryKey: "x", industryName: "x",
      industryConfig: o.config, industries: [], businessScale: null, contactPhone: null, contactEmail: null, primaryColor: "#000", logoUrl: null,
    },
    role: { key: "r", name: o.roleName ?? "r", rank: 1 },
    permissions: new Set(o.perms),
    activeModules: new Set(o.active),
    modules,
    entitlements: [
      ...o.active.map((k) => ({ module_key: k, status: "active", starts_on: "2026-01-01", expires_on: FUTURE })),
      ...(o.expired ?? []).map((k) => ({ module_key: k, status: "active", starts_on: "2026-01-01", expires_on: PAST })),
    ],
  };
}

const MODULE_SETS: { name: string; active: string[]; expired?: string[] }[] = [
  { name: "全部開通", active: ["booking", "booking_page", "quote", "crm", "catalog", "order", "line_confirm", "social", "ai_chat"] },
  { name: "預約＋客戶", active: ["booking", "crm"] },
  { name: "預約＋線上預約頁＋客戶＋案件", active: ["booking", "booking_page", "crm", "order"] },
  { name: "沒有預約", active: ["crm", "catalog", "order", "social"] },
  { name: "只有客戶", active: ["crm"] },
  { name: "都沒開", active: [] },
  { name: "案件已到期", active: ["booking", "crm", "catalog"], expired: ["order"] },
  { name: "預約已到期", active: ["crm", "order"], expired: ["booking"] },
];

function* matrix() {
  for (const c of configs) for (const r of roles) for (const ms of MODULE_SETS) for (const solo of [false, true]) for (const platform of [false, true]) {
    yield { label: `${c.name}｜${r.key}｜${ms.name}｜${solo ? "一人" : "多人"}${platform ? "｜平台" : ""}`, ctx: makeCtx({ config: c.config, perms: r.perms, active: ms.active, expired: ms.expired, platform, roleName: r.name }), solo, isBeauty: c.config.home === "beauty" };
  }
}

/**
 * 業主 12/24 起的刻意差異：一般版面的手機分頁，報價試算（還沒開發的空殼）讓位給「報價與案件」、自己排到最後。
 * 這裡把 F1 的「手機分頁＋更多」照這條規則重排，其他（桌機選單、未開通）仍要跟 F1 一模一樣。
 */
function f1WithQuoteDemoted(ctx: Parameters<typeof buildTenantNav>[0], solo: boolean) {
  const f1 = buildTenantNavF1(ctx, { solo });
  if (resolveRoleLayout(ctx) || !f1.nav.some((i) => i.icon === "quote")) return f1;
  const icons = f1.nav.slice(1).map((i) => i.icon);
  const order = icons.map((k) => (k === "quote" && icons.includes("order") ? "order" : k)).filter((k, i, all) => k !== "quote" && all.indexOf(k) === i);
  const items = [...order, "quote"].map((k) => f1.nav.find((i) => i.icon === k)!);
  const more = f1.mobileTabs.at(-1)!;
  return { ...f1, mobileTabs: [f1.nav[0], ...items.slice(0, 3), more], moreItems: [...items.slice(3), ...f1.moreItems.slice(Math.max(0, items.length - 3))] };
}

describe("選單：F2 改讀設定檔，跟 F1 比對", () => {
  it("非美業（含沒有設定的商家）：桌機選單、未開通清單完全一樣；手機分頁與「更多」只差報價試算讓位給案件", () => {
    let n = 0;
    for (const m of matrix()) {
      if (m.isBeauty) continue;
      expect(buildTenantNav(m.ctx, { solo: m.solo }), m.label).toEqual(f1WithQuoteDemoted(m.ctx, m.solo));
      n++;
    }
    // 10 版非美業設定＋沒有設定 × 5 種角色 × 8 種開通組合 × 一人／多人 × 一般／平台
    expect(n).toBe(11 * 5 * 8 * 2 * 2);
  });

  it("美業：只差在客戶的子選單「新增客戶」改叫「新增顧客」；不能用預約的人（一般版面）客戶也改叫顧客、子選單跟美業版面同順序；其他全部一樣", () => {
    let n = 0;
    const differences = new Set<string>();
    for (const m of matrix()) {
      if (!m.isBeauty) continue;
      const now = buildTenantNav(m.ctx, { solo: m.solo }), f1 = f1WithQuoteDemoted(m.ctx, m.solo);
      // 只抹掉「稱呼」與客戶子選單的順序，其他（項目、網址、順序、分頁、更多、未開通）都要一樣
      const norm = (x: unknown) => JSON.parse(JSON.stringify(x).replaceAll("顧客", "客戶"), (k, v) =>
        k === "children" && Array.isArray(v) && v.some((c: { href: string }) => c.href.endsWith("/crm")) ? [...v].sort((p: { href: string }, q: { href: string }) => p.href.localeCompare(q.href)) : v);
      expect(norm(now), m.label).toEqual(norm(f1));
      const a = JSON.stringify(now), b = JSON.stringify(f1);
      if (a !== b) differences.add(resolveRoleLayout(m.ctx) ? "美業版面：新增顧客" : "一般版面：客戶改叫顧客");
      n++;
    }
    expect(n).toBe(2 * 5 * 8 * 2 * 2);
    expect([...differences].sort()).toEqual(["一般版面：客戶改叫顧客", "美業版面：新增顧客"]);
  });

  it("美業老闆的選單與手機分頁照設定檔（今日／預約／新增／顧客／更多）", () => {
    const owner = roles.find((r) => r.key === "owner")!;
    const ctx = makeCtx({ config: configs.find((c) => c.name === "beauty v2")!.config, perms: owner.perms, active: MODULE_SETS[0].active });
    const nav = buildTenantNav(ctx, { solo: false });
    expect(nav.nav.map((x) => x.label)).toEqual(["經營總覽", "預約總表", "報價試算", "顧客", "商品與價格", "報價與案件", "LINE 確認收款", "社群行銷", "智慧接待"]);
    expect(nav.mobileTabs.map((x) => x.label)).toEqual(["經營總覽", "預約", "新增", "顧客", "更多"]);
    expect(nav.nav.find((x) => x.label === "顧客")!.children!.map((c) => c.label)).toEqual(["顧客名單", "新增顧客", "粉專訊息"]);
    expect(nav.moreItems.slice(0, 3).map((x) => x.label)).toEqual(["服務項目", "人員與班表", "線上預約"]);
  });
});

describe("手機底部選單：報價試算讓位給案件（業主 12/24）", () => {
  const owner = () => roles.find((r) => r.key === "owner")!;
  const nav = (active: string[], expired?: string[]) => buildTenantNav(makeCtx({ config: {}, perms: owner().perms, active, expired }));
  const icons = (x: { icon: string }[]) => x.map((i) => i.icon);
  it("報價試算、客戶、商品、案件都有開：案件在第二格，報價試算收進「更多」，電腦選單不變", () => {
    const n = nav(["quote", "crm", "catalog", "order", "social"]);
    expect(icons(n.mobileTabs)).toEqual(["home", "order", "crm", "catalog", "more"]);
    expect(icons(n.moreItems)).toContain("quote");
    expect(icons(n.moreItems)).not.toContain("order");
    expect(icons(n.nav)).toContain("quote");
  });
  it("只開報價試算：還有空位，照樣看得到", () => {
    expect(icons(nav(["quote"]).mobileTabs)).toEqual(["home", "quote", "more"]);
  });
  it("沒開報價試算：順序不變", () => {
    expect(icons(nav(["crm", "catalog", "order", "social"]).mobileTabs)).toEqual(["home", "crm", "catalog", "order", "more"]);
  });
});

describe("設定檔可以調整版面（之後的新版模板不用改程式）", () => {
  const owner = () => roles.find((r) => r.key === "owner")!;
  const beauty = (extra: IndustryConfig) => makeCtx({ config: { home: "beauty", customer_label: "顧客", ...extra }, perms: owner().perms, active: MODULE_SETS[0].active });

  it("沒寫的項目用美業預設值；寫了的以設定檔為準", () => {
    expect(resolveRoleLayout(beauty({}))!.cards.owner).toEqual(["quick", "owner_kpi", "todo", "sources", "share_link", "today_list"]);
    const l = resolveRoleLayout(beauty({ home_cards: { owner: ["sources", "quick"] } }))!;
    expect(l.cards.owner).toEqual(["sources", "quick"]);
    expect(l.cards.staff).toEqual(["quick", "next", "today_list"]);
  });

  it("選單順序：nav_first 指定的功能排最前面", () => {
    const nav = buildTenantNav(beauty({ nav_first: ["crm", "booking"] }));
    expect(nav.nav.map((x) => x.icon).slice(0, 3)).toEqual(["home", "crm", "booking"]);
  });

  it("手機分頁：沒權限的功能直接略過；沒寫「更多」也一定會補上", () => {
    const tabs = buildTenantNav(beauty({ mobile_tabs: ["home", "social", "catalog", "crm", "booking"] })).mobileTabs.map((x) => x.label);
    expect(tabs).toEqual(["經營總覽", "社群行銷", "商品與價格", "顧客", "更多"]);
    const staff = roles.find((r) => r.key === "staff")!;
    const t2 = buildTenantNav(makeCtx({ config: { home: "beauty", mobile_tabs: ["home", "social", "new", "more"] }, perms: staff.perms, active: MODULE_SETS[0].active })).mobileTabs.map((x) => x.label);
    expect(t2).toEqual(["我的今日", "新增", "更多"]);
  });

  it("共用頁面稱呼：美業預設「顧客」，apply_labels=false 就維持「客戶」；其他產業一律「客戶」", () => {
    expect(customerWord(beauty({}))).toBe("顧客");
    expect(customerWord(beauty({ apply_labels: false }))).toBe("客戶");
    expect(customerWord(makeCtx({ config: { customer_label: "屋主" }, perms: owner().perms, active: [] }))).toBe("客戶");
    expect(customerWord(makeCtx({ config: { customer_label: "車主", apply_labels: true }, perms: owner().perms, active: [] }))).toBe("車主");
  });

  it("程式這邊的格式檢查跟資料庫一致：新項目寫錯會被擋", () => {
    expect(parseIndustryConfig({ home: "beauty", nav_first: ["booking"], home_cards: { owner: ["quick"] }, apply_labels: true }).ok).toBe(true);
    for (const bad of [
      { nav_first: ["booking"] },
      { home: "beauty", nav_first: ["booking", "booking"] },
      { home: "beauty", home_cards: { boss: ["quick"] } },
      { home: "beauty", home_cards: { owner: ["quick", "quick"] } },
      { home: "beauty", home_cards: { owner: ["revenue"] } },
      { home: "beauty", home_cards: { owner: [] } },
      { apply_labels: "yes" },
    ]) expect(parseIndustryConfig(bad).ok, JSON.stringify(bad)).toBe(false);
  });
});

describe("資料庫：設定檔新項目的格式檢查", () => {
  const errs = async (p: unknown) => ((await admin.rpc("industry_config_errors", { p })).data ?? []) as string[];
  it("正確的新項目通過；既有 12 版模板設定全部仍然通過", async () => {
    expect(await errs({ home: "beauty", nav_first: ["booking", "crm"], home_cards: { owner: ["quick", "todo"], solo: ["next"] }, apply_labels: false })).toEqual([]);
    const { data } = await admin.from("industry_template_versions").select("config");
    expect(data!.length).toBeGreaterThanOrEqual(12);
    for (const r of data!) expect(await errs(r.config)).toEqual([]);
  });
  it("寫錯的每一種都有中文說明", async () => {
    expect(await errs({ nav_first: ["booking"] })).toEqual(["選單順序、首頁卡片要搭配首頁類型（home）一起設定"]);
    expect(await errs({ home: "beauty", nav_first: ["nope"] })).toEqual(['nav_first 有不存在的功能："nope"']);
    expect(await errs({ home: "beauty", nav_first: ["crm", "crm"] })).toEqual(["nav_first 重複：crm"]);
    expect(await errs({ home: "beauty", nav_first: [] })).toEqual(["nav_first 要是 1～5 個功能代號"]);
    expect(await errs({ home: "beauty", home_cards: { boss: ["quick"] } })).toEqual(["home_cards 只能有 owner、manager、staff、solo 四種畫面"]);
    expect((await errs({ home: "beauty", home_cards: { owner: ["quick", "quick"] } }))[0]).toMatch(/^home_cards\.owner 要是 1～8 張不重複的卡片/);
    expect((await errs({ home: "beauty", home_cards: { staff: ["revenue"] } }))[0]).toMatch(/^home_cards\.staff /);
    expect(await errs({ apply_labels: "yes" })).toEqual(["apply_labels 要是 true 或 false"]);
  });
  it("模板存錯會被擋（22023），不會變成新版", async () => {
    const before = (await admin.from("industry_templates").select("version").eq("key", "other").single()).data!.version;
    const { error } = await admin.from("industry_templates").update({ config: { home_cards: { owner: ["quick"] } } }).eq("key", "other");
    expect(error?.code).toBe("22023");
    expect((await admin.from("industry_templates").select("version").eq("key", "other").single()).data!.version).toBe(before);
  });
});

describe("個人偏好：存在帳號上", () => {
  let tA: string, tB: string, uA: { id: string; email: string; password: string }, uB: { id: string; email: string; password: string }, uOther: { id: string; email: string; password: string };
  let a1: SupabaseClient, a2: SupabaseClient, b: SupabaseClient, other: SupabaseClient;
  beforeAll(async () => {
    [uA, uB, uOther] = await Promise.all([makeUser("f2-owner"), makeUser("f2-manager"), makeUser("f2-other")]);
    const mk = async (name: string) => (await admin.from("tenants").insert({ name, slug: uniq(name), industry_key: "beauty" }).select("id").single()).data!.id as string;
    [tA, tB] = await Promise.all([mk("f2-a"), mk("f2-b")]);
    const [owner, manager] = await Promise.all([roleId("owner"), roleId("manager")]);
    await admin.from("memberships").insert([
      { tenant_id: tA, user_id: uA.id, role_id: owner }, { tenant_id: tA, user_id: uB.id, role_id: manager },
      { tenant_id: tB, user_id: uOther.id, role_id: owner },
    ]);
    // a1、a2＝同一個帳號在兩台裝置登入
    [a1, a2, b, other] = await Promise.all([signIn(uA, false), signIn(uA, false), signIn(uB, false), signIn(uOther, false)]);
  });

  it("在一台裝置存，另一台裝置登入讀得到（換裝置還在）", async () => {
    const { error } = await a1.from("user_preferences").upsert({ user_id: uA.id, tenant_id: tA, key: "home_view", value: "mine" }, { onConflict: "user_id,tenant_id,key" });
    expect(error).toBeNull();
    await a1.from("user_preferences").upsert({ user_id: uA.id, tenant_id: tA, key: "booking_view", value: "list" }, { onConflict: "user_id,tenant_id,key" });
    const { data } = await a2.from("user_preferences").select("key, value").eq("tenant_id", tA).order("key");
    expect(data).toEqual([{ key: "booking_view", value: "list" }, { key: "home_view", value: "mine" }]);
    // 改回來也同步
    await a2.from("user_preferences").upsert({ user_id: uA.id, tenant_id: tA, key: "home_view", value: "shop" }, { onConflict: "user_id,tenant_id,key" });
    expect((await a1.from("user_preferences").select("value").eq("tenant_id", tA).eq("key", "home_view").single()).data!.value).toBe("shop");
  });

  it("同一家店的其他人看不到、也改不到別人的偏好", async () => {
    expect((await b.from("user_preferences").select("user_id").eq("tenant_id", tA)).data).toEqual([]);
    const ins = await b.from("user_preferences").insert({ user_id: uA.id, tenant_id: tA, key: "home_view", value: "mine" });
    expect(ins.error?.code).toBe("42501");
    const upd = await b.from("user_preferences").update({ value: "mine" }).eq("user_id", uA.id).select("user_id");
    expect(upd.data ?? []).toEqual([]);
    const del = await b.from("user_preferences").delete().eq("user_id", uA.id).select("user_id");
    expect(del.data ?? []).toEqual([]);
    expect((await admin.from("user_preferences").select("value").eq("user_id", uA.id).eq("key", "home_view").single()).data!.value).toBe("shop");
  });

  it("不是這家店的成員不能替這家店存偏好；未登入一律拒絕", async () => {
    const r = await other.from("user_preferences").insert({ user_id: uOther.id, tenant_id: tA, key: "home_view", value: "mine" });
    expect(r.error?.code).toBe("42501");
    const a = await anon().from("user_preferences").select("user_id");
    expect(a.error?.code).toBe("42501");
  });

  it("只收認得的項目與值", async () => {
    for (const row of [{ key: "home_view", value: "boss" }, { key: "booking_view", value: "grid" }, { key: "theme", value: "dark" }, { key: "home_view", value: { v: "mine" } }]) {
      const r = await a1.from("user_preferences").upsert({ user_id: uA.id, tenant_id: tA, ...row }, { onConflict: "user_id,tenant_id,key" });
      expect(r.error?.code, JSON.stringify(row)).toBe("23514");
    }
  });

  it("偏好只影響畫面：沒有改到任何人的角色或權限", async () => {
    const { data } = await admin.from("memberships").select("user_id, role_id").in("tenant_id", [tA, tB]).order("user_id");
    expect(data!.length).toBe(3);
    const [owner, manager] = await Promise.all([roleId("owner"), roleId("manager")]);
    expect(data!.find((m) => m.user_id === uA.id)!.role_id).toBe(owner);
    expect(data!.find((m) => m.user_id === uB.id)!.role_id).toBe(manager);
  });
});

describe("對外名稱（D-060）", () => {
  it("商家客服改叫智慧接待、AI 智慧服務改叫智慧經營；功能代號不變", async () => {
    const [{ data: m }, { data: p }, { data: g }] = await Promise.all([
      admin.from("modules").select("key, name, description").eq("key", "ai_chat").single(),
      admin.from("permissions").select("key, name").eq("key", "module.ai_chat").single(),
      admin.from("menu_groups").select("key, name").eq("key", "t_ai").single(),
    ]);
    expect(m).toEqual({ key: "ai_chat", name: "智慧接待", description: "即時回覆客人的詢問" });
    expect(p).toEqual({ key: "module.ai_chat", name: "使用智慧接待" });
    expect(g).toEqual({ key: "t_ai", name: "智慧經營" });
  });
});
