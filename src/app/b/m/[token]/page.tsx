import Link from "next/link";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { ActionForm } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/pricing";
import { cn } from "@/lib/cn";
import { Notice, formatTime, todayTaipei, dayKey } from "@/components/ui/misc";
import { STATUS_LABEL, addDays, durationText, isDay, shortDay, weekdayOf, WEEKDAYS } from "@/lib/booking";
import { publicCancel, publicReschedule } from "../../actions";

export const metadata: Metadata = { title: "我的預約", robots: { index: false, follow: false }, referrer: "no-referrer" };

type Appt = {
  code: string; status: string; starts_at: string; ends_at: string; total: number; staff_name: string; tenant_name: string; address: string; rules: string;
  can_change: boolean; change_cutoff_hours: number; contact_phone: string; link_code: string | null;
  items: { name: string; duration_min: number; price: number; is_addon: boolean }[];
};

/**
 * 顧客查詢／改期／取消自己的預約。網址裡的權杖只有這位顧客拿得到（資料庫只存雜湊），
 * 不需要登入。超過改期期限就只顯示聯絡店家。
 */
export default async function ManageBooking({ params, searchParams }: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ new?: string; moved?: string; cancelled?: string; move?: string; d?: string }>;
}) {
  const [{ token }, sp] = await Promise.all([params, searchParams]);
  const db = await createClient();
  const ok = /^[0-9a-f]{48}$/.test(token);
  const { data } = ok ? await db.rpc("public_appointment", { p_token: token }) : { data: null };
  const a = data as Appt | null;
  if (!a) {
    return (
      <div className="flex flex-col gap-2 pt-16 text-center">
        <h1 className="m-0 text-[22px] font-semibold">找不到這筆預約</h1>
        <p className="m-0 text-[14px] text-subtle-foreground">連結可能不完整或已經更新。請使用最新一封通知裡的連結，或直接聯絡店家。</p>
      </div>
    );
  }
  const base = `/b/m/${token}`;
  const today = todayTaipei();
  const moving = sp.move === "1" && a.can_change;
  const day = isDay(sp.d) && sp.d >= today ? sp.d : dayKey(a.starts_at) >= today ? dayKey(a.starts_at) : today;
  let slots: { staff_id: string; staff_name: string; starts_at: string }[] = [];
  if (moving) {
    const { data: rows } = await db.rpc("public_manage_slots", { p_token: token, p_day: day, p_staff: null });
    slots = (rows ?? []) as typeof slots;
  }
  const mins = Math.round((new Date(a.ends_at).getTime() - new Date(a.starts_at).getTime()) / 60000);
  const cancelled = a.status === "cancelled";
  const live = a.status === "pending" || a.status === "booked";
  const card = "rounded-[16px] border border-border bg-surface";
  const days = Array.from({ length: 14 }, (_, i) => addDays(today, i));

  return (
    <>
      <header className="flex flex-col gap-1 pt-2 pr-10">
        <span className="text-[12px] text-muted-foreground">我的預約・{a.code}</span>
        <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em]">{a.tenant_name}</h1>
      </header>
      {/* 提示以「目前狀態」為準：已取消就只顯示取消結果，不再出現預約成功或改期成功（網址上留著舊參數、重新整理也一樣） */}
      {cancelled ? (
        sp.cancelled ? <Notice kind="ok">已取消預約，原本的時段已釋出。</Notice> : <Notice kind="info">這筆預約已取消。</Notice>
      ) : live ? (
        <>
          {sp.new && !sp.moved ? <Notice kind="ok">{a.status === "pending" ? "已送出預約，店家確認後才算成立。" : "預約成功！"}請把這一頁加入書籤，之後可以在這裡查詢、改期或取消。</Notice> : null}
          {sp.moved ? <Notice kind="ok">已改好時間，原本的時段已釋出。</Notice> : null}
        </>
      ) : null}

      <div className={cn(card, "px-4 py-4 flex flex-col gap-2 text-[14px]", cancelled && "opacity-70")}>
        <div className="flex items-center justify-between gap-3">
          <span className={cn("text-[20px] font-semibold", cancelled && "line-through")}>{shortDay(dayKey(a.starts_at))} {formatTime(a.starts_at)}</span>
          <span className={cn("text-[13px] font-medium", a.status === "pending" ? "text-warn" : cancelled ? "text-muted-foreground" : "text-ok")}>{STATUS_LABEL[a.status] ?? a.status}</span>
        </div>
        <div className="flex justify-between gap-3"><span className="text-muted-foreground">服務</span><span className="text-right">{a.items.map((i) => (i.is_addon ? `＋${i.name}` : i.name)).join("")}（{durationText(mins)}）</span></div>
        <div className="flex justify-between gap-3"><span className="text-muted-foreground">服務人員</span><span>{a.staff_name}</span></div>
        <div className="flex justify-between gap-3"><span className="text-muted-foreground">預估金額</span><span className="tabular-nums">{formatMoney(a.total)}</span></div>
        {a.address ? <div className="flex justify-between gap-3"><span className="text-muted-foreground">地址</span><span className="text-right">{a.address}</span></div> : null}
      </div>

      {a.can_change && !moving ? (
        <div className="flex flex-col gap-3">
          <Link href={`${base}?move=1`} className="h-12 flex items-center justify-center rounded-[12px] bg-foreground text-on-foreground text-[15px] font-semibold">改期</Link>
          <details className={cn(card, "px-4 py-3")}>
            <summary className="cursor-pointer text-[14px] text-danger list-none [&::-webkit-details-marker]:hidden">取消預約</summary>
            <div className="mt-3">
              <ActionForm action={publicCancel} hidden={{ token }} submit="確定取消" kind="danger">
                <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="sure" className="size-4" />我確定要取消這筆預約</label>
              </ActionForm>
            </div>
          </details>
        </div>
      ) : null}

      {moving ? (
        <section className="flex flex-col gap-2.5">
          <div className="flex items-baseline justify-between"><h2 className="m-0 text-[15px] font-semibold">改到哪一天</h2><Link href={base} className="text-[13px] underline underline-offset-4">不改了</Link></div>
          <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-4 px-4">
            {days.map((x) => (
              <Link key={x} href={`${base}?move=1&d=${x}`} scroll={false} aria-current={x === day ? "date" : undefined}
                className={cn("shrink-0 flex flex-col items-center w-14 py-2 rounded-[14px] border text-[12px]", x === day ? "bg-foreground text-on-foreground border-foreground" : "border-border bg-surface hover:bg-hover")}>
                <span className={x === day ? "opacity-80" : "text-muted-foreground"}>{x === today ? "今天" : WEEKDAYS[weekdayOf(x)].slice(1)}</span>
                <span className="text-[17px] font-semibold tabular-nums">{Number(x.slice(8))}</span>
              </Link>
            ))}
          </div>
          {slots.length ? (
            <div className="flex flex-col gap-2">
              <p className="m-0 text-[13px] text-subtle-foreground">點時間就會改好；新時間成功後才釋出原本的時段。</p>
              <div className="flex flex-wrap gap-2">
                {slots.filter((x, i) => slots.findIndex((y) => y.starts_at === x.starts_at) === i).map((x) => (
                  <ActionForm key={x.starts_at} action={publicReschedule} hidden={{ token, start: x.starts_at, staff: slots.some((y) => y.starts_at === x.starts_at && y.staff_name === a.staff_name) ? slots.find((y) => y.starts_at === x.starts_at && y.staff_name === a.staff_name)!.staff_id : x.staff_id }} submit={formatTime(x.starts_at)} kind="secondary" />
                ))}
              </div>
            </div>
          ) : <p className="m-0 rounded-[14px] bg-muted px-4 py-3 text-[14px] text-subtle-foreground">這天沒有可以改的時間，請換一天。</p>}
        </section>
      ) : null}

      {!a.can_change && !cancelled ? (
        <p className="m-0 text-[14px] text-subtle-foreground">已經超過線上改期／取消的期限（開始前 {a.change_cutoff_hours} 小時）。{a.contact_phone ? <>需要變更請直接聯絡店家：<a href={`tel:${a.contact_phone}`} className="underline underline-offset-4">{a.contact_phone}</a></> : "需要變更請直接聯絡店家。"}</p>
      ) : null}
      {cancelled && a.link_code ? <Link href={`/b/${a.link_code}`} className="text-[14px] underline underline-offset-4">重新預約</Link> : null}
      {a.rules ? <section className="flex flex-col gap-1.5"><h2 className="m-0 text-[13px] font-semibold">預約須知</h2><p className="m-0 text-[13px] text-subtle-foreground whitespace-pre-wrap">{a.rules}</p></section> : null}
    </>
  );
}
