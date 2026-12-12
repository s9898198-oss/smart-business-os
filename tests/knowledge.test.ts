/**
 * 知識庫：員工只看生效中、不是只有老闆看的；改內容自動留版本；均祐企業知識匯入（先預覽、不重複、對帳）。
 * 全部是假資料。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { importKnowledge, knowledgeFile, type KnowledgeFile } from "@/lib/legacy/knowledge";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient, ownerC: SupabaseClient;
let tA: string, tB: string, tC: string, uA: string;

beforeAll(async () => {
  const [oA, sA, oB, oC] = await Promise.all([makeUser("kn-owner-a"), makeUser("kn-staff-a"), makeUser("kn-owner-b"), makeUser("kn-owner-c")]);
  uA = oA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB, tC] = await Promise.all([mk("kn-a"), mk("kn-b"), mk("kn-c")]);
  await admin.from("tenant_entitlements").insert([
    ...[tA, tB].map((t) => ({ tenant_id: t, module_key: "knowledge", expires_on: taipeiDate(365) })),
    { tenant_id: tC, module_key: "crm", expires_on: taipeiDate(365) },   // C 沒開知識庫
  ]);
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([{ tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff },
    { tenant_id: tB, user_id: oB.id, role_id: owner }, { tenant_id: tC, user_id: oC.id, role_id: owner }]);
  [ownerA, staffA, ownerB, ownerC] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false), signIn(oC, false)]);
});

const add = (db: SupabaseClient, t: string, by: string, o: Record<string, unknown>) =>
  db.from("knowledge_items").insert({ tenant_id: t, title: "報價一律報未稅價", content: "客人問價格時，報的都是未稅價。", created_by: by, updated_by: by, ...o }).select("id").single();

describe("誰看得到", () => {
  it("員工只看得到生效中、不是只有老闆看的；老闆全部看得到", async () => {
    await add(ownerA, tA, uA, { title: "公開規則", status: "active" });
    await add(ownerA, tA, uA, { title: "老闆的秘訣", status: "active", owner_only: true });
    await add(ownerA, tA, uA, { title: "還在想的點子", status: "draft" });
    await add(ownerA, tA, uA, { title: "舊規則", status: "retired" });
    const titles = async (db: SupabaseClient) => ((await db.from("knowledge_items").select("title").eq("tenant_id", tA).order("title")).data ?? []).map((r) => r.title);
    expect(await titles(staffA)).toEqual(["公開規則"]);
    expect((await titles(ownerA)).length).toBe(4);
  });

  it("別家、沒開知識庫的都看不到；員工、別家都不能新增或修改", async () => {
    expect((await ownerB.from("knowledge_items").select("id").eq("tenant_id", tA)).data).toEqual([]);
    expect((await add(ownerC, tC, (await ownerC.auth.getUser()).data.user!.id, {})).error).not.toBeNull();
    const uS = (await staffA.auth.getUser()).data.user!.id;
    expect((await add(staffA, tA, uS, {})).error).not.toBeNull();
    const { data: one } = await ownerA.from("knowledge_items").select("id").eq("tenant_id", tA).eq("title", "公開規則").single();
    expect((await staffA.from("knowledge_items").update({ title: "偷改" }).eq("id", one!.id).select("id")).data ?? []).toEqual([]);
    expect((await ownerB.from("knowledge_items").update({ title: "偷改" }).eq("id", one!.id).select("id")).data ?? []).toEqual([]);
    expect((await ownerB.rpc("update_knowledge", { p_id: one!.id, p_title: "偷改", p_content: "x", p_applies_when: "", p_rationale: "", p_outcome: "", p_tags: [], p_origin: "user_decision", p_verification: "unverified", p_owner_only: false, p_reason: "" })).error).not.toBeNull();
    // 不能自己改版本號、搬遷編號
    expect((await ownerA.from("knowledge_items").update({ version: 99 } as never).eq("id", one!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("knowledge_items").update({ legacy_ref: "x" } as never).eq("id", one!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("knowledge_items").delete().eq("id", one!.id).select("id")).data ?? []).toEqual([]);
  });
});

describe("版本", () => {
  it("改內容 → 舊內容留成一版、版本號 +1、記下為什麼改；只改狀態不算新版本；確認生效會記時間", async () => {
    const { data: k } = await add(ownerA, tA, uA, { title: "交付規則", content: "每月交 30 則", status: "draft", tags: ["交付"] });
    const { data: v, error } = await ownerA.rpc("update_knowledge", { p_id: k!.id, p_title: "交付規則", p_content: "每月交 30 則，影音和圖文各半", p_applies_when: "", p_rationale: "",
      p_outcome: "", p_tags: ["交付", "合約"], p_origin: "user_decision", p_verification: "verified", p_owner_only: false, p_reason: "客人問清楚了" });
    expect(error).toBeNull();
    expect(v).toBe(2);
    const { data: hist } = await ownerA.from("knowledge_versions").select("version, snapshot, change_reason").eq("item_id", k!.id);
    expect(hist).toEqual([{ version: 1, snapshot: expect.objectContaining({ content: "每月交 30 則", tags: ["交付"] }), change_reason: "客人問清楚了" }]);
    await ownerA.from("knowledge_items").update({ status: "active", updated_by: uA }).eq("id", k!.id);
    const { data: now } = await ownerA.from("knowledge_items").select("version, approved_at").eq("id", k!.id).single();
    expect(now!.version).toBe(2);
    expect(now!.approved_at).not.toBeNull();
    expect((await staffA.from("knowledge_versions").select("id").eq("item_id", k!.id)).data).toEqual([]);
  });
});

describe("均祐企業知識匯入", () => {
  const file = (): KnowledgeFile => knowledgeFile.parse({
    kind: "junyo-knowledge", version: 1, counts: { items: 3, active: 2, draft: 1, retired: 0, owner_only: 1, tags: 4, versions: 4 },
    items: [
      { ref: "k1", code: "KN-PRICING-001", title: "三方案價格（未稅）", content: "方案一、二、三的價格。", applies_when: "客人問價格", rationale: "", outcome: "", origin: "user_decision", status: "active", verification: "verified",
        owner_only: false, confidence: null, version: 2, created_at: "2026-12-04T10:00:00+08:00", updated_at: "2026-12-06T10:00:00+08:00", approved_at: "2026-12-04T10:00:00+08:00",
        tags: ["定價", "話術"], sources: [{ type: "document", ref: "交接包", date: "2026-12-04", excerpt: "" }],
        versions: [{ version: 1, snapshot: { title: "三方案價格", content: "舊價格" }, change_reason: "從交接文件匯入初版", at: "2026-12-04T10:00:00+08:00" },
                   { version: 2, snapshot: { title: "三方案價格（未稅）", content: "方案一、二、三的價格。" }, change_reason: "改成未稅", at: "2026-12-06T10:00:00+08:00" }] },
      { ref: "k2", code: "KN-SECRET-001", title: "成交秘訣", content: "只給老闆看。", applies_when: "", rationale: "", outcome: "", origin: "user_experience", status: "active", verification: "observed",
        owner_only: true, confidence: 80, version: 1, created_at: "2026-12-04T10:00:00+08:00", updated_at: "2026-12-04T10:00:00+08:00", approved_at: null,
        tags: ["商業秘訣"], sources: [], versions: [{ version: 1, snapshot: { title: "成交秘訣", content: "舊寫法" }, change_reason: "", at: null },
                                                // 均祐企業改了內容卻沒把條目版本號往上加
                                                { version: 2, snapshot: { title: "成交秘訣", content: "只給老闆看。" }, change_reason: "系統更正", at: null }] },
      { ref: "k3", code: "KN-IDEA-001", title: "網站＋社群套餐", content: "規劃中構想。", applies_when: "", rationale: "", outcome: "", origin: "user_idea", status: "draft", verification: "unverified",
        owner_only: false, confidence: null, version: 1, created_at: "2026-12-05T10:00:00+08:00", updated_at: "2026-12-05T10:00:00+08:00", approved_at: null,
        tags: ["新事業"], sources: [], versions: [
          // 均祐企業的更正：改之前先存一份舊內容（存了兩次），目前內容比兩份都新
          { version: 1, snapshot: { title: "網站＋社群套餐", content: "舊構想" }, change_reason: "系統更正：原本的寫法有誤，舊版留存", at: null },
          { version: 2, snapshot: { title: "網站＋社群套餐", content: "舊構想" }, change_reason: "再更正一次", at: null }] },
    ],
  });

  it("預覽不寫入；匯入後條數、狀態、只有老闆、標籤、歷史版本都對得上；生效的有確認時間", async () => {
    const pre = await importKnowledge(admin, tB, uA, file(), true);
    expect(pre).toMatchObject({ added: 3, existed: 0, versions: 4, bos: null });
    expect((await admin.from("knowledge_items").select("id").eq("tenant_id", tB)).data).toEqual([]);
    const r = await importKnowledge(admin, tB, uA, file(), false);
    expect(r).toMatchObject({ added: 3, versions: 4, bos: { items: 3, active: 2, draft: 1, retired: 0, ownerOnly: 1, tags: 4, versions: 4 } });
    expect((await admin.from("knowledge_items").select("version").eq("tenant_id", tB).eq("legacy_ref", "k3").single()).data).toEqual({ version: 3 });
    const { data: k1 } = await admin.from("knowledge_items").select("id, version, code, approved_at, created_at, tags").eq("tenant_id", tB).eq("legacy_ref", "k1").single();
    expect(k1).toMatchObject({ version: 2, code: "KN-PRICING-001", tags: ["定價", "話術"] });
    expect(new Date(k1!.created_at).toISOString()).toBe("2026-12-04T02:00:00.000Z");
    const { data: k2 } = await admin.from("knowledge_items").select("id, approved_at, version").eq("tenant_id", tB).eq("legacy_ref", "k2").single();
    expect(k2!.approved_at).not.toBeNull();
    expect(k2!.version).toBe(2);
    expect((await admin.from("knowledge_versions").select("version, snapshot").eq("item_id", k2!.id)).data).toEqual([{ version: 1, snapshot: { title: "成交秘訣", content: "舊寫法" } }]);
    expect((await admin.from("knowledge_versions").select("version, change_reason").eq("item_id", k1!.id)).data).toEqual([{ version: 1, change_reason: "從交接文件匯入初版" }]);
  });

  it("再匯一次不重複；在 BOS 改過的不會被蓋掉", async () => {
    const { data: k1 } = await admin.from("knowledge_items").select("id").eq("tenant_id", tB).eq("legacy_ref", "k1").single();
    await ownerB.rpc("update_knowledge", { p_id: k1!.id, p_title: "三方案價格（未稅，BOS 改過）", p_content: "新內容", p_applies_when: "", p_rationale: "", p_outcome: "",
      p_tags: ["定價"], p_origin: "user_decision", p_verification: "verified", p_owner_only: false, p_reason: "測試" });
    const again = await importKnowledge(admin, tB, uA, file(), false);
    expect(again).toMatchObject({ added: 0, existed: 3, bos: { items: 3 } });
    expect((await admin.from("knowledge_items").select("title, version").eq("id", k1!.id).single()).data).toEqual({ title: "三方案價格（未稅，BOS 改過）", version: 3 });
  });

  it("檔案格式檢查：亂填的狀態、來源會被擋", () => {
    const bad = JSON.parse(JSON.stringify(file()));
    bad.items[0].status = "deleted";
    expect(knowledgeFile.safeParse(bad).success).toBe(false);
    const bad2 = JSON.parse(JSON.stringify(file()));
    bad2.items[0].origin = "hack";
    expect(knowledgeFile.safeParse(bad2).success).toBe(false);
  });
});
