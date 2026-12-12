"use client";
import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { createBrowserSupabase } from "@/lib/supabase/browser";
import { MAX_FILE, ROLE_LABEL, fileRole, formatBytes, type Role } from "@/lib/works/roles";
import type { BatchStats, PlanBatch } from "@/lib/works/files";
import { finishWorksUpload, planWorksUpload, signWorkUploads, verifyWorkUploads } from "./actions";

/**
 * 上傳作品資料夾：選「作品」資料夾（或某個品牌、某一批）→ 在這台電腦算每個檔案的 SHA-256 → 預覽（不寫入）
 * → 確認後直接傳到雲端（檔案不經過 BOS 伺服器）→ 伺服器讀回來重算 SHA-256 → 對帳。
 * 已經傳過、內容一樣的不會再傳；中斷了再選一次同一個資料夾就會接著傳。
 */
type PFile = { name: string; size: number; sha256: string; mime: string; text?: string; file: File; role: Role };
type PBatch = {
  key: string; brand: string; folder: string; account: string; made_at: string | null; kind: string; ratio: string; style: string; brief: string; plan_ref: string;
  items: { title: string; copy: string }[]; files: PFile[];
};
type Picked = { batches: PBatch[]; files: number; bytes: number; skipped: string[]; tooBig: string[] };

const SKIP = /^(thumbs\.db|desktop\.ini|\.ds_store)$|^~\$|^\./i;
const MIME: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", mp4: "video/mp4", mov: "video/quicktime", txt: "text/plain", json: "application/json" };
const mimeOf = (f: File) => MIME[(/\.([a-z0-9]+)$/i.exec(f.name)?.[1] ?? "").toLowerCase()] ?? (f.type || "application/octet-stream");
const madeAt = (folder: string) => { const m = /^(\d{4}-\d{2}-\d{2})_(\d{2})-(\d{2})-(\d{2})/.exec(folder); return m ? `${m[1]}T${m[2]}:${m[3]}:${m[4]}+08:00` : null; };
const str = (v: unknown, n: number) => (typeof v === "string" ? v : "").slice(0, n);

async function sha256(file: File) {
  const d = await crypto.subtle.digest("SHA-256", await file.arrayBuffer());
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** 480px 縮圖（列表只載縮圖，省流量）；做不出來就算了，頁面會顯示「點開看原圖」 */
async function thumbnail(file: File): Promise<Blob | null> {
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, 480 / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    c.getContext("2d")!.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    return await new Promise((r) => c.toBlob(r, "image/webp", 0.8));
  } catch { return null; }
}

