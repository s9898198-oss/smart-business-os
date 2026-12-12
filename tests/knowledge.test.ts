/**
 * 企業知識庫（總平台）：商家身分一律讀不到、寫不到；其他平台管理員只看生效中、不是機密的；
 * 改內容自動留版本；均祐企業知識匯入（先預覽、不重複、對帳）。全部是假資料。
 */
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, uniq } from "./helpers";
const anonStorage = () => anon().storage.from("knowledge");
import { importKnowledge, knowledgeFile, type KnowledgeFile } from "@/lib/legacy/knowledge";
import { prepareFiles, verifyFiles, downloadLinks, KN_BUCKET } from "@/lib/knowledge/files";
import { categoryFromTags } from "@/lib/knowledge/categories";
import { createHash } from "node:crypto";

let pOwner: SupabaseClient, pAdmin: SupabaseClient, merchant: SupabaseClient, merchantStaff: SupabaseClient;
let uOwner: string, uAdmin: string, uMerchant: string;
const T = (s: string) => uniq(s);   // 平台層沒有商家之分，用這次測試專屬的標題、編號，重跑也不會撞到

beforeAll(async () => {
  const [po, pa, mo, ms] = await Promise.all([makeUser("kn-p-owner"), makeUser("kn-p-admin"), makeUser("kn-m-owner"), makeUser("kn-m-staff")]);
  [uOwner, uAdmin, uMerchant] = [po.id, pa.id, mo.id];
  await admin.from("platform_staff").insert([{ user_id: po.id, platform_role: "owner" }, { user_id: pa.id, platform_role: "admin" }]);
  const t = (await admin.from("tenants").insert({ name: "知識測試商家", slug: uniq("kn-t"), industry_key: "marketing_social" }).select("id").single()).data!.id;
  await admin.from("memberships").insert([{ tenant_id: t, user_id: mo.id, role_id: await roleId("owner") }, { tenant_id: t, user_id: ms.id, role_id: await roleId("staff") }]);
  [pOwner, pAdmin, merchant, merchantStaff] = await Promise.all([signIn(po, false), signIn(pa, false), signIn(mo, false), signIn(ms, false)]);
});

const add = (db: SupabaseClient, by: string, o: Record<string, unknown>) =>
  db.from("platform_knowledge_items").insert({ title: T("報價一律報未稅價"), content: "客人問價格時，報的都是未稅價。", created_by: by, updated_by: by, ...o }).select("id").single();
const mine = async (db: SupabaseClient) =>
  ((await db.from("platform_knowledge_items").select("title").like("title", `%${uniq("")}`).order("title")).data ?? []).map((r) => r.title);

describe("誰看得到", () => {
  it("平台負責人全部看得到；其他平台管理員只看生效中、不是機密的；商家老闆、員工都看不到", async () => {
    for (const [title, o] of [["公開規則", { status: "active" }], ["老闆的秘訣", { status: "active", owner_only: true }], ["還在想的點子", { status: "draft" }], ["舊規則", { status: "retired" }]] as const)
      expect((await add(pOwner, uOwner, { title: T(title), ...o })).error).toBeNull();
    expect((await mine(pOwner)).length).toBe(4);
    expect(await mine(pAdmin)).toEqual([T("公開規則")]);
    expect(await mine(merchant)).toEqual([]);
    expect(await mine(merchantStaff)).toEqual([]);
  });

  it("只有平台負責人能新增、修改；不能改版本號、搬遷編號；不能刪除", async () => {
    expect((await add(pAdmin, uAdmin, {})).error).not.toBeNull();
    expect((await add(merchant, uMerchant, {})).error).not.toBeNull();
    const { data: one } = await pOwner.from("platform_knowledge_items").select("id").eq("title", T("公開規則")).single();
    for (const db of [pAdmin, merchant]) {
      expect((await db.from("platform_knowledge_items").update({ title: "偷改" }).eq("id", one!.id).select("id")).data ?? []).toEqual([]);
      expect((await db.rpc("update_platform_knowledge", { p_id: one!.id, p_title: "偷改", p_content: "x", p_applies_when: "", p_rationale: "", p_outcome: "", p_tags: [], p_origin: "user_decision", p_verification: "unverified", p_owner_only: false, p_reason: "", p_company: "", p_category: "" })).error).not.toBeNull();
    }
    expect((await pOwner.from("platform_knowledge_items").update({ version: 99 } as never).eq("id", one!.id).select("id")).error).not.toBeNull();
    expect((await pOwner.from("platform_knowledge_items").update({ legacy_ref: "x" } as never).eq("id", one!.id).select("id")).error).not.toBeNull();
    expect((await pOwner.from("platform_knowledge_items").delete().eq("id", one!.id).select("id")).data ?? []).toEqual([]);
    expect((await pOwner.from("platform_knowledge_items").select("title").eq("id", one!.id).single()).data).toEqual({ title: T("公開規則") });
  });
});

