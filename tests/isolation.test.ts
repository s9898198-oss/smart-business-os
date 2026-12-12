/**
 * 跨商家攻擊測試（SECURITY.md 第 3 節）＋權限與功能授權測試。
 * 直接以各種身分連到資料庫，證明「就算程式寫錯」資料庫本身也會擋住。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { createHash } from "node:crypto";

let platform: SupabaseClient, platformAal1: SupabaseClient;
let ownerA: SupabaseClient, ownerAAal1: SupabaseClient, ownerB: SupabaseClient, staffA: SupabaseClient;
let tenantA: { id: string; slug: string }, tenantB: { id: string; slug: string };
let recordA: { id: string; public_code: string; created_at: string };
let recordB: { id: string };

beforeAll(async () => {
  const [pUser, oA, oB, sA] = await Promise.all([makeUser("platform"), makeUser("owner-a"), makeUser("owner-b"), makeUser("staff-a")]);
  await admin.from("platform_staff").insert({ user_id: pUser.id, platform_role: "owner" });

  const { data: a } = await admin.from("tenants").insert({ name: "測試汽車美容 A", slug: uniq("car-a"), industry_key: "car_detailing" }).select("id, slug").single();
  const { data: b } = await admin.from("tenants").insert({ name: "測試婚紗 B", slug: uniq("wed-b"), industry_key: "wedding_photo" }).select("id, slug").single();
  tenantA = a!; tenantB = b!;
  await admin.from("tenant_branding").insert([{ tenant_id: a!.id }, { tenant_id: b!.id }]);
  const nextYear = taipeiDate(365);
  await admin.from("tenant_entitlements").insert([
    { tenant_id: a!.id, module_key: "booking", expires_on: nextYear },
    { tenant_id: a!.id, module_key: "line_confirm", expires_on: nextYear },
    { tenant_id: b!.id, module_key: "quote", expires_on: nextYear },
  ]);
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: a!.id, user_id: oA.id, role_id: owner },
    { tenant_id: b!.id, user_id: oB.id, role_id: owner },
    { tenant_id: a!.id, user_id: sA.id, role_id: staff },
  ]);
  const { data: rA } = await admin.from("module_test_records").insert({ tenant_id: a!.id, module_key: "booking", content: "到期測試 001", created_by: oA.id }).select("id, public_code, created_at").single();
  const { data: rB } = await admin.from("module_test_records").insert({ tenant_id: b!.id, module_key: "quote", content: "B 的報價測試", created_by: oB.id }).select("id").single();
  recordA = rA!; recordB = rB!;
  await admin.from("audit_logs").insert([
    { tenant_id: a!.id, action: "test", summary: "A 的紀錄" },
    { tenant_id: b!.id, action: "test", summary: "B 的紀錄" },
    { tenant_id: null, action: "test", summary: "平台紀錄" },
  ]);

  [platform, ownerA, ownerB, staffA] = await Promise.all([signIn(pUser, true), signIn(oA, true), signIn(oB, true), signIn(sA, false)]);
  // 同一位老闆「沒有」通過兩步驟驗證的連線（模擬只拿到密碼的攻擊者）
  ownerAAal1 = await signIn(oA, false);
  platformAal1 = await signIn(pUser, false);
});

describe("攻擊 1：改網址中的編號，讀別家的資料", () => {
  it("A 店員工用 B 店測試資料的編號查詢 → 查不到", async () => {
    const { data } = await staffA.from("module_test_records").select("*").eq("id", recordB.id);
    expect(data).toEqual([]);
  });
  it("A 老闆用 B 店的網址代號查商家 → 查不到（連名稱都拿不到）", async () => {
    const { data } = await ownerA.from("tenants").select("id, name").eq("slug", tenantB.slug);
    expect(data).toEqual([]);
  });
  it("A 老闆用 B 店的商家編號查商家 → 查不到", async () => {
    const { data } = await ownerA.from("tenants").select("id").eq("id", tenantB.id);
    expect(data).toEqual([]);
  });
});

describe("攻擊 2：直接呼叫 API 查別家資料", () => {
  for (const table of ["tenants", "tenant_branding", "tenant_entitlements", "memberships", "invitations", "module_test_records", "audit_logs"]) {
    it(`A 老闆查 ${table} 只會拿到自己商家的資料`, async () => {
      const col = table === "tenants" ? "id" : "tenant_id";
      const { data, error } = await ownerA.from(table).select(col);
      expect(error).toBeNull();
      const ids = new Set((data ?? []).map((r: Record<string, string>) => r[col]));
      expect(ids.has(tenantB.id)).toBe(false);
    });
  }
  it("A 老闆的操作紀錄看不到平台紀錄", async () => {
    const { data } = await ownerA.from("audit_logs").select("tenant_id, summary");
    expect((data ?? []).some((r) => r.tenant_id === null)).toBe(false);
    expect((data ?? []).some((r) => r.summary === "A 的紀錄")).toBe(true);
  });
  it("沒有登入的人什麼都查不到", async () => {
    const c = anon();
    for (const t of ["tenants", "memberships", "audit_logs", "invitations", "module_test_records", "profiles"]) {
      const { data } = await c.from(t).select("*");
      expect(data ?? []).toEqual([]);
    }
  });
});

describe("攻擊 3：冒用別家身分寫入資料", () => {
  it("A 老闆把測試資料寫進 B 店 → 被資料庫拒絕", async () => {
    const { data: me } = await ownerA.auth.getUser();
    const { error } = await ownerA.from("module_test_records").insert({ tenant_id: tenantB.id, module_key: "quote", content: "入侵", created_by: me.user!.id });
    expect(error).not.toBeNull();
  });
  it("A 老闆修改 B 店的聯絡電話 → 0 筆被修改", async () => {
    const { data } = await ownerA.from("tenants").update({ contact_phone: "0900000000" }).eq("id", tenantB.id).select("id");
    expect(data ?? []).toEqual([]);
    const { data: b } = await admin.from("tenants").select("contact_phone").eq("id", tenantB.id).single();
    expect(b!.contact_phone).toBeNull();
  });
  it("A 老闆把自己加入 B 店成員 → 被拒絕", async () => {
    const { data: me } = await ownerA.auth.getUser();
    const { error } = await ownerA.from("memberships").insert({ tenant_id: tenantB.id, user_id: me.user!.id, role_id: await roleId("owner") });
    expect(error).not.toBeNull();
  });
});

describe("攻擊 4：沒開通的功能直接呼叫", () => {
  it("A 店沒開通報價，A 老闆新增報價測試資料 → 被拒絕", async () => {
    const { data: me } = await ownerA.auth.getUser();
    const { error } = await ownerA.from("module_test_records").insert({ tenant_id: tenantA.id, module_key: "quote", content: "x", created_by: me.user!.id });
    expect(error).not.toBeNull();
  });
  it("A 老闆不能自己幫自己開通或延長功能", async () => {
    const { error: e1 } = await ownerA.from("tenant_entitlements").insert({ tenant_id: tenantA.id, module_key: "quote" });
    expect(e1).not.toBeNull();
    const { data } = await ownerA.from("tenant_entitlements").update({ expires_on: "2099-12-31" }).eq("tenant_id", tenantA.id).select("id");
    expect(data ?? []).toEqual([]);
  });
});

describe("攻擊 5：員工呼叫老闆專屬操作", () => {
  it("A 店員工修改商家聯絡電話 → 0 筆被修改", async () => {
    const { data } = await staffA.from("tenants").update({ contact_phone: "02-0000-0002" }).eq("id", tenantA.id).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("A 店員工看不到其他成員、邀請、操作紀錄", async () => {
    const { data: m } = await staffA.from("memberships").select("user_id");
    expect(m?.length).toBe(1);
    const { data: i } = await staffA.from("invitations").select("id");
    expect(i ?? []).toEqual([]);
    const { data: a } = await staffA.from("audit_logs").select("id");
    expect(a ?? []).toEqual([]);
  });
  it("A 店員工不能寫操作紀錄、不能改成員角色", async () => {
    const { error } = await staffA.from("audit_logs").insert({ tenant_id: tenantA.id, action: "fake", summary: "偽造" });
    expect(error).not.toBeNull();
    const { data } = await staffA.from("memberships").update({ role_id: await roleId("owner") }).eq("tenant_id", tenantA.id).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("老闆只拿到密碼、沒通過兩步驟驗證 → 不能改商家設定", async () => {
    const { data } = await ownerAAal1.from("tenants").update({ contact_phone: "0911111111" }).eq("id", tenantA.id).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("老闆通過兩步驟驗證 → 可以改自己商家的聯絡電話", async () => {
    const { data } = await ownerA.from("tenants").update({ contact_phone: "02-0000-0001" }).eq("id", tenantA.id).select("contact_phone");
    expect(data?.[0]?.contact_phone).toBe("02-0000-0001");
  });
  it("老闆不能改商家狀態或網址代號（只有平台可以）", async () => {
    const { error: e1 } = await ownerA.from("tenants").update({ status: "active" }).eq("id", tenantA.id);
    expect(e1).not.toBeNull();
    const { error: e2 } = await ownerA.from("tenants").update({ slug: "hijack" }).eq("id", tenantA.id);
    expect(e2).not.toBeNull();
  });
  it("平台管理員只拿到密碼、沒通過兩步驟驗證 → 看不到任何商家", async () => {
    const { data } = await platformAal1.from("tenants").select("id");
    expect(data ?? []).toEqual([]);
  });
});

describe("攻擊 6：一次性連結改一個字元", () => {
  it("邀請連結改一個字元 → 無效；原連結只能用一次", async () => {
    const { lookupInvitation, consumeInvitation } = await import("@/lib/invitations");
    const token = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-abcde";
    const { data: inv } = await admin.from("invitations").insert({
      tenant_id: tenantA.id, email: "x@example.test", role_id: await roleId("staff"),
      token_hash: createHash("sha256").update(token).digest("hex"), expires_at: new Date(Date.now() + 3600e3).toISOString(),
    }).select("id").single();
    const tampered = token.slice(0, -1) + (token.endsWith("e") ? "f" : "e");
    expect(await lookupInvitation(tampered)).toBeNull();
    const ok = await lookupInvitation(token);
    expect(ok?.state).toBe("valid");
    const u = await makeUser("invitee");
    expect(await consumeInvitation(ok!, u.id)).toBe(true);
    expect(await consumeInvitation(ok!, u.id)).toBe(false);
    expect((await lookupInvitation(token))?.state).toBe("used");
    await admin.from("memberships").delete().eq("user_id", u.id);
    await admin.from("invitations").delete().eq("id", inv!.id);
  });
  it("過期的邀請 → 無法使用", async () => {
    const { lookupInvitation } = await import("@/lib/invitations");
    const token = "expired-token-0123456789abcdefghijklmnop";
    await admin.from("invitations").insert({
      tenant_id: tenantA.id, email: "y@example.test", role_id: await roleId("staff"),
      token_hash: createHash("sha256").update(token).digest("hex"), expires_at: new Date(Date.now() - 1000).toISOString(),
    });
    expect((await lookupInvitation(token))?.state).toBe("expired");
  });
});

describe("攻擊 7：功能到期", () => {
  it("到期後無法讀寫，資料仍保留；續約後是同一筆資料", async () => {
    // 到期日改成昨天（平台管理員走「手動開通」來源，不能直接改 tenant_entitlements）
    await platform.rpc("set_manual_entitlement", { p_tenant: tenantA.id, p_module: "booking", p_enabled: true, p_expires: taipeiDate(-1), p_note: null });
    const { data: during } = await ownerA.from("module_test_records").select("id").eq("tenant_id", tenantA.id);
    expect(during ?? []).toEqual([]);
    const { data: me } = await ownerA.auth.getUser();
    const { error } = await ownerA.from("module_test_records").insert({ tenant_id: tenantA.id, module_key: "booking", content: "到期後新增", created_by: me.user!.id });
    expect(error).not.toBeNull();
    const { data: access } = await ownerA.rpc("my_tenant_access", { p_tenant: tenantA.id });
    expect((access as { active_modules: string[] }).active_modules).not.toContain("booking");
    // 平台後台仍看得到保留的資料
    const { data: retained } = await platform.from("module_test_records").select("id").eq("tenant_id", tenantA.id).eq("module_key", "booking");
    expect(retained?.length).toBe(1);
    // 到期日當天仍可使用
    await platform.rpc("set_manual_entitlement", { p_tenant: tenantA.id, p_module: "booking", p_enabled: true, p_expires: taipeiDate(0), p_note: null });
    const { data: today } = await ownerA.from("module_test_records").select("id").eq("tenant_id", tenantA.id);
    expect(today?.length).toBe(1);
    // 改回明年
    await platform.rpc("set_manual_entitlement", { p_tenant: tenantA.id, p_module: "booking", p_enabled: true, p_expires: taipeiDate(365), p_note: null });
    const { data: after } = await ownerA.from("module_test_records").select("id, public_code, content, created_at").eq("tenant_id", tenantA.id);
    expect(after).toEqual([{ id: recordA.id, public_code: recordA.public_code, content: "到期測試 001", created_at: recordA.created_at }]);    // 平台管理員也不能繞過來源直接改有效授權
    const { error: direct } = await platform.from("tenant_entitlements").update({ expires_on: taipeiDate(-1) }).eq("tenant_id", tenantA.id).eq("module_key", "booking");
    expect(direct).not.toBeNull();
  });
  it("商家被停用 → 成員看不到任何資料", async () => {
    await admin.from("tenants").update({ status: "suspended" }).eq("id", tenantB.id);
    const { data } = await ownerB.from("tenants").select("id");
    expect(data ?? []).toEqual([]);
    await admin.from("tenants").update({ status: "active" }).eq("id", tenantB.id);
  });
});

describe("選單與權限判斷", () => {
  it("A 老闆：預約、LINE 確認收款；沒有報價", async () => {
    const { data } = await ownerA.rpc("my_tenant_access", { p_tenant: tenantA.id });
    expect((data as { active_modules: string[] }).active_modules).toEqual(["booking", "line_confirm"]);
    expect((data as { permissions: string[] }).permissions).toContain("settings.manage");
  });
  it("B 老闆：只有報價", async () => {
    const { data } = await ownerB.rpc("my_tenant_access", { p_tenant: tenantB.id });
    expect((data as { active_modules: string[] }).active_modules).toEqual(["quote"]);
  });
  it("A 員工：沒有設定、員工管理、操作紀錄權限", async () => {
    const { data } = await staffA.rpc("my_tenant_access", { p_tenant: tenantA.id });
    const p = (data as { permissions: string[] }).permissions;
    expect(p).not.toContain("settings.manage");
    expect(p).not.toContain("staff.manage");
    expect(p).not.toContain("audit.read");
  });
  it("A 老闆查 B 店的權限 → 不是成員、沒有任何權限", async () => {
    const { data } = await ownerA.rpc("my_tenant_access", { p_tenant: tenantB.id });
    expect(data).toEqual({ is_member: false, permissions: [], active_modules: [] });
  });
});

describe("產業選項", () => {
  it("有「廣告行銷／社群經營」與「其他（自行輸入）」", async () => {
    const { data } = await admin.from("industry_templates").select("key, name");
    const keys = (data ?? []).map((r) => r.key);
    expect(keys).toContain("marketing_social");
    expect(keys).toContain("other");
  });
  it("選「其他」但沒填產業名稱 → 資料庫拒絕；有填 → 成功", async () => {
    const { error: e1 } = await admin.from("tenants").insert({ name: "其他測試", slug: uniq("other-x"), industry_key: "other" });
    expect(e1).not.toBeNull();
    const { data, error: e2 } = await admin.from("tenants").insert({ name: "其他測試", slug: uniq("other-y"), industry_key: "other", industry_custom: "寵物美容" }).select("industry_custom").single();
    expect(e2).toBeNull();
    expect(data!.industry_custom).toBe("寵物美容");
  });
  it("A 老闆看不到 B 店的自訂產業名稱", async () => {
    const { data } = await ownerA.from("tenants").select("industry_custom").eq("id", tenantB.id);
    expect(data).toEqual([]);
  });
});

describe("攻擊 8：跨商家讀取單筆商家設定（店名、電話、信箱、品牌）", () => {
  const secretB = { phone: "02-9999-8888", email: "secret-b@example.com", display: "B 店秘密顯示名稱" };
  const secretA = { phone: "02-7777-6666", email: "secret-a@example.com", display: "A 店秘密顯示名稱" };
  beforeAll(async () => {
    await admin.from("tenants").update({ contact_phone: secretB.phone, contact_email: secretB.email }).eq("id", tenantB.id);
    await admin.from("tenants").update({ contact_phone: secretA.phone, contact_email: secretA.email }).eq("id", tenantA.id);
    await admin.from("tenant_branding").update({ display_name: secretB.display }).eq("tenant_id", tenantB.id);
    await admin.from("tenant_branding").update({ display_name: secretA.display }).eq("tenant_id", tenantA.id);
  });

  const cases = () => [
    { who: "A 老闆讀 B 店", client: ownerA, target: tenantB, secret: secretB, name: "測試婚紗 B" },
    { who: "B 老闆讀 A 店", client: ownerB, target: tenantA, secret: secretA, name: "測試汽車美容 A" },
    { who: "A 店員工讀 B 店", client: staffA, target: tenantB, secret: secretB, name: "測試婚紗 B" },
  ];

  it("用對方商家編號讀整筆商家設定（所有欄位）→ 0 筆", async () => {
    for (const c of cases()) {
      const { data, error } = await c.client.from("tenants").select("*").eq("id", c.target.id);
      expect(error, c.who).toBeNull();
      expect(data, c.who).toEqual([]);
    }
  });
  it("指定「只要一筆」讀對方商家 → 回傳錯誤、沒有任何資料", async () => {
    for (const c of cases()) {
      const { data, error } = await c.client.from("tenants").select("*").eq("id", c.target.id).single();
      expect(data, c.who).toBeNull();
      expect(error, c.who).not.toBeNull();
    }
  });
  it("讀對方品牌設定（顯示名稱、顏色、標誌）→ 0 筆", async () => {
    for (const c of cases()) {
      const { data } = await c.client.from("tenant_branding").select("*").eq("tenant_id", c.target.id);
      expect(data, c.who).toEqual([]);
    }
  });
  it("用對方的電話、信箱、店名反查 → 0 筆", async () => {
    for (const c of cases()) {
      const byPhone = await c.client.from("tenants").select("id").eq("contact_phone", c.secret.phone);
      const byEmail = await c.client.from("tenants").select("id").eq("contact_email", c.secret.email);
      const byName = await c.client.from("tenants").select("id").eq("name", c.name);
      expect([byPhone.data, byEmail.data, byName.data], c.who).toEqual([[], [], []]);
    }
  });
  it("讀全部商家 → 回傳內容完全不含對方店名、電話、信箱、顯示名稱", async () => {
    for (const c of cases()) {
      const { data: t } = await c.client.from("tenants").select("*");
      const { data: br } = await c.client.from("tenant_branding").select("*");
      const dump = JSON.stringify([t, br]);
      for (const s of [c.name, c.secret.phone, c.secret.email, c.secret.display, c.target.id]) {
        expect(dump.includes(s), `${c.who}：${s}`).toBe(false);
      }
    }
  });
  it("自己的商家仍讀得到自己的電話（證明不是全部擋掉）", async () => {
    const { data } = await ownerA.from("tenants").select("contact_phone").eq("id", tenantA.id).single();
    expect(data!.contact_phone).toBe(secretA.phone);
  });
});

describe("兩步驟驗證由本人選擇（D-036）", () => {
  let ownerC: SupabaseClient, platformNoMfa: SupabaseClient;
  let tenantC: { id: string; slug: string };
  beforeAll(async () => {
    const [oC, p2] = await Promise.all([makeUser("owner-c-nomfa"), makeUser("platform-nomfa")]);
    await admin.from("platform_staff").insert({ user_id: p2.id, platform_role: "admin" });
    const { data: c } = await admin.from("tenants").insert({ name: "測試店 C", slug: uniq("shop-c"), industry_key: "car_detailing" }).select("id, slug").single();
    tenantC = c!;
    await admin.from("memberships").insert({ tenant_id: c!.id, user_id: oC.id, role_id: await roleId("owner") });
    [ownerC, platformNoMfa] = await Promise.all([signIn(oC, false), signIn(p2, false)]);
  });

  it("沒開兩步驟的老闆只用密碼 → 可以讀、改自己商家的電話", async () => {
    const { data } = await ownerC.from("tenants").update({ contact_phone: "02-3333-0001" }).eq("id", tenantC.id).select("contact_phone");
    expect(data?.[0]?.contact_phone).toBe("02-3333-0001");
  });
  it("沒開兩步驟的老闆 → 仍然讀不到別家商家", async () => {
    const { data } = await ownerC.from("tenants").select("id, name, contact_phone").in("id", [tenantA.id, tenantB.id]);
    expect(data).toEqual([]);
  });
  it("有開兩步驟的老闆只用密碼 → 連自己商家都讀不到、也沒有權限", async () => {
    const { data } = await ownerAAal1.from("tenants").select("id").eq("id", tenantA.id);
    expect(data).toEqual([]);
    const { data: acc } = await ownerAAal1.rpc("my_tenant_access", { p_tenant: tenantA.id });
    expect(acc).toEqual({ is_member: false, permissions: [], active_modules: [] });
  });
  it("沒開兩步驟的平台管理員只用密碼 → 可以看所有商家", async () => {
    const { data } = await platformNoMfa.from("tenants").select("id").in("id", [tenantA.id, tenantB.id, tenantC.id]);
    expect((data ?? []).length).toBe(3);
  });
  it("有開兩步驟的平台管理員只用密碼 → 看不到任何商家", async () => {
    const { data } = await platformAal1.from("tenants").select("id");
    expect(data).toEqual([]);
  });
});
