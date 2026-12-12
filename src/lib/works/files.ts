import { createHash } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";
import { MAX_FILE, fileRole, isImage, type Role } from "./roles";

export { fileRole, isImage, MAX_FILE, type Role };

/**
 * 作品檔案：社群圖文工作室的「作品」資料夾 → BOS 私有儲存空間 works。
 *
 * 流程（瀏覽器選資料夾，檔案不經過伺服器）：
 *   1. planWorks：瀏覽器送上「清單」（每個檔案的名稱、大小、SHA-256、企劃內容），伺服器比對已經有的，
 *      預覽時不寫入；確認後建好紀錄（待上傳）
 *   2. signUploads：伺服器替待上傳的檔案發一次性上傳權杖，瀏覽器直接傳到儲存空間
 *   3. verifyFiles：伺服器把雲端上的檔案讀回來重算 SHA-256，跟原檔一致才標「已核對」
 *   4. batchStats：對帳（檔案數、大小、已核對、內容不符、還沒傳完）
 *
 * 不刪除：同名但內容換了 → 紀錄改指新檔（新路徑），舊檔留在儲存空間。
 */

export const BUCKET = "works";

const fileSchema = z.object({
  name: z.string().trim().min(1).max(200).refine((s) => !/[\\/]/.test(s), "檔名不能有斜線"),
  size: z.number().int().min(0).max(MAX_FILE),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mime: z.string().max(100),
  text: z.string().max(6000).optional(),   // .txt 文案內容
});
const batchSchema = z.object({
  brand: z.string().trim().max(120),
  folder: z.string().trim().min(1).max(160),
  account: z.string().trim().max(120),
  made_at: z.string().max(40).nullable(),
  kind: z.string().max(20), ratio: z.string().max(20), style: z.string().max(4000), brief: z.string().max(8000), plan_ref: z.string().max(100),
  items: z.array(z.object({ title: z.string().max(200), copy: z.string().max(6000) })).max(999),
  files: z.array(fileSchema).min(1).max(500),
});
export const worksManifest = z.object({ batches: z.array(batchSchema).min(1).max(60) });
export type WorksManifest = z.infer<typeof worksManifest>;
type ManifestBatch = WorksManifest["batches"][number];

const extOf = (name: string) => { const m = /\.([a-z0-9]{1,8})$/i.exec(name); return m ? `.${m[1].toLowerCase()}` : ""; };
export const objectPath = (tenantId: string, batchId: string, fileId: string, sha: string, name: string) => `${tenantId}/${batchId}/${fileId}-${sha.slice(0, 16)}${extOf(name)}`;
export const thumbPath = (tenantId: string, batchId: string, fileId: string, sha: string) => `${tenantId}/${batchId}/thumbs/${fileId}-${sha.slice(0, 16)}.webp`;

