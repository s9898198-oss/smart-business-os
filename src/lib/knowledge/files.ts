import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 企業知識庫的附件（業主 12/13：「企業知識庫無法放檔案」）。跟作品檔案同一套做法：
 *   1. prepareFiles：瀏覽器送上檔名、大小、SHA-256，伺服器建好「待上傳」紀錄並發一次性上傳權杖
 *   2. 瀏覽器直接把檔案傳到私有空間 knowledge（不經過 BOS 伺服器）
 *   3. verifyFiles：伺服器讀回來重算 SHA-256，一致才算「已核對」
 * 不刪檔：「拿掉」只是不再顯示，檔案留在儲存空間。
 */
export const KN_BUCKET = "knowledge";
export const KN_MAX_FILE = 50 * 1024 * 1024;

export const knFiles = z.array(z.object({
  name: z.string().trim().min(1).max(200).refine((s) => !/[\\/]/.test(s), "檔名不能有斜線"),
  size: z.number().int().min(0).max(KN_MAX_FILE),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  mime: z.string().max(100),
})).min(1).max(20);
export type KnFileInput = z.infer<typeof knFiles>[number];

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };
const extOf = (name: string) => { const m = /\.([a-z0-9]{1,8})$/i.exec(name); return m ? `.${m[1].toLowerCase()}` : ""; };
type Row = { id: string; name: string; sha256: string; size_bytes: number; storage_path: string; status: string };

export async function prepareFiles(admin: SupabaseClient, itemId: string, userId: string, files: KnFileInput[]) {
  const have = must(await admin.from("platform_knowledge_files").select("id, name, sha256, size_bytes, storage_path, status").eq("item_id", itemId).is("removed_at", null)) as Row[];
  const store = admin.storage.from(KN_BUCKET);
  const skipped: string[] = [];
  const uploads: { id: string; name: string; path: string; token: string }[] = [];
  for (const f of files) {
    const same = have.find((h) => h.sha256 === f.sha256 && h.name === f.name);
    if (same?.status === "verified") { skipped.push(f.name); continue; }
    let row = same;
    if (!row) {
      const id = randomUUID();
      row = must(await admin.from("platform_knowledge_files").insert({
        id, item_id: itemId, name: f.name, mime: f.mime.slice(0, 100), size_bytes: f.size, sha256: f.sha256,
        storage_path: `${itemId}/${id}-${f.sha256.slice(0, 16)}${extOf(f.name)}`, uploaded_by: userId,
      }).select("id, name, sha256, size_bytes, storage_path, status").single()) as Row;
    }
    const up = await store.createSignedUploadUrl(row.storage_path, { upsert: true });
    if (up.error || !up.data) throw new Error(`上傳權杖失敗：${up.error?.message ?? ""}`);
    uploads.push({ id: row.id, name: row.name, path: row.storage_path, token: up.data.token });
  }
  return { skipped, uploads };
}

export type KnVerify = { id: string; name: string; result: "verified" | "mismatch" | "missing" };
export async function verifyFiles(admin: SupabaseClient, itemId: string, ids: string[]): Promise<KnVerify[]> {
  const rows = must(await admin.from("platform_knowledge_files").select("id, name, sha256, size_bytes, storage_path, status").eq("item_id", itemId).in("id", ids.slice(0, 20))) as Row[];
  const store = admin.storage.from(KN_BUCKET);
  const out: KnVerify[] = [];
  for (const r of rows) {
    const dl = await store.download(r.storage_path);
    if (dl.error || !dl.data) { out.push({ id: r.id, name: r.name, result: "missing" }); continue; }
    const buf = Buffer.from(await dl.data.arrayBuffer());
    const ok = buf.length === Number(r.size_bytes) && createHash("sha256").update(buf).digest("hex") === r.sha256;
    must(await admin.from("platform_knowledge_files").update(ok ? { status: "verified", verified_at: new Date().toISOString() } : { status: "mismatch" }).eq("id", r.id).select("id"));
    out.push({ id: r.id, name: r.name, result: ok ? "verified" : "mismatch" });
  }
  return out;
}

/** 下載連結（1 小時，下載時用原本的檔名）。呼叫前要先用登入者的連線確認讀得到這些附件 */
export async function downloadLinks(admin: SupabaseClient, files: { id: string; name: string; storage_path: string }[]) {
  const out = new Map<string, string>();
  const store = admin.storage.from(KN_BUCKET);
  for (const f of files) {
    const { data } = await store.createSignedUrl(f.storage_path, 3600, { download: f.name });
    if (data?.signedUrl) out.set(f.id, data.signedUrl);
  }
  return out;
}
