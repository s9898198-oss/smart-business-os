"use client";
import { useActionState, useEffect, useRef, type ReactNode } from "react";
import { SubmitButton } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { useT } from "@/components/lang";

export type FormResult = { ok: boolean; message: string } | undefined;

type Action = (prev: FormResult, form: FormData) => Promise<FormResult>;

/** 共用表單外框：帶入隱藏欄位、送出後顯示結果；新增成功時清空欄位。 */
export function ActionForm({ action, hidden, children, submit, kind = "secondary", resetOnSuccess, className, inline }: {
  action: Action; hidden: Record<string, string>; children?: ReactNode; submit: string; kind?: "primary" | "secondary" | "ghost" | "danger";
  resetOnSuccess?: boolean; className?: string; inline?: boolean;
}) {
  const t = useT();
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
      {state ? <p role="status" className={`m-0 text-[13px] ${state.ok ? "text-ok" : "text-danger"}`}>{t(state.message)}</p> : null}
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

