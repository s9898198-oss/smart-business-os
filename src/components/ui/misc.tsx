import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/cn";
import type { ReactNode } from "react";
import { BackLink } from "./back";
import { translator, type Lang } from "@/lib/i18n";

/**
 * 頁面標題。子頁面給 back（這一頁的上一層），標題上方會出現返回鍵：
 * 有上一頁就回上一頁（按鈕寫那一頁的名字），直接開網址時回到 back.href。
 */
export function PageHeader({ eyebrow, title, description, actions, back }: { eyebrow?: ReactNode; title: string; description?: ReactNode; actions?: ReactNode; back?: { href: string; label: string } }) {
  const head = (
    <header className="flex flex-wrap items-end justify-between gap-x-6 gap-y-3">
      <div className="flex flex-col gap-1 min-w-0">
        {eyebrow ? <span className="text-[12px] text-muted-foreground">{eyebrow}</span> : null}
        <h1 className="m-0 text-[22px] md:text-[24px] leading-tight font-semibold tracking-[-0.02em]">{title}</h1>
        {description ? <p className="m-0 mt-0.5 text-[14px] text-subtle-foreground max-w-[60ch]">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </header>
  );
  if (!back) return head;
  // 返回鍵獨立一行放在標題上方（左上角），寬度不受標題長短影響
  return (
    <div className="flex flex-col gap-1">
      <BackLink href={back.href} label={back.label} />
      {head}
    </div>
  );
}

/**
 * 一個區塊（小標題＋內容）。fold：少用的內容（歷史紀錄、進階設定）預設收起來，點標題才展開，讓這一頁先看到要處理的事。
 */
export function Section({ title, aside, children, className, id, fold }: { title: string; aside?: ReactNode; children: ReactNode; className?: string; id?: string; fold?: boolean }) {
  if (fold) {
    return (
      <details id={id} className={cn("group/fold flex flex-col", id && "scroll-mt-20", className)}>
        <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer select-none flex items-center justify-between gap-3 px-5 md:px-0 min-h-11 rounded-[10px] focus-ring">
          <span className="flex items-center gap-1.5 text-[14px] font-semibold tracking-[-0.005em]">
            <ChevronRight size={16} className="shrink-0 text-muted-foreground transition-transform group-open/fold:rotate-90" aria-hidden="true" />
            {title}
          </span>
          {aside ? <span className="text-[12px] text-muted-foreground text-right">{aside}</span> : null}
        </summary>
        <div className="mt-3 flex flex-col gap-3">{children}</div>
      </details>
    );
  }
  return (
    <section id={id} className={cn("flex flex-col gap-3", id && "scroll-mt-20", className)}>
      {/* 右邊說明放不下時整段換到標題下一行，標題不會被擠窄（業主 12/14：360 寬「功能授權」被擠成一字一行） */}
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 px-5 md:px-0">
        <h2 className="m-0 text-[14px] font-semibold tracking-[-0.005em]">{title}</h2>
        {aside ? <span className="text-[12px] text-muted-foreground">{aside}</span> : null}
      </div>
      {children}
    </section>
  );
}

/** 白底區塊：手機版左右貼齊、只留上下分隔線；電腦版四邊細框。 */
export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn("bg-surface border-y border-hairline md:border md:border-border md:rounded-[20px] overflow-clip", className)}>{children}</div>;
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
    ok: "border-ok-border text-ok bg-ok-bg",
    error: "border-danger-border text-danger bg-danger-bg",
    warn: "border-warn-border text-warn bg-warn-bg",
  }[kind];
  return <div role={kind === "error" ? "alert" : "status"} className={cn("border rounded-[12px] px-3.5 py-3 text-[14px]", styles)}>{children}</div>;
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

/**
 * 一排重點數字：老闆一眼看到最重要的狀態。
 * 用細線分隔而不是卡片（DESIGN_SYSTEM：1px 細分隔線取代陰影與卡片框）。
 * tone 只在需要注意時上色（例如到期、被拒絕）。
 */
export type Stat = { label: string; value: ReactNode; note?: ReactNode; tone?: "warn" | "danger" | "ok"; href?: string; active?: boolean };
// 一排放得下才排成一排（每格至少約 10.5～11rem）；放不下就平均分兩排（6 格 → 3＋3、4 格 → 2＋2），不會出現 5＋1 這種落單。
// 用 container query 看這一排實際有多寬（側欄開關、視窗大小都算進去）。class 要寫死，Tailwind 才掃得到。
const STRIP_FULL: Record<number, string> = {
  4: "@[44rem]/strip:[grid-template-columns:repeat(4,minmax(0,1fr))]",
  5: "@[55rem]/strip:[grid-template-columns:repeat(5,minmax(0,1fr))]",
  6: "@[63rem]/strip:[grid-template-columns:repeat(6,minmax(0,1fr))]",
};

