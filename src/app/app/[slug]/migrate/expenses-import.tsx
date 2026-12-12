"use client";
import { useState } from "react";
import type { ExpensesResult } from "@/lib/legacy/expenses";
import { runExpensesImport } from "./actions";

const money = (cents: number) => `NT$${Math.floor(cents / 100).toLocaleString("en-US")}${cents % 100 ? "." + String(cents % 100).padStart(2, "0") : ""}`;

/** 公司費用與訂閱：選檔 → 預覽（不寫入）→ 確認匯入 → 對帳（已付金額合計） */
export function ExpensesImport({ slug }: { slug: string }) {
  const [file, setFile] = useState<{ data: unknown; paid: number } | null>(null);
  const [res, setRes] = useState<{ r: ExpensesResult; done: boolean } | null>(null);
  const [msg, setMsg] = useState<{ text: string; error?: boolean } | null>(null);
  const [busy, setBusy] = useState(false);

  async function pick(f: File) {
    setRes(null); setMsg(null); setBusy(true);
    try {
      const data = JSON.parse(await f.text());
      if (data?.kind !== "junyo-expenses") { setMsg({ text: "這不是均祐企業匯出的公司費用檔", error: true }); return; }
      setFile({ data, paid: Number(data.counts?.paid_amount ?? 0) });
      const r = await runExpensesImport(slug, data, true);
      if (!r.ok || !r.result) setMsg({ text: r.message ?? "預覽失敗", error: true }); else setRes({ r: r.result, done: false });
    } catch { setMsg({ text: "讀不出檔案內容", error: true }); } finally { setBusy(false); }
  }
  async function apply() {
    if (!file) return;
    setBusy(true); setMsg({ text: "匯入中…" });
    const r = await runExpensesImport(slug, file.data, false);
    setBusy(false);
    if (!r.ok || !r.result) { setMsg({ text: r.message ?? "匯入失敗", error: true }); return; }
    setRes({ r: r.result, done: true });
    const got = r.result.bos?.paidAmount ?? 0;
    setMsg(file.paid === got
      ? { text: `完成，已付費用合計兩邊一致：${money(got)}（不含儲值、預計扣款）。再匯一次不會重複。` }
      : { text: `匯入了，但已付費用合計不一樣：均祐企業 ${money(file.paid)}，BOS ${money(got)}`, error: true });
  }

  const r = res?.r;
  return (
    <div className="flex flex-col gap-3 text-[14px]">
      <label className={`self-start inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-foreground font-semibold ${busy ? "opacity-50" : "cursor-pointer hover:bg-hover"}`}>
        {busy ? "處理中…" : "選擇公司費用匯出檔（.json），先預覽"}
        <input type="file" accept=".json,application/json" disabled={busy} className="sr-only" onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); e.target.value = ""; }} />
      </label>
      {msg ? <p role="status" className={`m-0 text-[13px] ${msg.error ? "text-danger" : "text-ok"}`}>{msg.text}</p> : null}
      {r ? (
        <>
          <p className="m-0 text-[13px]">
            {res.done ? "匯入結果" : "預覽（還沒寫入）"}：訂閱{res.done ? "新增" : "會新增"} {r.subscriptions.added} 筆{r.subscriptions.existed ? `（已存在 ${r.subscriptions.existed} 筆，不動）` : ""}；
            支出{res.done ? "新增" : "會新增"} {r.payments.added} 筆{r.payments.existed ? `（已存在 ${r.payments.existed} 筆，不動）` : ""}
            {r.payments.caseMissing ? `；其中 ${r.payments.caseMissing} 筆原本歸某一案，但案件還沒搬，先歸公司` : ""}
            {r.payments.noDate ? `；${r.payments.noDate} 筆沒有日期，略過` : ""}。
          </p>
          {r.payments.bad.length ? <p className="m-0 text-[13px] text-danger">明細加起來跟總額對不起來，沒有匯入：{r.payments.bad.join("、")}</p> : null}
          {!res.done ? <button type="button" disabled={busy || !(r.payments.added || r.subscriptions.added)} onClick={() => void apply()} className="self-start h-10 px-4 rounded-[12px] bg-foreground text-on-foreground font-semibold disabled:opacity-40">確認匯入</button> : null}
        </>
      ) : null}
    </div>
  );
}
