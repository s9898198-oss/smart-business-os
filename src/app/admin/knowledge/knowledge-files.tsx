"use client";
import { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/browser";
import { prepareKnowledgeUpload, verifyKnowledgeUpload } from "./actions";

/**
 * 企業知識庫放檔案：選檔 → 在這台電腦算 SHA-256 → 直接傳到私有空間（不經過 BOS 伺服器）
 * → 伺服器讀回來重算 SHA-256，一致才算「已核對」。一樣的檔案再傳一次會略過。
 */
const MAX = 50 * 1024 * 1024;

async function sha256(file: File) {
  const d = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function KnowledgeFiles({ itemId }: { itemId: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  async function pick(list: FileList | null) {
    const files = [...(list ?? [])];
    if (input.current) input.current.value = "";
    if (!files.length) return;
    const big = files.filter((f) => f.size > MAX);
    if (big.length) { setMsg({ text: `太大了（每個最多 50 MB）：${big.map((f) => f.name).join("、")}`, error: true }); return; }
    if (files.length > 20) { setMsg({ text: "一次最多 20 個檔案", error: true }); return; }
    setBusy(true);
    try {
      setMsg({ text: "正在算檔案指紋…" });
      const meta = await Promise.all(files.map(async (f) => ({ name: f.name.replace(/[\\/]/g, "_").slice(0, 200), size: f.size, sha256: await sha256(f), mime: f.type || "application/octet-stream", file: f })));
      const prep = await prepareKnowledgeUpload(itemId, meta.map((m) => ({ name: m.name, size: m.size, sha256: m.sha256, mime: m.mime })));
      if (!prep.ok || !prep.uploads) { setMsg({ text: prep.message ?? "準備上傳失敗", error: true }); return; }
      const store = createBrowserSupabase().storage.from("knowledge");
      const failed: string[] = [];
      let i = 0;
      for (const u of prep.uploads) {
        i++;
        setMsg({ text: `上傳中 ${i}／${prep.uploads.length}：${u.name}` });
        const f = meta.find((m) => m.name === u.name)!;
        const { error } = await store.uploadToSignedUrl(u.path, u.token, f.file, { contentType: f.mime, upsert: true });
        if (error) failed.push(u.name);
      }
      setMsg({ text: "伺服器核對中…" });
      const ver = prep.uploads.length ? await verifyKnowledgeUpload(itemId, prep.uploads.map((u) => u.id)) : { ok: true, results: [] };
      const ok = (ver.results ?? []).filter((r) => r.result === "verified").map((r) => r.name);
      const bad = [...new Set([...failed, ...(ver.results ?? []).filter((r) => r.result !== "verified").map((r) => r.name)])];
      setMsg({
        text: [ok.length ? `完成：${ok.length} 個檔案傳好了，伺服器讀回來比對 SHA-256 一模一樣` : "", prep.skipped?.length ? `已經有一樣的 ${prep.skipped.length} 個，沒有重傳` : "", bad.length ? `沒傳成功：${bad.join("、")}（再選一次就會補傳）` : ""].filter(Boolean).join("。"),
        error: bad.length > 0,
      });
      router.refresh();
    } catch (e) {
      setMsg({ text: `上傳失敗：${e instanceof Error ? e.message : String(e)}`, error: true });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-2 text-[14px]">
      <label className={`self-start inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface font-semibold ${busy ? "opacity-50" : "cursor-pointer hover:bg-hover"}`}>
        {busy ? "處理中…" : "放檔案"}
        <input ref={input} type="file" multiple className="sr-only" disabled={busy} onChange={(e) => void pick(e.target.files)} />
      </label>
      <span className="text-[12px] text-muted-foreground">PDF、Word、Excel、圖片、影片都可以，每個最多 50 MB，一次最多 20 個。</span>
      {msg ? <p role="status" className={`m-0 text-[13px] ${msg.error ? "text-danger" : "text-muted-foreground"}`}>{msg.text}</p> : null}
    </div>
  );
}
