/**
 * 作品檔案：別家、沒有社群功能的看不到；登入者只能把一批作品掛到案件；儲存空間沒有公開讀取；
 * 上傳清單（先預覽、不重複）、一次性上傳權杖、從雲端讀回重算 SHA-256 對帳；內容換了不刪舊檔。全部是假資料。
 */
import { createHash } from "node:crypto";
import { beforeAll, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { admin, anon, makeUser, roleId, signIn, taipeiDate, uniq } from "./helpers";
import { BUCKET, batchStats, fileRole, planWorks, signUploads, verifyFiles, worksManifest, type WorksManifest } from "@/lib/works/files";

let ownerA: SupabaseClient, staffA: SupabaseClient, ownerB: SupabaseClient;
let tA: string, tB: string, uA: string, orderOwl: string, orderSen: string, orderB: string;

const bytes = (s: string) => Buffer.from(s, "utf8");
const sha = (b: Buffer) => createHash("sha256").update(b).digest("hex");
const FILES: Record<string, Buffer> = {
  "01.png": bytes("假圖片一號-png"), "01.txt": bytes("﻿平價也能玩得盡興\n\n不收包廂費\n#台中KTV"), "02.png": bytes("假圖片二號-png"), "02.txt": bytes("第二則\n內容"),
  "plan.json": bytes("{\"id\":\"plan-1\"}"), "ref-000.jpg": bytes("客戶參考圖"),
};
const fileList = (files = FILES) => Object.entries(files).map(([name, b]) => ({
  name, size: b.length, sha256: sha(b), mime: name.endsWith(".png") ? "image/png" : name.endsWith(".jpg") ? "image/jpeg" : name.endsWith(".json") ? "application/json" : "text/plain",
  ...(name.endsWith(".txt") ? { text: b.toString("utf8") } : {}),
}));
const manifest = (files = FILES): WorksManifest => worksManifest.parse({ batches: [
  { brand: "@owl.27978939", folder: uniq("2026-12-05_18-08-02-0a8db02f"), account: "owl.27978939", made_at: "2026-12-05T18:08:02+08:00", kind: "both", ratio: "3:4", style: "簡約、留白", brief: "八大 KTV",
    plan_ref: "plan-1", items: [{ title: "平價也能玩得盡興", copy: "平價也能玩得盡興\n\n不收包廂費" }], files: fileList(files) },
  { brand: "森入·植覺", folder: uniq("2026-12-01_23-24-56-dbd2cc04"), account: "", made_at: null, kind: "", ratio: "", style: "", brief: "", plan_ref: "", items: [], files: fileList({ "01.png": bytes("森入圖") }) },
] });

beforeAll(async () => {
  const [oA, sA, oB] = await Promise.all([makeUser("wk-owner-a"), makeUser("wk-staff-a"), makeUser("wk-owner-b")]);
  uA = oA.id;
  const mk = async (slug: string) => (await admin.from("tenants").insert({ name: slug, slug: uniq(slug), industry_key: "marketing_social" }).select("id").single()).data!.id as string;
  [tA, tB] = await Promise.all([mk("wk-a"), mk("wk-b")]);
  await admin.from("tenant_entitlements").insert([tA, tB].flatMap((t) => ["crm", "order", "social"].map((m) => ({ tenant_id: t, module_key: m, expires_on: taipeiDate(365) }))));
  const [owner, staff] = await Promise.all([roleId("owner"), roleId("staff")]);
  await admin.from("memberships").insert([{ tenant_id: tA, user_id: oA.id, role_id: owner }, { tenant_id: tA, user_id: sA.id, role_id: staff }, { tenant_id: tB, user_id: oB.id, role_id: owner }]);
  [ownerA, staffA, ownerB] = await Promise.all([signIn(oA, false), signIn(sA, false), signIn(oB, false)]);
  const cust = async (t: string, name: string) => (await admin.from("customers").insert({ tenant_id: t, name }).select("id").single()).data!.id as string;
  const ord = async (t: string, c: string, title: string) => (await admin.from("orders").insert({ tenant_id: t, customer_id: c, title }).select("id").single()).data!.id as string;
  orderOwl = await ord(tA, await cust(tA, "八大"), "方案三");
  orderSen = await ord(tA, await cust(tA, "森入植覺"), "代操");
  orderB = await ord(tB, await cust(tB, "B 客人"), "B 案");
  // 社群排程頁已經把 IG 帳號綁到案件
  await admin.from("social_accounts").insert({ tenant_id: tA, provider: "postforme", external_id: uniq("spc_owl"), username: "owl.27978939", order_id: orderOwl });
});

describe("檔名用途", () => {
  it("01.png 是貼文圖、01.txt 是文案、plan.json 是企劃、ref-003.jpg 是參考圖、其他歸其他", () => {
    expect(fileRole("01.png")).toEqual({ role: "post", seq: 1 });
    expect(fileRole("30.TXT")).toEqual({ role: "caption", seq: 30 });
    expect(fileRole("plan.json")).toEqual({ role: "plan", seq: null });
    expect(fileRole("ref-003.jpeg")).toEqual({ role: "reference", seq: null });
    expect(fileRole("封面.psd")).toEqual({ role: "other", seq: null });
    expect(fileRole("00.png")).toEqual({ role: "other", seq: null });
  });
});

describe("上傳與對帳", () => {
  let batchIds: string[] = [];

  it("預覽不寫入；帳號綁過案件的自動掛上，客戶名稱一樣的也掛上", async () => {
    const pre = await planWorks(admin, tA, uA, manifest(), true);
    expect(pre.uploads).toEqual([]);
    expect(pre.batches.map((b) => ({ files: b.files, add: b.add, order: b.order?.id, by: b.order?.by }))).toEqual([
      { files: 6, add: 6, order: orderOwl, by: "account" }, { files: 1, add: 1, order: orderSen, by: "name" }]);
    expect((await admin.from("work_batches").select("id").eq("tenant_id", tA)).data).toEqual([]);
  });

  it("確認後建紀錄、發一次性權杖、瀏覽器直接傳；伺服器讀回重算 SHA-256 一致才算已核對", async () => {
    const plan = await planWorks(admin, tA, uA, manifest(), false);
    expect(plan.uploads).toHaveLength(7);
    batchIds = plan.batches.map((b) => b.batchId!);
    const { data: post1 } = await admin.from("work_files").select("role, seq, title, caption, status").eq("batch_id", batchIds[0]).eq("name", "01.png").single();
    expect(post1).toEqual({ role: "post", seq: 1, title: "平價也能玩得盡興", caption: "平價也能玩得盡興\n\n不收包廂費", status: "pending" });
    const { data: cap2 } = await admin.from("work_files").select("title, caption").eq("batch_id", batchIds[0]).eq("name", "02.txt").single();
    expect(cap2).toEqual({ title: "第二則", caption: "第二則\n內容" });   // 企劃沒有第 2 則 → 用 .txt 第一行當標題

    const browser = anon();
    const tokens = await signUploads(admin, tA, plan.uploads.map((u) => u.id));
    expect(tokens).toHaveLength(7);
    for (const t of tokens) {
      const u = plan.uploads.find((x) => x.id === t.id)!;
      const body = u.folder.startsWith("2026-12-05") ? FILES[u.name] : bytes("森入圖");
      expect((await browser.storage.from(BUCKET).uploadToSignedUrl(t.path, t.token, body, { contentType: u.mime, upsert: true })).error).toBeNull();
      if (t.thumbPath) expect((await browser.storage.from(BUCKET).uploadToSignedUrl(t.thumbPath, t.thumbToken!, bytes("縮圖"), { contentType: "image/webp", upsert: true })).error).toBeNull();
    }
    expect(tokens.filter((t) => t.thumbPath)).toHaveLength(4);   // 貼文圖 3 張＋參考圖 1 張
    const ids = tokens.map((t) => ({ id: t.id, thumb: !!t.thumbPath }));
    const res = [...await verifyFiles(admin, tA, ids.slice(0, 5)), ...await verifyFiles(admin, tA, ids.slice(5))];
    expect(res.every((r) => r.result === "verified")).toBe(true);
    const stats = await batchStats(admin, tA, batchIds);
    expect(stats[0]).toMatchObject({ files: 6, verified: 6, mismatch: 0, pending: 0, bytes: Object.values(FILES).reduce((a, b) => a + b.length, 0), byRole: { post: 2, caption: 2, plan: 1, reference: 1, other: 0 } });
    expect(stats[1]).toMatchObject({ files: 1, verified: 1 });
    const { data: withThumb } = await admin.from("work_files").select("thumb_path").eq("batch_id", batchIds[0]).eq("name", "01.png").single();
    expect(withThumb!.thumb_path).toMatch(/\/thumbs\/.+\.webp$/);
  });

  it("再傳一次一樣的不重複；內容被換掉的會被抓出來（內容不符）", async () => {
    const again = await planWorks(admin, tA, uA, manifest(), false);
    expect(again.uploads).toEqual([]);
    expect(again.batches.map((b) => ({ same: b.same, add: b.add, order: b.order?.by }))).toEqual([{ same: 6, add: 0, order: "kept" }, { same: 1, add: 0, order: "kept" }]);

    // 換了 02.png：紀錄改指新檔，舊檔留著；如果上傳的跟清單不一樣 → 內容不符
    const changed = { ...FILES, "02.png": bytes("重新做的二號圖") };
    const { data: oldRow } = await admin.from("work_files").select("storage_path").eq("batch_id", batchIds[0]).eq("name", "02.png").single();
    const plan = await planWorks(admin, tA, uA, manifest(changed), false);
    expect(plan.batches[0]).toMatchObject({ changed: 1, same: 5 });
    const [tok] = await signUploads(admin, tA, plan.uploads.map((u) => u.id));
    expect(tok.path).not.toBe(oldRow!.storage_path);
    await anon().storage.from(BUCKET).uploadToSignedUrl(tok.path, tok.token, bytes("被動過的檔案"), { contentType: "image/png", upsert: true });
    expect(await verifyFiles(admin, tA, [{ id: tok.id, thumb: false }])).toEqual([{ id: tok.id, result: "mismatch" }]);
    expect((await admin.storage.from(BUCKET).download(oldRow!.storage_path)).error).toBeNull();
    // 重傳正確的就好
    const [tok2] = await signUploads(admin, tA, [tok.id]);
    await anon().storage.from(BUCKET).uploadToSignedUrl(tok2.path, tok2.token, changed["02.png"], { contentType: "image/png", upsert: true });
    expect(await verifyFiles(admin, tA, [{ id: tok.id, thumb: false }])).toEqual([{ id: tok.id, result: "verified" }]);
  });

  it("還沒傳上去的就核對 → 沒有檔案，不會被標成已核對", async () => {
    const m = manifest({ "09.png": bytes("沒傳") });
    m.batches = [m.batches[0]];
    const plan = await planWorks(admin, tA, uA, m, false);
    expect(await verifyFiles(admin, tA, [{ id: plan.uploads[0].id, thumb: true }])).toEqual([{ id: plan.uploads[0].id, result: "missing" }]);
    expect((await admin.from("work_files").select("status").eq("id", plan.uploads[0].id).single()).data).toEqual({ status: "pending" });
  });

  it("權限：別家、沒有社群功能的員工看不到；登入者不能自己標已核對、不能新增；只能掛到自己家的案件", async () => {
    expect(((await ownerA.from("work_batches").select("id").in("id", batchIds)).data ?? []).length).toBe(2);
    expect((await ownerB.from("work_batches").select("id").in("id", batchIds)).data).toEqual([]);
    expect((await ownerB.from("work_files").select("id").eq("batch_id", batchIds[0])).data).toEqual([]);
    expect((await staffA.from("work_files").select("id").eq("batch_id", batchIds[0])).data).toEqual([]);
    const { data: f } = await admin.from("work_files").select("id").eq("batch_id", batchIds[0]).eq("name", "01.png").single();
    expect((await ownerA.from("work_files").update({ status: "verified" } as never).eq("id", f!.id).select("id")).error).not.toBeNull();
    expect((await ownerA.from("work_batches").insert({ tenant_id: tA, folder: "x" } as never).select("id")).error).not.toBeNull();
    expect((await ownerA.from("work_batches").update({ order_id: orderSen }).eq("id", batchIds[0]).select("order_id")).data).toEqual([{ order_id: orderSen }]);
    expect((await ownerA.from("work_batches").update({ order_id: orderB }).eq("id", batchIds[0]).select("id")).error).not.toBeNull();
    expect((await ownerB.from("work_batches").update({ order_id: orderB }).eq("id", batchIds[0]).select("id")).data ?? []).toEqual([]);
    expect((await ownerA.from("work_files").delete().eq("id", f!.id).select("id")).data ?? []).toEqual([]);
  });

  it("儲存空間沒有公開網址：登入者、未登入都不能直接讀或列出，只有伺服器發的短效連結可以", async () => {
    const { data: f } = await admin.from("work_files").select("storage_path").eq("batch_id", batchIds[0]).eq("name", "01.png").single();
    expect((await ownerA.storage.from(BUCKET).download(f!.storage_path)).error).not.toBeNull();
    expect((await anon().storage.from(BUCKET).download(f!.storage_path)).error).not.toBeNull();
    expect(((await ownerA.storage.from(BUCKET).list(tA)).data ?? []).length).toBe(0);
    const pub = await fetch(anon().storage.from(BUCKET).getPublicUrl(f!.storage_path).data.publicUrl);
    expect(pub.ok).toBe(false);
    const signed = await admin.storage.from(BUCKET).createSignedUrl(f!.storage_path, 60);
    const got = await fetch(signed.data!.signedUrl);
    expect(Buffer.from(await got.arrayBuffer()).equals(FILES["01.png"])).toBe(true);
    // 別家的權杖拿不到 A 的檔案
    expect(await signUploads(admin, tB, [(await admin.from("work_files").select("id").eq("batch_id", batchIds[0]).eq("name", "01.png").single()).data!.id])).toEqual([]);
  });
});