/** 帳號、名稱比對用：小寫、去掉 @、空白和標點 */
export const norm = (s: string) => s.toLowerCase().replace(/^@/, "").replace(/[\s·・．.\-_'"「」()（）]/g, "");

/** 文案：.txt 第一行是標題，整份是文案（企劃檔有的話以企劃為準） */
function captionOf(b: ManifestBatch, seq: number | null) {
  if (!seq) return { title: "", caption: "" };
  const it = b.items[seq - 1];
  if (it && (it.title || it.copy)) return { title: it.title.slice(0, 200), caption: it.copy.slice(0, 6000) };
  const txt = b.files.find((f) => f.name.toLowerCase() === `${String(seq).padStart(2, "0")}.txt` || f.name.toLowerCase() === `${seq}.txt`)?.text ?? "";
  const clean = txt.replace(/^﻿/, "").trim();
  return { title: (clean.split(/\r?\n/)[0] ?? "").trim().slice(0, 200), caption: clean.slice(0, 6000) };
}

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };
const when = (s: string | null) => (s && !Number.isNaN(Date.parse(s)) ? new Date(s).toISOString() : null);

export type PlanBatch = {
  brand: string; folder: string; batchId: string | null; existed: boolean;
  order: { id: string; label: string; by: "kept" | "account" | "name" } | null;
  files: number; bytes: number; add: number; same: number; changed: number; retry: number;
};
export type PlanResult = { batches: PlanBatch[]; uploads: { id: string; brand: string; folder: string; name: string; size: number; mime: string; image: boolean }[] };

type OrderRow = { id: string; title: string; code: string; customers: { name: string } | { name: string }[] | null };
const orderLabel = (o: OrderRow) => { const c = Array.isArray(o.customers) ? o.customers[0] : o.customers; return `${c?.name ?? ""}・${o.title || o.code}`; };

export async function planWorks(admin: SupabaseClient, tenantId: string, userId: string, m: WorksManifest, dryRun: boolean): Promise<PlanResult> {
  const out: PlanResult = { batches: [], uploads: [] };
  // 案件對應：帳號已經綁到案件的（社群排程頁）優先，其次客戶名稱完全一樣（只有一個案件時）
  const [accounts, orders] = await Promise.all([
    admin.from("social_accounts").select("username, order_id").eq("tenant_id", tenantId).not("order_id", "is", null),
    admin.from("orders").select("id, title, code, customers!orders_tenant_id_customer_id_fkey(name)").eq("tenant_id", tenantId).neq("status", "cancelled").limit(1000),
  ]);
  const orderById = new Map((must(orders) as OrderRow[]).map((o) => [o.id, o]));
  const byAccount = new Map<string, string>();
  for (const a of must(accounts) as { username: string; order_id: string }[]) if (a.username) byAccount.set(norm(a.username), a.order_id);
  const byName = new Map<string, string | null>();
  for (const o of orderById.values()) {
    const c = Array.isArray(o.customers) ? o.customers[0] : o.customers;
    const k = norm(c?.name ?? "");
    if (k) byName.set(k, byName.has(k) ? null : o.id);   // 同名客戶有兩個以上案件就不猜
  }

  for (const b of m.batches) {
    const names = new Set<string>();
    const files = b.files.filter((f) => (names.has(f.name) ? false : (names.add(f.name), true)));
    const { data: existing } = await admin.from("work_batches").select("id, order_id").eq("tenant_id", tenantId).eq("brand", b.brand).eq("folder", b.folder).maybeSingle();
    let order: PlanBatch["order"] = null;
    if (existing?.order_id && orderById.has(existing.order_id)) order = { id: existing.order_id, label: orderLabel(orderById.get(existing.order_id)!), by: "kept" };
    else {
      const acc = [b.account, b.brand.startsWith("@") ? b.brand : ""].map(norm).find((k) => k && byAccount.has(k));
      const id = acc ? byAccount.get(acc)! : byName.get(norm(b.brand)) ?? null;
      if (id && orderById.has(id)) order = { id, label: orderLabel(orderById.get(id)!), by: acc ? "account" : "name" };
    }
    const have = existing
      ? new Map((must(await admin.from("work_files").select("id, name, sha256, status").eq("tenant_id", tenantId).eq("batch_id", existing.id)) as { id: string; name: string; sha256: string; status: string }[]).map((r) => [r.name, r]))
      : new Map<string, { id: string; name: string; sha256: string; status: string }>();
    const pb: PlanBatch = { brand: b.brand, folder: b.folder, batchId: existing?.id ?? null, existed: !!existing, order, files: files.length, bytes: files.reduce((a, f) => a + f.size, 0), add: 0, same: 0, changed: 0, retry: 0 };
    const todo: { f: (typeof files)[number]; row?: { id: string } }[] = [];
    for (const f of files) {
      const h = have.get(f.name);
      if (!h) { pb.add++; todo.push({ f }); }
      else if (h.sha256 === f.sha256 && h.status === "verified") pb.same++;
      else if (h.sha256 === f.sha256) { pb.retry++; todo.push({ f, row: h }); }
      else { pb.changed++; todo.push({ f, row: h }); }
    }
    out.batches.push(pb);
    if (dryRun) continue;

    const meta = { account: b.account, made_at: when(b.made_at), kind: b.kind, ratio: b.ratio, style: b.style, brief: b.brief, plan_ref: b.plan_ref };
    let batchId = existing?.id;
    if (!batchId) {
      batchId = (must(await admin.from("work_batches").insert({ tenant_id: tenantId, brand: b.brand, folder: b.folder, order_id: order?.id ?? null, created_by: userId, ...meta }).select("id").single()) as { id: string }).id;
    } else {
      must(await admin.from("work_batches").update({ ...meta, ...(existing?.order_id ? {} : { order_id: order?.id ?? null }) }).eq("id", batchId).eq("tenant_id", tenantId).select("id"));
    }
    pb.batchId = batchId;
    for (const { f, row } of todo) {
      const { role, seq } = fileRole(f.name);
      const text = role === "post" || role === "caption" ? captionOf(b, seq) : { title: "", caption: "" };
      const id = row?.id ?? crypto.randomUUID();
      const rec = { role, seq, mime: f.mime.slice(0, 100), size_bytes: f.size, sha256: f.sha256, storage_path: objectPath(tenantId, batchId, id, f.sha256, f.name),
        thumb_path: null, status: "pending", title: text.title, caption: text.caption, uploaded_by: userId, verified_at: null };
      if (row) must(await admin.from("work_files").update(rec).eq("id", row.id).eq("tenant_id", tenantId).select("id"));
      else must(await admin.from("work_files").insert({ id, tenant_id: tenantId, batch_id: batchId, name: f.name, ...rec }).select("id"));
      out.uploads.push({ id, brand: b.brand, folder: b.folder, name: f.name, size: f.size, mime: f.mime, image: isImage(role, f.name) });
    }
  }
  return out;
}

/** 一次性上傳權杖（兩小時內有效）；圖片另外發一個縮圖的 */
export async function signUploads(admin: SupabaseClient, tenantId: string, ids: string[]) {
  const rows = must(await admin.from("work_files").select("id, batch_id, name, role, sha256, storage_path, status").eq("tenant_id", tenantId).in("id", ids.slice(0, 20))) as
    { id: string; batch_id: string; name: string; role: Role; sha256: string; storage_path: string; status: string }[];
  const store = admin.storage.from(BUCKET);
  const out: { id: string; path: string; token: string; thumbPath: string | null; thumbToken: string | null }[] = [];
  for (const r of rows) {
    if (r.status === "verified") continue;
    const up = await store.createSignedUploadUrl(r.storage_path, { upsert: true });
    if (up.error || !up.data) throw new Error(`上傳權杖失敗：${up.error?.message ?? ""}`);
    let thumb: { path: string; token: string } | null = null;
    if (isImage(r.role, r.name)) {
      const tp = thumbPath(tenantId, r.batch_id, r.id, r.sha256);
      const t = await store.createSignedUploadUrl(tp, { upsert: true });
      if (!t.error && t.data) thumb = { path: tp, token: t.data.token };
    }
    out.push({ id: r.id, path: r.storage_path, token: up.data.token, thumbPath: thumb?.path ?? null, thumbToken: thumb?.token ?? null });
  }
  return out;
}

export type VerifyResult = { id: string; result: "verified" | "mismatch" | "missing" };
/** 從雲端讀回來重算 SHA-256；一致才標已核對。縮圖由瀏覽器回報有沒有傳成功 */
export async function verifyFiles(admin: SupabaseClient, tenantId: string, items: { id: string; thumb: boolean }[]): Promise<VerifyResult[]> {
  const list = items.slice(0, 10);
  const rows = must(await admin.from("work_files").select("id, batch_id, sha256, size_bytes, storage_path").eq("tenant_id", tenantId).in("id", list.map((i) => i.id))) as
    { id: string; batch_id: string; sha256: string; size_bytes: number; storage_path: string }[];
  const store = admin.storage.from(BUCKET);
  const out: VerifyResult[] = [];
  for (const r of rows) {
    const dl = await store.download(r.storage_path);
    if (dl.error || !dl.data) { out.push({ id: r.id, result: "missing" }); continue; }
    const buf = Buffer.from(await dl.data.arrayBuffer());
    const ok = buf.length === Number(r.size_bytes) && createHash("sha256").update(buf).digest("hex") === r.sha256;
    const thumb = list.find((i) => i.id === r.id)?.thumb;
    must(await admin.from("work_files").update(ok
      ? { status: "verified", verified_at: new Date().toISOString(), thumb_path: thumb ? thumbPath(tenantId, r.batch_id, r.id, r.sha256) : null }
      : { status: "mismatch" }).eq("id", r.id).eq("tenant_id", tenantId).select("id"));
    out.push({ id: r.id, result: ok ? "verified" : "mismatch" });
  }
  return out;
}

export type BatchStats = { batchId: string; files: number; bytes: number; verified: number; verifiedBytes: number; mismatch: number; pending: number; byRole: Record<Role, number> };
/** 對帳：這幾批在 BOS 裡有幾個檔、多大、已核對幾個 */
export async function batchStats(admin: SupabaseClient, tenantId: string, batchIds: string[]): Promise<BatchStats[]> {
  if (!batchIds.length) return [];
  const rows = must(await admin.from("work_files").select("batch_id, role, size_bytes, status").eq("tenant_id", tenantId).in("batch_id", batchIds.slice(0, 60)).limit(20000)) as
    { batch_id: string; role: Role; size_bytes: number; status: string }[];
  return batchIds.map((id) => {
    const rs = rows.filter((r) => r.batch_id === id);
    const v = rs.filter((r) => r.status === "verified");
    const byRole = { post: 0, caption: 0, plan: 0, reference: 0, other: 0 } as Record<Role, number>;
    for (const r of v) byRole[r.role]++;
    return { batchId: id, files: rs.length, bytes: rs.reduce((a, r) => a + Number(r.size_bytes), 0), verified: v.length, verifiedBytes: v.reduce((a, r) => a + Number(r.size_bytes), 0),
      mismatch: rs.filter((r) => r.status === "mismatch").length, pending: rs.filter((r) => r.status === "pending").length, byRole };
  });
}