export function WorksUpload({ slug }: { slug: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [plan, setPlan] = useState<PlanBatch[] | null>(null);
  const [phase, setPhase] = useState<"idle" | "reading" | "preview" | "uploading" | "done">("idle");
  const [progress, setProgress] = useState({ done: 0, total: 0, bytes: 0, totalBytes: 0 });
  const [stats, setStats] = useState<BatchStats[] | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);

  async function pick(list: FileList) {
    setMsg(null); setPlan(null); setStats(null); setFailed([]); setPhase("reading");
    try {
      const groups = new Map<string, { brand: string; folder: string; files: File[] }>();
      const skipped: string[] = [], tooBig: string[] = [];
      for (const f of Array.from(list)) {
        const parts = (f.webkitRelativePath || f.name).split("/");
        const name = parts.pop()!;
        if (SKIP.test(name)) { skipped.push(parts.concat(name).join("/")); continue; }
        if (f.size > MAX_FILE) { tooBig.push(parts.concat(name).join("/")); continue; }
        const folder = parts[parts.length - 1] ?? "";
        const brand = parts.length >= 2 ? parts[parts.length - 2] : "";
        const key = `${brand}/${folder}`;
        if (!groups.has(key)) groups.set(key, { brand, folder, files: [] });
        groups.get(key)!.files.push(f);
      }
      const total = [...groups.values()].reduce((a, g) => a + g.files.length, 0);
      setProgress({ done: 0, total, bytes: 0, totalBytes: [...groups.values()].reduce((a, g) => a + g.files.reduce((b, f) => b + f.size, 0), 0) });
      const batches: PBatch[] = [];
      let done = 0;
      for (const [key, g] of groups) {
        const planFile = g.files.find((f) => f.name.toLowerCase() === "plan.json");
        let p: Record<string, unknown> = {};
        try { if (planFile) p = JSON.parse((await planFile.text()).replace(/^﻿/, "")); } catch { p = {}; }
        const brand = (g.brand || str(p.brand, 120)).trim();
        const files: PFile[] = [];
        for (const f of g.files.sort((a, b) => a.name.localeCompare(b.name))) {
          const role = fileRole(f.name).role;
          files.push({ name: f.name, size: f.size, sha256: await sha256(f), mime: mimeOf(f), role, file: f, ...(role === "caption" ? { text: (await f.text()).slice(0, 6000) } : {}) });
          done++;
          if (done % 5 === 0 || done === total) setProgress((x) => ({ ...x, done }));
        }
        const items = Array.isArray(p.items) ? (p.items as Record<string, unknown>[]).slice(0, 999).map((i) => ({ title: str(i?.title, 200), copy: str(i?.copy, 6000) })) : [];
        batches.push({ key, brand, folder: g.folder, account: str(p.ig, 120).replace(/^@/, "") || (brand.startsWith("@") ? brand.slice(1) : ""), made_at: madeAt(g.folder),
          kind: str(p.kind, 20), ratio: str(p.ratio, 20), style: str(p.style, 4000), brief: str(p.brief, 8000), plan_ref: str(p.id, 100), items, files });
      }
      if (!batches.length) { setPhase("idle"); setMsg({ text: "這個資料夾裡沒有可以上傳的檔案", error: true }); return; }
      const pk: Picked = { batches, files: total, bytes: batches.reduce((a, b) => a + b.files.reduce((c, f) => c + f.size, 0), 0), skipped, tooBig };
      setPicked(pk);
      // 預覽：一次一批送清單（不送檔案）
      const out: PlanBatch[] = [];
      for (const b of batches) {
        const r = await planWorksUpload(slug, { batches: [manifestOf(b)] }, true);
        if (!r.ok) { setPhase("idle"); setMsg({ text: r.message, error: true }); return; }
        out.push(...r.data.batches);
      }
      setPlan(out);
      setPhase("preview");
    } catch (e) {
      setPhase("idle");
      setMsg({ text: `讀取資料夾失敗：${e instanceof Error ? e.message : String(e)}`, error: true });
    }
  }

  async function upload() {
    if (!picked) return;
    setPhase("uploading"); setMsg(null); setFailed([]);
    const sb = createBrowserSupabase();
    const store = sb.storage.from("works");
    const byKey = new Map(picked.batches.map((b) => [b.key, b]));
    const queue: { id: string; file: File; mime: string; image: boolean; label: string }[] = [];
    const batchIds: string[] = [];
    for (const b of picked.batches) {
      const r = await planWorksUpload(slug, { batches: [manifestOf(b)] }, false);
      if (!r.ok) { setPhase("preview"); setMsg({ text: r.message, error: true }); return; }
      batchIds.push(...r.data.batches.map((x) => x.batchId!).filter(Boolean));
      for (const u of r.data.uploads) {
        const f = byKey.get(`${u.brand}/${u.folder}`)?.files.find((x) => x.name === u.name) ?? b.files.find((x) => x.name === u.name);
        if (f) queue.push({ id: u.id, file: f.file, mime: u.mime, image: u.image, label: `${b.brand ? `${b.brand}/` : ""}${b.folder}/${u.name}` });
      }
    }
    const totalBytes = queue.reduce((a, q) => a + q.file.size, 0);
    setProgress({ done: 0, total: queue.length, bytes: 0, totalBytes });
    const bad: string[] = [];
    let done = 0, bytes = 0;
    for (let i = 0; i < queue.length; i += 6) {
      const chunk = queue.slice(i, i + 6);
      const signed = await signWorkUploads(slug, chunk.map((c) => c.id));
      if (!signed.ok) { bad.push(...chunk.map((c) => `${c.label}（${signed.message}）`)); continue; }
      const thumbs = new Map<string, boolean>();
      await Promise.all(chunk.map(async (c) => {
        const t = signed.data.find((s) => s.id === c.id);
        if (!t) return;
        const up = await store.uploadToSignedUrl(t.path, t.token, c.file, { contentType: c.mime, upsert: true });
        if (up.error) return;
        if (c.image && t.thumbPath && t.thumbToken) {
          const blob = await thumbnail(c.file);
          if (blob) thumbs.set(c.id, !(await store.uploadToSignedUrl(t.thumbPath, t.thumbToken, blob, { contentType: blob.type || "image/webp", upsert: true })).error);
        }
      }));
      for (let j = 0; j < chunk.length; j += 10) {
        const part = chunk.slice(j, j + 10);
        const v = await verifyWorkUploads(slug, part.map((c) => ({ id: c.id, thumb: !!thumbs.get(c.id) })));
        const res = v.ok ? v.data : [];
        for (const c of part) {
          const one = res.find((x) => x.id === c.id);
          if (!one || one.result !== "verified") bad.push(`${c.label}（${!one ? "沒有核對到" : one.result === "missing" ? "沒傳上去" : "內容不符"}）`);
        }
      }
      done += chunk.length; bytes += chunk.reduce((a, c) => a + c.file.size, 0);
      setProgress({ done, total: queue.length, bytes, totalBytes });
    }
    const fin = await finishWorksUpload(slug, [...new Set(batchIds)], { files: picked.files, bytes: picked.bytes, skipped: picked.skipped.length });
    setFailed(bad);
    if (!fin.ok) { setMsg({ text: fin.message, error: true }); setPhase("preview"); return; }
    setStats(fin.data);
    setPhase("done");
    router.refresh();
  }

  const busy = phase === "reading" || phase === "uploading";
  const t = plan ? plan.reduce((a, b) => ({ add: a.add + b.add, same: a.same + b.same, changed: a.changed + b.changed, retry: a.retry + b.retry }), { add: 0, same: 0, changed: 0, retry: 0 }) : null;
  const toSend = t ? t.add + t.changed + t.retry : 0;
  // 對帳：資料夾裡（這台電腦讀到的）vs BOS（伺服器讀回來核對過的）
  const folderRole = (r: Role) => picked?.batches.reduce((a, b) => a + b.files.filter((f) => f.role === r).length, 0) ?? 0;
  const bosRole = (r: Role) => stats?.reduce((a, s) => a + s.byRole[r], 0) ?? 0;
  const rows: [string, string | number, string | number, boolean][] = stats && picked ? [
    ["檔案數", picked.files, stats.reduce((a, s) => a + s.verified, 0), picked.files === stats.reduce((a, s) => a + s.verified, 0)],
    ["大小", formatBytes(picked.bytes), formatBytes(stats.reduce((a, s) => a + s.verifiedBytes, 0)), picked.bytes === stats.reduce((a, s) => a + s.verifiedBytes, 0)],
    ...(["post", "caption", "plan", "reference", "other"] as Role[]).map((r): [string, number, number, boolean] => [ROLE_LABEL[r], folderRole(r), bosRole(r), folderRole(r) === bosRole(r)]),
  ] : [];
  const allOk = rows.length > 0 && rows.every((r) => r[3]) && !failed.length;

  return (
    <div className="flex flex-col gap-3 text-[14px]">
      <label className={`self-start inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-foreground font-semibold ${busy ? "opacity-50" : "cursor-pointer hover:bg-hover"}`}>
        {phase === "reading" ? "讀取中…" : "選擇作品資料夾，先預覽"}
        <input ref={input} type="file" multiple disabled={busy} className="sr-only"
          {...({ webkitdirectory: "", directory: "" } as Record<string, string>)}
          onChange={(e) => { const l = e.target.files; if (l?.length) void pick(l); e.target.value = ""; }} />
      </label>
      {phase === "reading" ? <p role="status" className="m-0 text-[13px] text-muted-foreground">在這台電腦核對檔案 {progress.done} / {progress.total}（檔案還沒上傳）</p> : null}
      {msg ? <p role="status" className={`m-0 text-[13px] ${msg.error ? "text-danger" : "text-ok"}`}>{msg.text}</p> : null}

      {plan && picked && (phase === "preview" || phase === "uploading") ? (
        <>
          <p className="m-0 text-[13px] text-foreground">
            預覽（還沒上傳）：{plan.length} 批、{picked.files} 個檔案、{formatBytes(picked.bytes)}。要上傳 {toSend} 個
            {t!.same ? `，已經傳過一樣的 ${t!.same} 個不再傳` : ""}{t!.changed ? `，內容換過的 ${t!.changed} 個會傳新的（舊的保留）` : ""}{t!.retry ? `，上次沒傳完的 ${t!.retry} 個` : ""}。
            {picked.skipped.length ? ` 略過系統檔 ${picked.skipped.length} 個。` : ""}
          </p>
          {picked.tooBig.length ? <p className="m-0 text-[13px] text-danger">超過 50 MB 不能上傳：{picked.tooBig.join("、")}</p> : null}
          <div className="overflow-x-auto">
            <table className="w-full text-[13px] tabular-nums">
              <thead><tr className="text-left text-muted-foreground"><th className="font-normal py-1 pr-3">品牌／批次</th><th className="font-normal pr-3">檔案</th><th className="font-normal pr-3">要傳</th><th className="font-normal">案件</th></tr></thead>
              <tbody>
                {plan.map((b) => (
                  <tr key={`${b.brand}/${b.folder}`} className="border-t border-border text-foreground align-top">
                    <td className="py-1.5 pr-3"><span className="font-medium">{b.brand || "（沒有品牌資料夾）"}</span><br /><span className="text-muted-foreground">{b.folder}</span></td>
                    <td className="pr-3 whitespace-nowrap">{b.files}・{formatBytes(b.bytes)}</td>
                    <td className="pr-3">{b.add + b.changed + b.retry}</td>
                    <td>{b.order ? <>{b.order.label}<span className="text-muted-foreground">（{b.order.by === "kept" ? "已設定" : b.order.by === "account" ? "依 IG 帳號" : "依客戶名稱"}）</span></> : <span className="text-warn">還沒對應，傳完可在作品頁選</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {phase === "uploading" ? (
            <div className="grid gap-1.5" role="status">
              <div className="h-1.5 rounded-full bg-muted overflow-hidden max-w-md" aria-hidden="true"><div className="h-full bg-foreground transition-[width]" style={{ width: `${progress.totalBytes ? Math.round((progress.bytes / progress.totalBytes) * 100) : 0}%` }} /></div>
              <span className="text-[13px] text-muted-foreground">上傳並核對中 {progress.done} / {progress.total}（{formatBytes(progress.bytes)} / {formatBytes(progress.totalBytes)}）。請不要關掉這一頁。</span>
            </div>
          ) : (
            <button type="button" disabled={!toSend} onClick={() => void upload()} className="self-start h-10 px-4 rounded-[12px] bg-foreground text-on-foreground font-semibold disabled:opacity-40">
              {toSend ? `確認上傳 ${toSend} 個檔案` : "全部都傳過了"}
            </button>
          )}
        </>
      ) : null}

      {phase === "done" && stats ? (
        <>
          <p role="status" className={`m-0 text-[13px] ${allOk ? "text-ok" : "text-danger"}`}>
            {allOk ? `完成：${picked!.files} 個檔案全部傳到雲端，伺服器讀回來重算 SHA-256 全部一致。再傳一次不會重複。` : "傳完了，但有檔案對不起來，請看下表；再選一次同一個資料夾就會補傳。"}
          </p>
          <table className="w-full max-w-md text-[13px] tabular-nums">
            <thead><tr className="text-left text-muted-foreground"><th className="font-normal py-1">項目</th><th className="font-normal">資料夾裡</th><th className="font-normal">BOS 已核對</th></tr></thead>
            <tbody>{rows.map(([label, a, b, ok]) => <tr key={label} className="border-t border-border text-foreground"><td className="py-1.5">{label}</td><td>{a}</td><td className={ok ? "" : "text-danger"}>{b}{ok ? " ✓" : ""}</td></tr>)}</tbody>
          </table>
          {failed.length ? <ul className="m-0 pl-5 text-[13px] text-danger">{failed.slice(0, 30).map((f) => <li key={f}>{f}</li>)}{failed.length > 30 ? <li>…還有 {failed.length - 30} 個</li> : null}</ul> : null}
          {picked?.skipped.length ? <p className="m-0 text-[13px] text-muted-foreground">略過的系統檔（不是作品）：{picked.skipped.slice(0, 10).join("、")}{picked.skipped.length > 10 ? "…" : ""}</p> : null}
          <Link href={`/app/${slug}/social/works`} className="self-start underline underline-offset-4 text-[13px]">看作品</Link>
        </>
      ) : null}
    </div>
  );
}

/** 送給伺服器的清單：不含檔案本身 */
function manifestOf(b: PBatch) {
  return {
    brand: b.brand, folder: b.folder, account: b.account, made_at: b.made_at, kind: b.kind, ratio: b.ratio, style: b.style, brief: b.brief, plan_ref: b.plan_ref, items: b.items,
    files: b.files.map((f) => ({ name: f.name, size: f.size, sha256: f.sha256, mime: f.mime, ...(f.text !== undefined ? { text: f.text } : {}) })),
  };
}

