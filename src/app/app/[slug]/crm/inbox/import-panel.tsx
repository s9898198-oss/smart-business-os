"use client";
import { useState } from "react";
import { splitBatches } from "@/lib/inbox/legacy";
import { finishLegacyImport, importLegacyBatch } from "./actions";

type Counts = { threads: number; messages: number; in: number; out: number };
type Row = { label: string; file: number; bos: number };

/**
 * 匯入均祐企業的舊對話：在瀏覽器讀檔、拆成小批送上去（伺服器每批重新檢查）。
 * 同一份檔案重複匯入也不會多出訊息；做完直接對帳。
 */
export function ImportPanel({ slug }: { slug: string }) {
  const [state, setState] = useState<{ busy: boolean; msg: string; error?: boolean; rows?: Row[] }>({ busy: false, msg: "" });

  async function run(file: File) {
    setState({ busy: true, msg: "讀取檔案中…" });
    let data: { kind?: string; version?: number; cutoff?: string | null; counts?: Counts; threads?: { messages: unknown[] }[] };
    try { data = JSON.parse(await file.text()); } catch { return setState({ busy: false, msg: "這不是匯出檔（讀不出內容）", error: true }); }
    if (data.kind !== "junyo-inbox" || data.version !== 1 || !Array.isArray(data.threads) || !data.counts) return setState({ busy: false, msg: "這不是均祐企業匯出的粉專訊息檔", error: true });
    const batches = splitBatches(data.threads);
    let added = 0;
    for (let i = 0; i < batches.length; i++) {
      setState({ busy: true, msg: `匯入中：第 ${i + 1}／${batches.length} 批` });
      const r = await importLegacyBatch(slug, batches[i]);
      if (!r.ok) return setState({ busy: false, msg: `第 ${i + 1} 批失敗：${r.message}。可以直接再匯入一次，已經進去的不會重複。`, error: true });
      added += r.added ?? 0;
    }
    const { threads: _t, ...summary } = data;
    void _t;
    const f = await finishLegacyImport(slug, summary, added, file.name);
    if (!f.ok || !f.bos) return setState({ busy: false, msg: f.message ?? "對帳失敗", error: true });
    const c = data.counts;
    setState({
      busy: false, msg: `完成：這次新增 ${added.toLocaleString()} 則（重複的已自動略過）`,
      rows: [
        { label: "對話（客人）", file: c.threads, bos: f.bos.threads },
        { label: "訊息", file: c.messages, bos: f.bos.messages },
        { label: "客人傳的", file: c.in, bos: f.bos.in },
        { label: "我們傳的", file: c.out, bos: f.bos.out },
      ],
    });
  }

  return (
    <div className="flex flex-col gap-3 text-[14px]">
      <label className={`self-start inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface font-semibold ${state.busy ? "opacity-50" : "cursor-pointer hover:bg-hover"}`}>
        {state.busy ? "匯入中…" : "選擇匯出檔（.json）並開始匯入"}
        <input type="file" accept=".json,application/json" disabled={state.busy} className="sr-only"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) void run(f); e.target.value = ""; }} />
      </label>
      {state.msg ? <p role="status" className={`m-0 text-[13px] ${state.error ? "text-danger" : state.busy ? "text-muted-foreground" : "text-ok"}`}>{state.msg}</p> : null}
      {state.rows ? (
        <table className="w-full max-w-md text-[14px] tabular-nums">
          <thead><tr className="text-left text-[12px] text-muted-foreground"><th className="font-normal py-1">項目</th><th className="font-normal">均祐企業</th><th className="font-normal">BOS</th><th className="font-normal">核對</th></tr></thead>
          <tbody>
            {state.rows.map((r) => (
              <tr key={r.label} className="border-t border-border">
                <td className="py-1.5">{r.label}</td><td>{r.file.toLocaleString()}</td><td>{r.bos.toLocaleString()}</td>
                <td className={r.file === r.bos ? "text-ok" : "text-danger"}>{r.file === r.bos ? "一致" : `差 ${(r.bos - r.file).toLocaleString()}`}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
    </div>
  );
}
