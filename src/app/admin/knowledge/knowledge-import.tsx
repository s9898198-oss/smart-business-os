"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { legacyHistory, type KnowledgeResult } from "@/lib/legacy/knowledge";
import { runKnowledgeImport } from "./actions";

type FileInfo = { data: unknown; counts: Record<string, number>; history: number };

/** 企業知識庫：選檔 → 預覽（不寫入）→ 確認匯入 → 對帳（條數、狀態、機密、標籤、歷史版本） */
export function KnowledgeImport() {
  const router = useRouter();
  const [file, setFile] = useState<FileInfo | null>(null);
  const [res, setRes] = useState<{ r: KnowledgeResult; done: boolean } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function pick(f: File) {
    setRes(null); setMsg(null); setBusy(true);
    try {
      const data = JSON.parse(await f.text());
      if (data?.kind !== "junyo-knowledge") { setMsg({ text: "這不是均祐企業匯出的知識檔", error: true }); return; }
      const items = (Array.isArray(data.items) ? data.items : []) as { version: number; title: string; content: string; versions?: { version: number; snapshot: Record<string, unknown> }[] }[];
      setFile({ data, counts: data.counts ?? {}, history: items.reduce((a, i) => a + legacyHistory({ version: i.version, title: String(i.title ?? ""), content: String(i.content ?? ""), versions: i.versions ?? [] }).history.length, 0) });
      const r = await runKnowledgeImport(data, true);
      if (!r.ok || !r.result) setMsg({ text: r.message ?? "預覽失敗", error: true }); else setRes({ r: r.result, done: false });
    } catch { setMsg({ text: "讀不出檔案內容", error: true }); } finally { setBusy(false); }
  }
  async function apply() {
    if (!file) return;
    setBusy(true); setMsg({ text: "匯入中…" });
    const r = await runKnowledgeImport(file.data, false);
    setBusy(false);
    if (!r.ok || !r.result) { setMsg({ text: r.message ?? "匯入失敗", error: true }); return; }
    setRes({ r: r.result, done: true });
    setMsg(null);
    router.refresh();   // 上方「已搬幾條」、列表跟著更新
  }

  const r = res?.r;
  const c = file?.counts ?? {};
  const rows: [string, number, number | undefined][] = r?.bos ? [
    ["知識條數", c.items ?? 0, r.bos.items], ["生效中", c.active ?? 0, r.bos.active], ["待確認", c.draft ?? 0, r.bos.draft], ["已停用", c.retired ?? 0, r.bos.retired],
    ["機密", c.owner_only ?? 0, r.bos.ownerOnly], ["標籤", c.tags ?? 0, r.bos.tags], ["歷史版本", file?.history ?? 0, r.bos.versions],
  ] : [];
  const same = rows.every(([, a, b]) => a === b);
  return (
    <div className="flex flex-col gap-3 text-[14px]">
      <label className={`self-start inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-foreground font-semibold ${busy ? "opacity-50" : "cursor-pointer hover:bg-hover"}`}>
        {busy ? "處理中…" : "選擇知識匯出檔（.json），先預覽"}
        <input type="file" accept=".json,application/json" disabled={busy} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }} />
      </label>
      {msg ? <p role="status" className={`m-0 text-[13px] ${msg.error ? "text-danger" : "text-ok"}`}>{msg.text}</p> : null}
      {r && !res.done ? (
        <>
          <p className="m-0 text-[13px] text-foreground">預覽（還沒寫入）：檔案 {c.items ?? 0} 條知識，會新增 {r.added} 條{r.existed ? `（已匯過 ${r.existed} 條，不動）` : ""}、歷史版本 {r.versions} 個。在 BOS 改過的知識不會被蓋掉。</p>
          <button type="button" disabled={busy || !r.added} onClick={() => void apply()} className="self-start h-10 px-4 rounded-[12px] bg-foreground text-on-foreground font-semibold disabled:opacity-40">確認匯入</button>
        </>
      ) : null}
      {r && res.done ? (
        <>
          <p role="status" className={`m-0 text-[13px] ${same ? "text-ok" : "text-danger"}`}>{same ? `完成：新增 ${r.added} 條，兩邊數字全部一致。再匯一次不會重複。` : "匯入了，但有數字對不起來，請看下表"}</p>
          <table className="w-full max-w-md text-[13px] tabular-nums">
            <thead><tr className="text-left text-muted-foreground"><th className="font-normal py-1">項目</th><th className="font-normal">均祐企業</th><th className="font-normal">BOS</th></tr></thead>
            <tbody>{rows.map(([label, a, b]) => <tr key={label} className="border-t border-border text-foreground"><td className="py-1.5">{label}</td><td>{a}</td><td className={a === b ? "" : "text-danger"}>{b}{a === b ? " ✓" : ""}</td></tr>)}</tbody>
          </table>
        </>
      ) : null}
    </div>
  );
}
