/**
 * 知識庫分類型（D-052 提案 A）：自有企業／通用商業／產業＋可給 AI 使用。
 * 現有資料一律自有企業－廣告行銷公司、AI 關閉；機密不能共用；只有平台負責人能改；改類型留版本。全部是假資料。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, uniq } from "./helpers";

let pOwner: SupabaseClient, pAdmin: SupabaseClient, merchant: SupabaseClient;
let uOwner: string;
const T = (s: string) => uniq(s);

const upd = (db: SupabaseClient, id: string, o: Partial<{ kind: string; business: string | null; industry: string | null; ai: boolean; secret: boolean }>) =>
  db.rpc("update_platform_knowledge", {
    p_id: id, p_title: T("知識"), p_content: "內容", p_applies_when: "", p_rationale: "", p_outcome: "", p_tags: [], p_origin: "user_decision",
    p_verification: "unverified", p_owner_only: o.secret ?? false, p_reason: "測試", p_company: "", p_category: "",
    p_kind: o.kind ?? "own_business", p_business: o.business ?? null, p_industry: o.industry ?? null, p_ai_usable: o.ai ?? false,
  });

beforeAll(async () => {
  const [po, pa, mo] = await Promise.all([makeUser("kk-p-owner"), makeUser("kk-p-admin"), makeUser("kk-m-owner")]);
  uOwner = po.id;
  await admin.from("platform_staff").insert([{ user_id: po.id, platform_role: "owner" }, { user_id: pa.id, platform_role: "admin" }]);
  const t = (await admin.from("tenants").insert({ name: "類型測試商家", slug: uniq("kk-t"), industry_key: "car_detailing" }).select("id").single()).data!.id;
  await admin.from("memberships").insert({ tenant_id: t, user_id: mo.id, role_id: await roleId("owner") });
  [pOwner, pAdmin, merchant] = await Promise.all([signIn(po, false), signIn(pa, false), signIn(mo, false)]);
});

describe("知識類型", () => {
  it("我們自己的事業有三個；商家讀不到事業清單", async () => {
    const { data } = await pOwner.from("own_businesses").select("key, name").order("sort_order");
    expect(data).toEqual([{ key: "ad_marketing", name: "廣告行銷公司" }, { key: "brand_web", name: "品牌形象網站" }, { key: "bos_system", name: "BOS 系統事業" }]);
    expect((await merchant.from("own_businesses").select("key")).data ?? []).toEqual([]);
  });

  it("新增沒指定類型（例如均祐企業匯入）→ 自有企業－廣告行銷公司、AI 關閉", async () => {
    const { data } = await pOwner.from("platform_knowledge_items").insert({ title: T("沒指定類型"), content: "x", created_by: uOwner, updated_by: uOwner })
      .select("kind, business_key, industry_key, ai_usable").single();
    expect(data).toEqual({ kind: "own_business", business_key: "ad_marketing", industry_key: null, ai_usable: false });
  });

  it("欄位要對得上：產業知識一定要有產業、通用不能掛事業；機密不能設成通用或產業", async () => {
    const ins = (o: Record<string, unknown>) => pOwner.from("platform_knowledge_items").insert({ title: T("規則"), content: "x", created_by: uOwner, updated_by: uOwner, ...o }).select("id");
    expect((await ins({ kind: "industry", business_key: null })).error).not.toBeNull();
    expect((await ins({ kind: "general" })).error).not.toBeNull();   // business_key 預設 ad_marketing → 通用不能有事業
    expect((await ins({ kind: "general", business_key: null, owner_only: true })).error).not.toBeNull();
    expect((await ins({ kind: "industry", business_key: null, industry_key: "car_detailing" })).error).toBeNull();
    expect((await ins({ kind: "general", business_key: null, ai_usable: true })).error).toBeNull();
  });

  it("平台負責人改類型 → 留一版；其他平台管理員、商家都改不了", async () => {
    const { data: k } = await pOwner.from("platform_knowledge_items").insert({ title: T("知識"), content: "內容", created_by: uOwner, updated_by: uOwner }).select("id, version").single();
    const { data: v, error } = await upd(pOwner, k!.id, { kind: "industry", industry: "car_detailing", ai: true });
    expect(error).toBeNull();
    expect(v).toBe(k!.version + 1);
    const { data: now } = await admin.from("platform_knowledge_items").select("kind, business_key, industry_key, ai_usable").eq("id", k!.id).single();
    expect(now).toEqual({ kind: "industry", business_key: null, industry_key: "car_detailing", ai_usable: true });
    const { data: hist } = await admin.from("platform_knowledge_versions").select("snapshot").eq("item_id", k!.id).eq("version", k!.version).single();
    expect(hist!.snapshot).toMatchObject({ kind: "own_business", business_key: "ad_marketing", ai_usable: false });
    for (const db of [pAdmin, merchant]) expect((await upd(db, k!.id, { kind: "general" })).error).not.toBeNull();
    // 機密改成共用 → 拒絕
    expect((await upd(pOwner, k!.id, { kind: "general", secret: true })).error).not.toBeNull();
  });

  it("舊版修改（13 個參數）照常可用，而且不會動到類型", async () => {
    const { data: k } = await pOwner.from("platform_knowledge_items").insert({ title: T("舊版"), content: "a", created_by: uOwner, updated_by: uOwner, kind: "general", business_key: null, ai_usable: true }).select("id").single();
    const { error } = await pOwner.rpc("update_platform_knowledge", { p_id: k!.id, p_title: T("舊版"), p_content: "b", p_applies_when: "", p_rationale: "", p_outcome: "", p_tags: [], p_origin: "user_decision", p_verification: "unverified", p_owner_only: false, p_reason: "", p_company: "", p_category: "" });
    expect(error).toBeNull();
    expect((await admin.from("platform_knowledge_items").select("kind, ai_usable, content").eq("id", k!.id).single()).data).toEqual({ kind: "general", ai_usable: true, content: "b" });
  });
});
