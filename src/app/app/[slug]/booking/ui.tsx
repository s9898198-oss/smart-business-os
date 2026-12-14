import Link from "next/link";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/pricing";
import { Status, formatTime } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { ActionForm } from "@/components/ui/action-form";
import { STATUS_LABEL, STATUS_TONE, durationText, hm, minuteOfDay, nowMs, sourceLabel } from "@/lib/booking";
import type { Appt, DayData } from "./data";
import { setBookingStatus } from "./actions";

export const serviceText = (a: Appt) => a.items.map((i) => (i.is_addon ? `＋${i.name}` : i.name)).join("") || "（未指定服務）";
const apptMinutes = (a: Appt) => Math.round((new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60000);

/** 一筆預約的一行（手機清單、當日清單共用） */
export function ApptRow({ a, href, staffName, showStaff }: { a: Appt; href: string; staffName?: string; showStaff?: boolean }) {
  const off = a.status === "cancelled" || a.status === "no_show";
  return (
    <Link href={href} scroll={false} className={cn("grid grid-cols-[3.5rem_minmax(0,1fr)_auto] gap-3 items-start px-5 md:px-6 py-3.5 hover:bg-hover state-transition", off && "opacity-60")}>
      <span className="flex flex-col tabular-nums">
        <span className="font-semibold">{formatTime(a.starts_at)}</span>
        <span className="text-[12px] text-muted-foreground">{formatTime(a.ends_at)}</span>
      </span>
      <span className="flex flex-col min-w-0">
        <span className={cn("font-medium truncate", off && "line-through")}>{a.customer?.name ?? "顧客"}</span>
        <span className="text-[13px] text-muted-foreground truncate">{serviceText(a)}{showStaff && staffName ? `・${staffName}` : ""}</span>
      </span>
      <span className="flex flex-col items-end gap-1">
        <Status kind={STATUS_TONE[a.status] ?? "muted"}>{STATUS_LABEL[a.status] ?? a.status}</Status>
        {a.amount !== null ? <span className="text-[12px] text-muted-foreground tabular-nums">{formatMoney(a.amount)}</span> : null}
      </span>
    </Link>
  );
}

/**
 * 電腦版預約總表：每位服務人員一欄、左邊時間軸。
 * 灰底＝不在班表內（未排班／下班），斜線＝休假或休息，虛線框＝待確認的線上預約。點預約在右邊看明細。
 */
export function DayGrid({ d, range, hrefFor, selected }: { d: DayData; range: [number, number]; hrefFor: (a: Appt) => string; selected?: string | null }) {
  const PX = 1.15; // 每分鐘幾像素
  const [lo, hi] = range;
  const height = (hi - lo) * PX;
  const hours: number[] = [];
  for (let m = lo; m <= hi; m += 60) hours.push(m);
  const y = (m: number) => (Math.max(lo, Math.min(hi, m)) - lo) * PX;
  return (
    <div className="overflow-x-auto">
      <div className="grid min-w-full" style={{ gridTemplateColumns: `3.25rem repeat(${Math.max(d.staff.length, 1)}, minmax(9.5rem, 1fr))` }}>
        <div className="sticky left-0 z-10 bg-surface border-b border-border h-12" />
        {d.staff.map((s) => (
          <div key={s.id} className="h-12 px-3 flex flex-col justify-center border-b border-l border-border min-w-0">
            <span className="font-medium text-[14px] truncate">{s.display_name}</span>
            <span className="text-[12px] text-muted-foreground truncate">
              {(d.windows.get(s.id) ?? []).length ? (d.windows.get(s.id) ?? []).map(([a, b]) => `${hm(a)}–${hm(b)}`).join("、") : "今天未排班"}
            </span>
          </div>
        ))}
        {/* 時間軸 */}
        <div className="sticky left-0 z-10 bg-surface relative" style={{ height }}>
          {hours.map((m) => (
            <span key={m} className="absolute right-2 -translate-y-1/2 text-[11px] text-muted-foreground tabular-nums" style={{ top: y(m) }}>{m < hi ? hm(m) : ""}</span>
          ))}
        </div>
        {d.staff.map((s) => {
          const wins = d.windows.get(s.id) ?? [];
          const appts = d.appts.filter((a) => a.staff_id === s.id);
          return (
            <div key={s.id} className="relative border-l border-border bg-muted/60" style={{ height }}>
              {/* 上班時段（白底） */}
              {wins.map(([a, b]) => <div key={a} className="absolute inset-x-0 bg-surface" style={{ top: y(a), height: y(b) - y(a) }} />)}
              {/* 整點線 */}
              {hours.map((m) => <div key={m} className="absolute inset-x-0 border-t border-hairline" style={{ top: y(m) }} />)}
              {/* 休假／休息 */}
              {(d.offs.get(s.id) ?? []).map((o) => (
                <div key={o.start} className="absolute inset-x-1 rounded-[8px] border border-dashed border-border-strong text-[11px] text-muted-foreground px-2 py-1 bg-[repeating-linear-gradient(45deg,transparent,transparent_6px,var(--color-hairline)_6px,var(--color-hairline)_7px)]"
                  style={{ top: y(o.start), height: Math.max(18, y(o.end) - y(o.start)) }}>{o.note || "休息"}</div>
              ))}
              {appts.map((a) => {
                const s0 = minuteOfDay(a.starts_at), e0 = minuteOfDay(a.ends_at) || 1440, b0 = minuteOfDay(a.block_end) || 1440;
                const off = a.status === "cancelled" || a.status === "no_show";
                const done = a.status === "done";
                return (
                  <div key={a.id}>
                    {b0 > e0 ? <div className="absolute inset-x-1 rounded-b-[8px] bg-hover text-[10px] text-muted-foreground px-2 overflow-hidden" style={{ top: y(e0), height: y(b0) - y(e0) }}>整理</div> : null}
                    <Link href={hrefFor(a)} scroll={false}
                      className={cn("absolute inset-x-1 rounded-[10px] px-2.5 py-1.5 overflow-hidden text-[12px] leading-tight flex flex-col gap-0.5 state-transition focus-ring",
                        a.status === "pending" ? "border border-dashed border-warn bg-warn-bg text-foreground" : off ? "border border-border bg-surface text-muted-foreground line-through"
                          : done ? "border border-border bg-muted text-subtle-foreground hover:bg-hover" : "bg-foreground text-on-foreground hover:opacity-90",
                        selected === a.id && "ring-2 ring-offset-2 ring-foreground ring-offset-surface")}
                      style={{ top: y(s0), height: Math.max(26, y(e0) - y(s0) - 2) }}>
                      <span className="font-semibold truncate">{a.customer?.name ?? "顧客"}{a.status === "pending" ? "・待確認" : ""}</span>
                      <span className="truncate opacity-80">{formatTime(a.starts_at)}–{formatTime(a.ends_at)}</span>
                      <span className="truncate opacity-80">{serviceText(a)}</span>
                    </Link>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** 預約明細（電腦版右側、手機版獨立頁共用）。報到、結帳是 B3，現在不顯示按鈕。 */
export function ApptDetail({ a, slug, staffName, linkLabel, canAll, events }: {
  a: Appt; slug: string; staffName: string; linkLabel?: string | null; canAll: boolean;
  events?: { kind: string; summary: string; created_at: string }[];
}) {
  const base = `/app/${slug}/booking`;
  const changeable = a.status === "pending" || a.status === "booked";
  const past = new Date(a.starts_at).getTime() <= nowMs();
  const row = (k: string, v: React.ReactNode) => (
    <div className="flex justify-between gap-4 py-2 border-b border-hairline last:border-b-0 text-[14px]"><span className="text-muted-foreground shrink-0">{k}</span><span className="text-right min-w-0">{v}</span></div>
  );
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="text-[12px] text-muted-foreground">預約 {a.code}</span>
          <span className="text-[18px] font-semibold truncate">{a.customer?.name ?? "顧客"}</span>
          {a.customer?.phone ? <a href={`tel:${a.customer.phone}`} className="text-[14px] underline underline-offset-4 w-fit">{a.customer.phone}</a> : null}
        </div>
        <Status kind={STATUS_TONE[a.status] ?? "muted"}>{STATUS_LABEL[a.status] ?? a.status}</Status>
      </div>
      {a.customer_match === "phone" ? <p className="m-0 text-[13px] text-warn">依電話對應到既有顧客，請核對是不是同一位。</p> : null}
      <div>
        {row("時間", `${new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", weekday: "short" }).format(new Date(a.starts_at))} ${formatTime(a.starts_at)}–${formatTime(a.ends_at)}`)}
        {row("服務", <>{serviceText(a)}<span className="text-muted-foreground">（{durationText(apptMinutes(a))}）</span></>)}
        {row("服務人員", staffName)}
        {a.amount !== null ? row("預估金額", formatMoney(a.amount)) : null}
        {row("來源", linkLabel ? `${sourceLabel(a.source_channel)}・${linkLabel}` : sourceLabel(a.source_channel))}
        {a.note ? row("備註", <span className="whitespace-pre-wrap">{a.note}</span>) : null}
      </div>
      {changeable ? (
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
            {a.status === "pending" && canAll ? <ActionForm action={setBookingStatus} hidden={{ slug, id: a.id, status: "booked" }} submit="確認預約" kind="primary" /> : null}
            <Link href={`${base}/${a.id}/move`} className="inline-flex items-center h-12 md:h-10 px-4 rounded-[12px] border border-border bg-surface text-[15px] font-semibold hover:bg-hover">改期</Link>
            {past ? <ActionForm action={setBookingStatus} hidden={{ slug, id: a.id, status: "no_show" }} submit="標記未到" kind="secondary" /> : null}
          </div>
          <details className="group">
            <summary className="cursor-pointer text-[14px] text-danger w-fit list-none [&::-webkit-details-marker]:hidden underline underline-offset-4">取消這筆預約</summary>
            <div className="mt-2">
              <ActionForm action={setBookingStatus} hidden={{ slug, id: a.id, status: "cancelled" }} submit="確定取消" kind="danger" inline>
                <Input name="reason" placeholder="原因（選填），例如：顧客臨時有事" aria-label="取消原因" className="md:w-64" />
              </ActionForm>
            </div>
          </details>
        </div>
      ) : null}
      {events?.length ? (
        <div className="flex flex-col gap-1.5">
          <span className="text-[13px] font-semibold">紀錄</span>
          <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
            {events.map((e, i) => (
              <li key={i} className="text-[13px] text-subtle-foreground"><span className="text-muted-foreground tabular-nums">{new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(e.created_at))}</span>　{e.summary}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}