export function StatStrip({ stats }: { stats: Stat[] }) {
  const color = { warn: "text-warn", danger: "text-danger", ok: "text-ok" };
  const n = stats.length;
  const mobileCols = n <= 3 ? n : 2;
  const halfCols = n <= 3 ? n : Math.ceil(n / 2);
  // 分隔線用每格右邊、下面各畫一條（box-shadow），外框會把最外圈的線切掉，換行後也不會多出灰塊。
  // 數字大小跟著格子寬度縮放，金額再長也只會換行，不會疊到隔壁格。
  return (
    <div className="@container/strip">
      <dl
        className={cn(
          "m-0 grid bg-surface border-y border-hairline md:border md:border-border md:rounded-[20px] overflow-clip [grid-template-columns:repeat(var(--m),minmax(0,1fr))]",
          n <= 6 ? cn("md:[grid-template-columns:repeat(var(--h),minmax(0,1fr))]", STRIP_FULL[n]) : "md:[grid-template-columns:repeat(auto-fill,minmax(11rem,1fr))]",
        )}
        style={{ ["--m" as string]: mobileCols, ["--h" as string]: halfCols }}
      >
        {stats.map((s) => (
          <div key={s.label} data-row="" className={cn("@container min-w-0 flex flex-col gap-1.5 px-4 py-4 md:px-6 md:py-5 shadow-[1px_0_0_0_var(--color-hairline),0_1px_0_0_var(--color-hairline)]", "relative", s.href && "group hover:bg-hover state-transition", s.active && "bg-hover")}>
            {/* 目前在看的這一格：底下一條黑線（像分頁標籤），一眼看出剛剛點的是哪一個 */}
            {s.active ? <span className="absolute inset-x-0 bottom-0 h-[3px] bg-foreground" aria-hidden="true" /> : null}
            {/* 有 href 的格子整格都能點（連結蓋滿整格），右上角有小箭頭 */}
            <dt className={cn("text-[12px]", s.active ? "text-foreground font-medium" : "text-muted-foreground")}>
              {s.href ? (
                <Link href={s.href} aria-current={s.active ? "page" : undefined} className="flex items-center justify-between gap-2 after:absolute after:inset-0 focus-ring">
                  {s.label}<ChevronRight size={14} className="shrink-0 text-muted-foreground group-hover:text-foreground state-transition" aria-hidden="true" />
                </Link>
              ) : s.label}
            </dt>
            <dd className={cn("m-0 text-[clamp(18px,12cqi,26px)] md:text-[clamp(18px,11cqi,28px)] leading-[1.1] font-semibold tracking-[-0.02em] tabular-nums [overflow-wrap:anywhere]", s.tone && s.value !== 0 ? color[s.tone] : "text-foreground")}>{s.value}</dd>
            {s.note ? <span className="text-[12px] text-muted-foreground">{s.note}</span> : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** 小標籤：功能名稱、產業等短詞。灰框、無底色，不搶主要資訊。 */
export function Tag({ children, tone }: { children: ReactNode; tone?: "warn" }) {
  return (
    <span className={cn("inline-flex items-center h-6 px-2.5 rounded-full border text-[12px] whitespace-nowrap", tone === "warn" ? "border-warn-border text-warn bg-warn-bg" : "border-border text-subtle-foreground bg-surface")}>
      {children}
    </span>
  );
}

/** 時間（台北）：只要時分 */
export function formatTime(iso: string) {
  return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}
/** 日期分組標題：今天／昨天／12月9日 週二 */
export function dayKey(iso: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date(iso));
}
export function dayLabel(key: string, today = todayTaipei(), lang: Lang = "zh") {
  const d = new Date(key + "T00:00:00+08:00");
  const diff = Math.round((new Date(today + "T00:00:00+08:00").getTime() - d.getTime()) / 86400000);
  const base = new Intl.DateTimeFormat(lang === "en" ? "en-US" : "zh-TW", { timeZone: "Asia/Taipei", month: "long", day: "numeric", weekday: "short" }).format(d);
  const t = translator(lang);
  return diff === 0 ? `${t("今天")}・${base}` : diff === 1 ? `${t("昨天")}・${base}` : base;
}
