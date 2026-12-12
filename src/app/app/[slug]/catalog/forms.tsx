"use client";
import { useActionState, useEffect, useRef, useState, type ReactNode } from "react";
import type { CatalogResult } from "./actions";
import { Input, Select } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { cn } from "@/lib/cn";

type Action = (prev: CatalogResult, form: FormData) => Promise<CatalogResult>;

/** 共用表單外框：帶入隱藏欄位、送出後顯示結果；新增成功時清空欄位。 */
export function ActionForm({ action, hidden, children, submit, kind = "secondary", resetOnSuccess, className, inline }: {
  action: Action; hidden: Record<string, string>; children?: ReactNode; submit: string; kind?: "primary" | "secondary" | "ghost" | "danger";
  resetOnSuccess?: boolean; className?: string; inline?: boolean;
}) {
  const [state, run] = useActionState(action, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok && resetOnSuccess) ref.current?.reset(); }, [state, resetOnSuccess]);
  return (
    <form ref={ref} action={run} className={cn("flex flex-col gap-3", className)}>
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className={cn(inline ? "flex flex-wrap items-end gap-3" : "flex flex-col gap-3")}>
        {children}
        <div className={inline ? "" : "flex"}><SubmitButton kind={kind}>{submit}</SubmitButton></div>
      </div>
      {state ? <p role="status" className={`m-0 text-[13px] ${state.ok ? "text-ok" : "text-danger"}`}>{state.message}</p> : null}
    </form>
  );
}

export function L({ label, children, className, hint }: { label: string; children: ReactNode; className?: string; hint?: string }) {
  return (
    <label className={cn("flex flex-col gap-1.5 text-[13px] font-medium min-w-0", className)}>
      {label}
      {children}
      {hint ? <span className="text-[12px] font-normal text-muted-foreground">{hint}</span> : null}
    </label>
  );
}

export function Textarea(props: React.ComponentProps<"textarea">) {
  return <textarea {...props} className="w-full min-h-24 rounded-[12px] border border-border bg-surface px-3.5 py-2.5 text-[16px] md:text-sm text-foreground placeholder:text-muted-foreground focus:outline-none focus:border-foreground state-transition" />;
}

/** 計費方式＋服務期間：只有「一次付清」才需要填服務期間 */
export function BillingFields({ billing = "one_time", serviceMonths }: { billing?: string; serviceMonths?: number | null }) {
  const [b, setB] = useState(billing);
  return (
    <>
      <L label="計費方式" className="md:w-40">
        <Select name="billing" value={b} onChange={(e) => setB(e.target.value)}>
          <option value="one_time">一次付清</option>
          <option value="monthly">月費</option>
          <option value="yearly">年費</option>
        </Select>
      </L>
      {b === "one_time" ? (
        <L label="服務期間（月）" className="md:w-36">
          <Input name="serviceMonths" inputMode="numeric" defaultValue={serviceMonths ?? ""} placeholder="空白＝不限期" />
        </L>
      ) : null}
    </>
  );
}

/** 優惠方式：打折輸入百分比，其他輸入金額 */
export function PromotionValueFields({ kind = "fixed_price", value }: { kind?: string; value?: string }) {
  const [k, setK] = useState(kind);
  return (
    <>
      <L label="優惠方式" className="md:w-44">
        <Select name="kind" value={k} onChange={(e) => setK(e.target.value)}>
          <option value="fixed_price">直接設定優惠價</option>
          <option value="percent">打折</option>
          <option value="amount">折抵金額</option>
        </Select>
      </L>
      <L label={k === "percent" ? "折扣（%）" : k === "amount" ? "折抵（元）" : "優惠價（元）"} className="md:w-36">
        <Input name="value" required inputMode="decimal" defaultValue={value ?? ""} placeholder={k === "percent" ? "例：10" : "例：39990"} />
      </L>
    </>
  );
}

export function ShareValueFields({ shareType = "percent", value }: { shareType?: string; value?: string }) {
  const [t, setT] = useState(shareType);
  return (
    <>
      <L label="分潤方式" className="md:w-32">
        <Select name="shareType" value={t} onChange={(e) => setT(e.target.value)}>
          <option value="percent">比例</option>
          <option value="fixed">固定金額</option>
        </Select>
      </L>
      <L label={t === "percent" ? "比例（%）" : "金額（元）"} className="md:w-32">
        <Input name="value" required inputMode="decimal" defaultValue={value ?? ""} placeholder={t === "percent" ? "例：50" : "例：19900"} />
      </L>
    </>
  );
}
