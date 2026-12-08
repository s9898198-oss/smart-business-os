import { cn } from "@/lib/cn";
import type { ReactNode } from "react";

export function PageHeader({ eyebrow, title, actions }: { eyebrow?: ReactNode; title: string; actions?: ReactNode }) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="flex flex-col gap-0.5 min-w-0">
        {eyebrow ? <span className="text-[13px] text-muted-foreground">{eyebrow}</span> : null}
        <h1 className="m-0 text-[20px] md:text-[22px] font-semibold tracking-[-0.01em]">{title}</h1>
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
}

export function Section({ title, aside, children, className }: { title: string; aside?: ReactNode; children: ReactNode; className?: string }) {
  return (
    <section className={cn("flex flex-col gap-3", className)}>
      <div className="flex items-baseline justify-between gap-3 px-5 md:px-0">
        <h2 className="m-0 text-[15px] font-semibold">{title}</h2>
        {aside ? <span className="text-[12px] text-muted-foreground">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** 白底區塊：手機版左右貼齊、只留上下分隔線；電腦版四邊細框。 */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("bg-surface border-y md:border border-border", className)}>{children}</div>;
}

const tone = { ok: "var(--ok)", warn: "var(--warn)", danger: "var(--danger)", muted: "var(--muted-foreground)", ink: "var(--foreground)" };
export function Status({ kind, children }: { kind: keyof typeof tone; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-[13px] whitespace-nowrap" style={{ color: tone[kind] }}>
      <span className="size-1.5 rounded-full" style={{ background: tone[kind] }} aria-hidden="true" />
      {children}
    </span>
  );
}

export function Notice({ kind = "info", children }: { kind?: "info" | "ok" | "error" | "warn"; children: ReactNode }) {
  const styles = {
    info: "border-border-strong text-subtle-foreground bg-surface",
    ok: "border-[#bbf7d0] text-ok bg-[#f0fdf4]",
    error: "border-[#fecaca] text-danger bg-[#fef2f2]",
    warn: "border-[#fde68a] text-warn bg-[#fffbeb]",
  }[kind];
  return <div role={kind === "error" ? "alert" : "status"} className={cn("border rounded-md px-3 py-2.5 text-[14px]", styles)}>{children}</div>;
}

export function EmptyState({ title, body, action }: { title: string; body: ReactNode; action?: ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 px-5 py-8 md:px-6">
      <p className="m-0 font-medium">{title}</p>
      <p className="m-0 text-[14px] text-subtle-foreground max-w-[56ch]">{body}</p>
      {action}
    </div>
  );
}

export function formatDateTime(iso: string) {
  return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}
export function formatDate(d: string | null) {
  if (!d) return "無到期日";
  return d.replaceAll("-", "/");
}
export function todayTaipei() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());
}
