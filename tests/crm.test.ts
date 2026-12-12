/**
 * 第二階段 2-2：客戶資料的跨商家隔離、權限、多管道身分、同意紀錄、時間軸、追蹤任務測試。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient, noCrmOwner: SupabaseClient;
let tA: string, tB: string, tC: string;
let uOwnerA: string, uStaffA: string, uOwnerB: string;
let custA: string, custB: string;

const TABLES = ["sales_stages", "customers", "customer_identities", "contact_consents", "follow_up_tasks", "customer_events"];

beforeAll(async () => {
  const [oA, sA, oB, oC] = await Promise.all([makeUser("crm-owner-a"), makeUser("crm-staff-a"), makeUser("crm-owner-b"), makeUser("crm-owner-c")]);
  uOwnerA = oA.id; uStaffA = sA.id; uOwnerB = oB.id;
  const mk = async (name: string, slug: string) => (await admin.from("tenants").insert({ name, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB, tC] = await Promise.all([mk("客戶測試 A", "crm-a"), mk("客戶測試 B", "crm-b"), mk("客戶測試 C（沒開通）", "crm-c")]);
  const nextYear = taipeiDate(365);
  await admin.from("tenant_entitlements").insert([tA, tB].map((t) => ({ tenant_id: t, module_key: "crm", expires_on: nextYear })));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([
    { tenant_id: tA, user_id: oA.id, role_id: owner },
    { tenant_id: tA, user_id: sA.id, role_id: staff },
    { tenant_id: tB, user_id: oB.id, role_id: owner },
    { tenant_id: tC, user_id: oC.id, role_id: owner },
  ]);
  [ownerA, staffA, ownerB, noCrmOwner] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false), signIn(oC, false)]);

  await ownerA.rpc("ensure_default_stages", { p_tenant: tA });
  await ownerB.rpc("ensure_default_stages", { p_tenant: tB });
  const { data: a, error } = await staffA.from("customers").insert({ tenant_id: tA, name: "王小明", source: "IG 廣告", created_by: uStaffA }).select("id").single();
  if (error) throw error;
  custA = a!.id;
  const { data: b } = await ownerB.from("customers").insert({ tenant_id: tB, name: "B 的客人", created_by: uOwnerB }).select("id").single();
  custB = b!.id;
});

describe("客戶：跨商家隔離", () => {
  for (const table of TABLES) {
    it(`B 老闆查 ${table} → 拿不到 A 商家的任何資料`, async () => {
      const { data, error } = await ownerB.from(table).select("tenant_id");
      expect(error).toBeNull();
      expect((data ?? []).some((r: { tenant_id: string }) => r.tenant_id === tA)).toBe(false);
    });
  }
  it("沒有登入的人什麼都查不到", async () => {
    const c = anon();
    for (const t of TABLES) expect((await c.from(t).select("*")).data ?? []).toEqual([]);
  });
  it("B 老闆把 A 的客人綁到自己的管道（寫成自己的商家）→ 被拒絕", async () => {
    const { error } = await ownerB.from("customer_identities").insert({ tenant_id: tB, customer_id: custA, channel: "line", external_id: "Uxxx", created_by: uOwnerB });
    expect(error).not.toBeNull();
  });
  it("B 老闆替 A 的客人新增追蹤或備註 → 被拒絕", async () => {
    const t = await ownerB.from("follow_up_tasks").insert({ tenant_id: tA, customer_id: custA, title: "入侵", due_on: taipeiDate(1), created_by: uOwnerB });
    expect(t.error).not.toBeNull();
    const n = await ownerB.from("customer_events").insert({ tenant_id: tA, customer_id: custA, kind: "note", summary: "入侵", actor_id: uOwnerB });
    expect(n.error).not.toBeNull();
  });
  it("B 老闆把 A 的銷售階段套到自己的客人 → 被拒絕", async () => {
    const { data: stA } = await admin.from("sales_stages").select("id").eq("tenant_id", tA).limit(1).single();
    const { error } = await ownerB.from("customers").update({ stage_id: stA!.id }).eq("id", custB);
    expect(error).not.toBeNull();
  });
  it("B 老闆改 A 的客人資料 → 0 筆被修改", async () => {
    const { data } = await ownerB.from("customers").update({ name: "被改" }).eq("id", custA).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("A 老闆不能把客人「搬」到 B 商家", async () => {
    const { error } = await ownerA.from("customers").update({ tenant_id: tB }).eq("id", custA);
    expect(error).not.toBeNull();
  });
  it("客戶資料不能被刪除", async () => {
    await ownerA.from("customers").delete().eq("id", custA);
    await ownerA.from("customer_events").delete().eq("customer_id", custA);
    const { count } = await admin.from("customers").select("id", { count: "exact", head: true }).eq("id", custA);
    expect(count).toBe(1);
  });
});

describe("客戶：權限與功能授權", () => {
  it("沒開通「客戶」的商家 → 不能新增客人", async () => {
    const { data: me } = await noCrmOwner.auth.getUser();
    const { error } = await noCrmOwner.from("customers").insert({ tenant_id: tC, name: "x", created_by: me.user!.id });
    expect(error).not.toBeNull();
  });
  it("員工可以新增客人、追蹤，但不能改銷售階段設定", async () => {
    const { error } = await staffA.from("sales_stages").insert({ tenant_id: tA, name: "員工自己加" });
    expect(error).not.toBeNull();
    const { data } = await staffA.from("sales_stages").update({ name: "員工改名" }).eq("tenant_id", tA).select("id");
    expect(data ?? []).toEqual([]);
  });
  it("老闆可以新增、改名、排序銷售階段", async () => {
    const { data: s, error } = await ownerA.from("sales_stages").insert({ tenant_id: tA, name: "已簽約待付款", sort_order: 35 }).select("id").single();
    expect(error).toBeNull();
    const { data } = await ownerA.from("sales_stages").update({ name: "簽約待付款", sort_order: 36 }).eq("id", s!.id).select("name, sort_order");
    expect(data).toEqual([{ name: "簽約待付款", sort_order: 36 }]);
  });
  it("時間軸不能偽造系統事件（例如假的「收款」）", async () => {
    const { error } = await ownerA.from("customer_events").insert({ tenant_id: tA, customer_id: custA, kind: "payment", summary: "收到 100 萬", actor_id: uOwnerA });
    expect(error).not.toBeNull();
  });
  it("到期後讀不到、資料仍在；續約後恢復", async () => {
    await admin.from("tenant_entitlements").update({ expires_on: taipeiDate(-1) }).eq("tenant_id", tA).eq("module_key", "crm");
    expect((await ownerA.from("customers").select("id")).data ?? []).toEqual([]);
    const { count } = await admin.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", tA);
    expect(count).toBe(1);
    await admin.from("tenant_entitlements").update({ expires_on: taipeiDate(30) }).eq("tenant_id", tA).eq("module_key", "crm");
    expect((await ownerA.from("customers").select("id")).data?.map((x) => x.id)).toEqual([custA]);
  });
});

describe("多管道身分：不憑暱稱合併", () => {
  it("同一位客人可以綁 LINE 和 IG", async () => {
    const { error: e1 } = await ownerA.from("customer_identities").insert({ tenant_id: tA, customer_id: custA, channel: "line", external_id: "U-line-001", display_name: "小明", created_by: uOwnerA });
    const { error: e2 } = await ownerA.from("customer_identities").insert({ tenant_id: tA, customer_id: custA, channel: "instagram", external_id: "ming.wang", display_name: "小明", created_by: uOwnerA });
    expect(e1).toBeNull(); expect(e2).toBeNull();
  });
  it("另一位暱稱也叫「小明」的客人 → 可以存在，不會被合併", async () => {
    const { data: c2 } = await ownerA.from("customers").insert({ tenant_id: tA, name: "陳小明", created_by: uOwnerA }).select("id").single();
    const { error } = await ownerA.from("customer_identities").insert({ tenant_id: tA, customer_id: c2!.id, channel: "line", external_id: "U-line-999", display_name: "小明", created_by: uOwnerA });
    expect(error).toBeNull();
    const { count } = await admin.from("customers").select("id", { count: "exact", head: true }).eq("tenant_id", tA);
    expect(count).toBe(2);
  });
  it("同一個 LINE 編號不能同時綁給兩位客人", async () => {
    const { data: c3 } = await ownerA.from("customers").insert({ tenant_id: tA, name: "第三位", created_by: uOwnerA }).select("id").single();
    const { error } = await ownerA.from("customer_identities").insert({ tenant_id: tA, customer_id: c3!.id, channel: "line", external_id: "u-LINE-001", created_by: uOwnerA });
    expect(error).not.toBeNull();
  });
  it("不同商家可以各自有同一個 LINE 編號的客人（互不影響）", async () => {
    const { error } = await ownerB.from("customer_identities").insert({ tenant_id: tB, customer_id: custB, channel: "line", external_id: "U-line-001", created_by: uOwnerB });
    expect(error).toBeNull();
  });
});

describe("聯絡同意與追蹤任務", () => {
  it("撤回 LINE 同意 → LINE 的待辦追蹤自動取消，電話的追蹤不受影響", async () => {
    const due = taipeiDate(3);
    const { data: tLine } = await staffA.from("follow_up_tasks").insert({ tenant_id: tA, customer_id: custA, title: "LINE 問看看要不要報價", due_on: due, channel: "line", created_by: uStaffA }).select("id").single();
    const { data: tPhone } = await staffA.from("follow_up_tasks").insert({ tenant_id: tA, customer_id: custA, title: "打電話確認", due_on: due, channel: "phone", created_by: uStaffA }).select("id").single();
    await staffA.from("contact_consents").insert({ tenant_id: tA, customer_id: custA, channel: "line", status: "granted", recorded_by: uStaffA });
    const { error } = await staffA.from("contact_consents").insert({ tenant_id: tA, customer_id: custA, channel: "line", status: "revoked", source: "客人說先不要傳", recorded_by: uStaffA });
    expect(error).toBeNull();
    const { data: rows } = await admin.from("follow_up_tasks").select("id, status, cancel_reason").in("id", [tLine!.id, tPhone!.id]);
    const line = rows!.find((r) => r.id === tLine!.id)!, phone = rows!.find((r) => r.id === tPhone!.id)!;
    expect(line.status).toBe("cancelled");
    expect(line.cancel_reason).toContain("撤回");
    expect(phone.status).toBe("open");
  });
  it("同意紀錄不能修改或刪除（留下完整軌跡）", async () => {
    await ownerA.from("contact_consents").update({ status: "granted" }).eq("customer_id", custA);
    await ownerA.from("contact_consents").delete().eq("customer_id", custA);
    const { data } = await admin.from("contact_consents").select("status").eq("customer_id", custA).order("id");
    expect(data?.map((r) => r.status)).toEqual(["granted", "revoked"]);
  });
  it("追蹤任務可以手動取消、完成", async () => {
    const { data: t } = await ownerA.from("follow_up_tasks").insert({ tenant_id: tA, customer_id: custA, title: "寄作品集", due_on: taipeiDate(1), created_by: uOwnerA }).select("id").single();
    const { data: done } = await ownerA.from("follow_up_tasks").update({ status: "done" }).eq("id", t!.id).select("status, completed_at");
    expect(done![0].status).toBe("done");
    expect(done![0].completed_at).not.toBeNull();
    const { data: c } = await ownerA.from("follow_up_tasks").update({ status: "cancelled", cancel_reason: "客人已購買" }).eq("id", t!.id).select("status, completed_at");
    expect(c![0]).toEqual({ status: "cancelled", completed_at: null });
  });
});

describe("客戶時間軸", () => {
  it("建立、綁定管道、同意、追蹤、改階段、備註都依時間出現在時間軸", async () => {
    const { data: stages } = await ownerA.from("sales_stages").select("id, name").eq("tenant_id", tA).order("sort_order");
    await ownerA.from("customers").update({ stage_id: stages!.find((s) => s.name === "洽談中")!.id }).eq("id", custA);
    const { error } = await ownerA.from("customer_events").insert({ tenant_id: tA, customer_id: custA, kind: "note", summary: "客人想先看方案三", actor_id: uOwnerA });
    expect(error).toBeNull();
    const { data: ev } = await ownerA.from("customer_events").select("kind, summary").eq("customer_id", custA).order("id");
    const kinds = new Set(ev!.map((e) => e.kind));
    for (const k of ["created", "identity", "consent", "task", "stage", "note"]) expect(kinds.has(k)).toBe(true);
    expect(ev!.some((e) => e.summary.includes("撤回聯絡同意"))).toBe(true);
    expect(ev!.some((e) => e.summary.includes("取消追蹤") && e.summary.includes("撤回"))).toBe(true);
    expect(ev!.some((e) => e.summary === "銷售階段：未設定 → 洽談中")).toBe(true);
  });
});
