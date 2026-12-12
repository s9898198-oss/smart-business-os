"use client";
import { useState } from "react";
import type { ImportResult } from "@/lib/legacy/cases";
import { runCasesImport } from "./actions";

const ACTION: Record<string, { label: string; cls: string }> = {
  create: { label: "新增", cls: "text-ok" }, exists: { label: "已匯過，不動", cls: "text-muted-foreground" }, duplicate: { label: "BOS 已有同一天簽約的案件，略過", cls: "text-warn" },
};

/** 選檔 → 預覽（不寫入）→ 確認匯入 → 對帳 */
export function CasesImport({ slug }: { slug: string }) {
  const [file, setFile] = useState<{ name: string; data: unknown; counts: Record<string, number> } | null>(null);
  const [preview, setPreview] = useState<ImportResult | null>(null);
  const [done, setDone] = useState<ImportResult | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pay, setPay] = useState(true);

  async function pick(f: File) {
    setPreview(null); setDone(null); setMsg(null); setBusy(true);
    try {
      const data = JSON.parse(await f.text());
      if (data?.kind !== "junyo-cases") { setMsg({ text: "這不是均祐企業匯出的案件檔", error: true }); return; }
      setFile({ name: f.name, data, counts: data.counts ?? {} });
      const r = await runCasesImport(slug, data, true, pay);
      if (!r.ok || !r.result) setMsg({ text: r.message ?? "預覽失敗", error: true }); else setPreview(r.result);
    } catch { setMsg({ text: "讀不出檔案內容", error: true }); } finally { setBusy(false); }
  }
  async function apply() {
    if (!file) return;
    setBusy(true); setMsg({ text: "匯入中…" });
    const r = await runCasesImport(slug, file.data, false, pay);
    setBusy(false);
    if (!r.ok || !r.result) { setMsg({ text: r.message ?? "匯入失敗", error: true }); return; }
    setDone(r.result); setPreview(null);
    setMsg({ text: `完成：新增 ${r.result.created} 個案件、${r.result.newCustomers} 位客戶、${r.result.items.added} 筆交付紀錄；社群帳號對應 ${r.result.links.linked} 個${r.result.payments ? `；補記收款 ${r.result.payments} 筆` : ""}。再匯一次不會重複。` });
  }

  const shown = done ?? preview;
  const diffs = shown ? shown.cases.filter((c) => c.diffs.length) : [];
  return (
    <div className="flex flex-col gap-3 text-[14px]">
      <label className="flex items-start gap-2 text-[13px]">
        <input type="checkbox" className="size-4 mt-0.5 shrink-0" checked={pay} disabled={busy || !!done} onChange={(e) => { setPay(e.target.checked); setPreview(null); }} />
        <span>補記收款（建議勾）：均祐企業的規則是「收了款才建案件」，所以舊系統沒有收款明細。勾選時，替還沒有收款紀錄的案件補一筆全額、已確認的收款，日期用簽約日，案件才不會顯示「未收款」。改了這個要重新選檔預覽。</span>
      </label>
      <label className={`self-start inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-foreground font-semibold ${busy ? "opacity-50" : "cursor-pointer hover:bg-hover"}`}>
        {busy ? "處理中…" : "選擇案件匯出檔（.json），先預覽"}
        <input type="file" accept=".json,application/json" disabled={busy} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }} />
      </label>
      {msg ? <p role="status" className={`m-0 text-[13px] ${msg.error ? "text-danger" : "text-ok"}`}>{msg.text}</p> : null}
      {shown && file ? (
        <>
          <p className="m-0 text-[13px] text-muted-foreground">
            {done ? "匯入結果" : "預覽（還沒寫入）"}：檔案 {file.counts.cases ?? 0} 個案件（另有 {file.counts.skipped ?? 0} 個測試案件不搬）、交付紀錄 {file.counts.items ?? 0} 筆（平台排程的 {file.counts.items_skipped_platform ?? 0} 篇改從社群排程讀，不另外搬）。
          </p>
          <div className="overflow-x-auto">
            <table className="w-full text-[13px] tabular-nums">
              <thead><tr className="text-left text-muted-foreground"><th className="font-normal py-1 pr-3">案件</th><th className="font-normal pr-3">怎麼處理</th><th className="font-normal pr-3">客戶</th><th className="font-normal pr-3">準備到期</th><th className="font-normal">服務到</th></tr></thead>
              <tbody>
                {shown.cases.map((c) => (
                  <tr key={c.ref} className="border-t border-border">
                    <td className="py-1.5 pr-3 font-medium">{c.brand}</td>
                    <td className={`pr-3 ${ACTION[c.action].cls}`}>{ACTION[c.action].label}</td>
                    <td className="pr-3">{c.customer === "existing" ? "用既有客戶" : "新增客戶"}</td>
                    <td className="pr-3">{c.old.due ?? "—"}{c.bos ? (c.bos.due === c.old.due ? " ✓" : ` → BOS ${c.bos.due ?? "—"}`) : ""}</td>
                    <td>{c.old.service_end ?? "—"}{c.bos ? (c.bos.service_end === c.old.service_end ? " ✓" : ` → BOS ${c.bos.service_end ?? "—"}`) : ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="m-0 text-[13px]">
            交付紀錄：{done ? "新增" : "會新增"} {shown.items.added} 筆{shown.items.existed ? `、已存在 ${shown.items.existed} 筆` : ""}{shown.items.noCase ? `、找不到案件 ${shown.items.noCase} 筆` : ""}。
            {shown.payments ? `收款：${done ? "補記" : "會補記"} ${shown.payments} 筆全額收款。` : ""}
            社群帳號：{done ? "對應" : "會對應"} {shown.links.linked} 個{shown.links.already ? `、已經選過 ${shown.links.already} 個（不動）` : ""}{shown.links.notSynced ? `、${shown.links.notSynced} 個還沒同步進來（先到社群行銷按同步，再匯一次）` : ""}。
          </p>
          {done ? (diffs.length ? <p className="m-0 text-[13px] text-danger">有 {diffs.length} 個案件的日期和均祐企業不一樣：{diffs.map((d) => `${d.brand}（${d.diffs.join("；")}）`).join("、")}</p> : <p className="m-0 text-[13px] text-ok">每個案件的準備到期、剩 7／3 天提醒、服務到哪天，都和均祐企業一致。</p>) : null}
          {!done ? <button type="button" disabled={busy || !shown.cases.some((c) => c.action === "create")} onClick={() => void apply()} className="self-start h-10 px-4 rounded-[12px] bg-foreground text-on-foreground font-semibold disabled:opacity-40">確認匯入</button> : null}
        </>
      ) : null}
    </div>
  );
}