describe("版本", () => {
  it("改內容 → 舊內容留成一版、版本號 +1、記下為什麼改；只改狀態不算新版本；確認生效會記時間；歷史只有平台負責人看得到", async () => {
    const { data: k } = await add(pOwner, uOwner, { title: T("交付規則"), content: "每月交 30 則", status: "draft", tags: ["交付"] });
    const { data: v, error } = await pOwner.rpc("update_platform_knowledge", { p_id: k!.id, p_title: T("交付規則"), p_content: "每月交 30 則，影音和圖文各半", p_applies_when: "", p_rationale: "",
      p_outcome: "", p_tags: ["交付", "合約"], p_origin: "user_decision", p_verification: "verified", p_owner_only: false, p_reason: "客人問清楚了", p_company: "均祐企業", p_category: "交付" });
    expect(error).toBeNull();
    expect(v).toBe(2);
    expect((await pOwner.from("platform_knowledge_items").select("company, category").eq("id", k!.id).single()).data).toEqual({ company: "均祐企業", category: "交付" });
    const { data: hist } = await pOwner.from("platform_knowledge_versions").select("version, snapshot, change_reason").eq("item_id", k!.id);
    expect(hist).toEqual([{ version: 1, snapshot: expect.objectContaining({ content: "每月交 30 則", tags: ["交付"] }), change_reason: "客人問清楚了" }]);
    await pOwner.from("platform_knowledge_items").update({ status: "active", updated_by: uOwner }).eq("id", k!.id);
    const { data: now } = await pOwner.from("platform_knowledge_items").select("version, approved_at").eq("id", k!.id).single();
    expect(now!.version).toBe(2);
    expect(now!.approved_at).not.toBeNull();
    expect((await pAdmin.from("platform_knowledge_versions").select("id").eq("item_id", k!.id)).data).toEqual([]);
    expect((await merchant.from("platform_knowledge_versions").select("id").eq("item_id", k!.id)).data).toEqual([]);
  });
});

describe("均祐企業知識匯入", () => {
  const file = (): KnowledgeFile => knowledgeFile.parse({
    kind: "junyo-knowledge", version: 1, counts: { items: 3, active: 2, draft: 1, retired: 0, owner_only: 1, tags: 4, versions: 4 },
    items: [
      { ref: T("k1"), code: "KN-PRICING-001", title: "三方案價格（未稅）", content: "方案一、二、三的價格。", applies_when: "客人問價格", rationale: "", outcome: "", origin: "user_decision", status: "active", verification: "verified",
        owner_only: false, confidence: null, version: 2, created_at: "2026-12-04T10:00:00+08:00", updated_at: "2026-12-06T10:00:00+08:00", approved_at: "2026-12-04T10:00:00+08:00",
        tags: ["定價", "話術"], sources: [{ type: "document", ref: "交接包", date: "2026-12-04", excerpt: "" }],
        versions: [{ version: 1, snapshot: { title: "三方案價格", content: "舊價格" }, change_reason: "從交接文件匯入初版", at: "2026-12-04T10:00:00+08:00" },
                   { version: 2, snapshot: { title: "三方案價格（未稅）", content: "方案一、二、三的價格。" }, change_reason: "改成未稅", at: "2026-12-06T10:00:00+08:00" }] },
      { ref: T("k2"), code: "KN-SECRET-001", title: "成交秘訣", content: "只給老闆看。", applies_when: "", rationale: "", outcome: "", origin: "user_experience", status: "active", verification: "observed",
        owner_only: true, confidence: 80, version: 1, created_at: "2026-12-04T10:00:00+08:00", updated_at: "2026-12-04T10:00:00+08:00", approved_at: null,
        tags: ["商業秘訣"], sources: [], versions: [{ version: 1, snapshot: { title: "成交秘訣", content: "舊寫法" }, change_reason: "", at: null },
                                                // 均祐企業改了內容卻沒把條目版本號往上加
                                                { version: 2, snapshot: { title: "成交秘訣", content: "只給老闆看。" }, change_reason: "系統更正", at: null }] },
      { ref: T("k3"), code: "KN-IDEA-001", title: "網站＋社群套餐", content: "規劃中構想。", applies_when: "", rationale: "", outcome: "", origin: "user_idea", status: "draft", verification: "unverified",
        owner_only: false, confidence: null, version: 1, created_at: "2026-12-05T10:00:00+08:00", updated_at: "2026-12-05T10:00:00+08:00", approved_at: null,
        tags: ["新事業"], sources: [], versions: [
          // 均祐企業的更正：改之前先存一份舊內容（存了兩次），目前內容比兩份都新
          { version: 1, snapshot: { title: "網站＋社群套餐", content: "舊構想" }, change_reason: "系統更正：原本的寫法有誤，舊版留存", at: null },
          { version: 2, snapshot: { title: "網站＋社群套餐", content: "舊構想" }, change_reason: "再更正一次", at: null }] },
    ],
  });
  const byRef = (ref: string, cols: string) => admin.from("platform_knowledge_items").select(cols).eq("legacy_ref", T(ref)).single();

  it("預覽不寫入；匯入後條數、狀態、機密、標籤、歷史版本都對得上；生效的有確認時間", async () => {
    const pre = await importKnowledge(admin, uOwner, file(), true);
    expect(pre).toMatchObject({ added: 3, existed: 0, versions: 4, bos: null });
    expect((await admin.from("platform_knowledge_items").select("id").in("legacy_ref", [T("k1"), T("k2"), T("k3")])).data).toEqual([]);
    const r = await importKnowledge(admin, uOwner, file(), false);
    expect(r).toMatchObject({ added: 3, versions: 4, bos: { items: 3, active: 2, draft: 1, retired: 0, ownerOnly: 1, tags: 4, versions: 4 } });
    expect((await byRef("k3", "version")).data).toEqual({ version: 3 });
    const { data: k1 } = await byRef("k1", "id, version, code, approved_at, created_at, tags") as unknown as { data: { id: string; version: number; code: string; created_at: string; tags: string[] } };
    expect(k1).toMatchObject({ version: 2, code: "KN-PRICING-001", tags: ["定價", "話術"] });
    expect((await byRef("k1", "company, category")).data).toEqual({ company: "均祐企業", category: "定價" });
    expect((await byRef("k3", "company, category")).data).toEqual({ company: "均祐企業", category: "新事業" });
    expect(new Date(k1.created_at).toISOString()).toBe("2026-12-04T02:00:00.000Z");
    const { data: k2 } = await byRef("k2", "id, approved_at, version") as unknown as { data: { id: string; approved_at: string | null; version: number } };
    expect(k2.approved_at).not.toBeNull();
    expect(k2.version).toBe(2);
    expect((await admin.from("platform_knowledge_versions").select("version, snapshot").eq("item_id", k2.id)).data).toEqual([{ version: 1, snapshot: { title: "成交秘訣", content: "舊寫法" } }]);
    expect((await admin.from("platform_knowledge_versions").select("version, change_reason").eq("item_id", k1.id)).data).toEqual([{ version: 1, change_reason: "從交接文件匯入初版" }]);
    // 商家老闆看不到匯進來的；其他平台管理員看不到機密那條
    expect((await merchant.from("platform_knowledge_items").select("id").in("legacy_ref", [T("k1"), T("k2"), T("k3")])).data).toEqual([]);
    expect(((await pAdmin.from("platform_knowledge_items").select("code").in("legacy_ref", [T("k1"), T("k2"), T("k3")])).data ?? []).map((x) => x.code)).toEqual(["KN-PRICING-001"]);
  });

  it("再匯一次不重複；在 BOS 改過的不會被蓋掉", async () => {
    const { data: k1 } = await byRef("k1", "id") as unknown as { data: { id: string } };
    await pOwner.rpc("update_platform_knowledge", { p_id: k1.id, p_title: "三方案價格（未稅，BOS 改過）", p_content: "新內容", p_applies_when: "", p_rationale: "", p_outcome: "",
      p_tags: ["定價"], p_origin: "user_decision", p_verification: "verified", p_owner_only: false, p_reason: "測試", p_company: "均祐企業", p_category: "定價" });
    const again = await importKnowledge(admin, uOwner, file(), false);
    expect(again).toMatchObject({ added: 0, existed: 3, bos: { items: 3 } });
    expect((await admin.from("platform_knowledge_items").select("title, version").eq("id", k1.id).single()).data).toEqual({ title: "三方案價格（未稅，BOS 改過）", version: 3 });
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

describe("分類與哪個企業的（業主 12/13）", () => {
  it("分類從標籤挑最具代表性的；挑不到就是未分類", () => {
    expect(categoryFromTags(["話術", "定價"])).toBe("定價");
    expect(categoryFromTags(["風險"])).toBe("風險");
    expect(categoryFromTags(["美業"])).toBe("");
  });
  it("只改企業、分類不算改內容，不會多一版；其他平台管理員、商家改不了", async () => {
    const { data: k } = await add(pOwner, uOwner, { title: T("分類測試"), status: "active", company: "玩具店", category: "話術" });
    expect((await pOwner.from("platform_knowledge_items").update({ category: "定價", updated_by: uOwner }).eq("id", k!.id).select("version, company, category")).data).toEqual([{ version: 1, company: "玩具店", category: "定價" }]);
    for (const db of [pAdmin, merchant]) expect((await db.from("platform_knowledge_items").update({ company: "偷改" }).eq("id", k!.id).select("id")).data ?? []).toEqual([]);
  });
});

describe("附件（業主 12/13：企業知識庫要能放檔案）", () => {
  const bytes = Buffer.from("示範用的價格表 PDF（假資料）" + uniq("x"));
  const sha = createHash("sha256").update(bytes).digest("hex");
  let open_: string, secret: string;
  beforeAll(async () => {
    open_ = (await add(pOwner, uOwner, { title: T("附件公開"), status: "active" })).data!.id;
    secret = (await add(pOwner, uOwner, { title: T("附件機密"), status: "active", owner_only: true })).data!.id;
  });

  it("建好待上傳紀錄 → 直接傳到私有空間 → 伺服器重算 SHA-256 一致才算已核對；一樣的檔案再傳會略過", async () => {
    for (const item of [open_, secret]) {
      const prep = await prepareFiles(admin, item, uOwner, [{ name: "價格表.pdf", size: bytes.length, sha256: sha, mime: "application/pdf" }]);
      expect(prep.uploads.length).toBe(1);
      expect(prep.uploads[0].path).not.toMatch(/價格表/);   // 儲存路徑不用中文檔名
      expect((await anonStorage().uploadToSignedUrl(prep.uploads[0].path, prep.uploads[0].token, bytes, { contentType: "application/pdf" })).error).toBeNull();
      expect(await verifyFiles(admin, item, [prep.uploads[0].id])).toEqual([{ id: prep.uploads[0].id, name: "價格表.pdf", result: "verified" }]);
    }
    const again = await prepareFiles(admin, open_, uOwner, [{ name: "價格表.pdf", size: bytes.length, sha256: sha, mime: "application/pdf" }]);
    expect(again).toEqual({ skipped: ["價格表.pdf"], uploads: [] });
  });

  it("傳上去的內容跟說好的不一樣 → 標「對不起來」；沒傳的 → 還沒傳完", async () => {
    const fake = createHash("sha256").update("別的內容").digest("hex");
    const prep = await prepareFiles(admin, open_, uOwner, [{ name: "被換掉.pdf", size: bytes.length, sha256: fake, mime: "application/pdf" }, { name: "沒傳.pdf", size: 3, sha256: fake.replace(/^./, "0"), mime: "application/pdf" }]);
    await anonStorage().uploadToSignedUrl(prep.uploads[0].path, prep.uploads[0].token, bytes, { contentType: "application/pdf" });
    const r = await verifyFiles(admin, open_, prep.uploads.map((u) => u.id));
    expect(r.map((x) => x.result).sort()).toEqual(["mismatch", "missing"]);
  });

  it("誰看得到附件：平台負責人全部；其他平台管理員只有生效、不是機密的；商家看不到；登入者不能自己新增或改狀態；沒有公開網址", async () => {
    const names = async (db: SupabaseClient, item: string) => ((await db.from("platform_knowledge_files").select("name").eq("item_id", item).eq("status", "verified")).data ?? []).map((x) => x.name);
    expect(await names(pOwner, secret)).toEqual(["價格表.pdf"]);
    expect(await names(pAdmin, open_)).toEqual(["價格表.pdf"]);
    expect(await names(pAdmin, secret)).toEqual([]);
    expect(await names(merchant, open_)).toEqual([]);
    expect(await names(merchantStaff, open_)).toEqual([]);
    expect((await pOwner.from("platform_knowledge_files").insert({ item_id: open_, name: "x", size_bytes: 1, sha256: sha, storage_path: uniq("p") })).error).not.toBeNull();
    expect((await pOwner.from("platform_knowledge_files").update({ status: "verified" }).eq("item_id", open_).select("id")).data ?? []).toEqual([]);
    const { data: f } = await admin.from("platform_knowledge_files").select("id, name, storage_path").eq("item_id", open_).eq("status", "verified").single();
    expect((await anonStorage().download(f!.storage_path)).error).not.toBeNull();
    expect((await merchant.storage.from(KN_BUCKET).download(f!.storage_path)).error).not.toBeNull();
    const link = (await downloadLinks(admin, [f!])).get(f!.id)!;
    const res = await fetch(link);
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer()).equals(bytes)).toBe(true);
  });
});
