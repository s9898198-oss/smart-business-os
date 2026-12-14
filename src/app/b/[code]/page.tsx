import Link from "next/link";
import type { Metadata } from "next";
import { createClient } from "@/lib/supabase/server";
import { Input } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/pricing";
import { cn } from "@/lib/cn";
import { formatTime, todayTaipei } from "@/components/ui/misc";
import { addDays, durationText, isDay, shortDay, weekdayOf, WEEKDAYS } from "@/lib/booking";
import { IdemField } from "@/app/app/[slug]/booking/client";
import { publicBook } from "../actions";

export const metadata: Metadata = { title: "線上預約", robots: { index: false, follow: false } };

type Info = {
  tenant: { name: string; address: string; rules: string };
  settings: { max_days_ahead: number; min_notice_min: number; change_cutoff_hours: number; requires_confirm: boolean };
  link: { channel: string; content_title: string; service_ids: string[]; staff_id: string | null };
  services: { id: string; name: string; category: string; description: string; duration_min: number; price: number; is_addon: boolean }[];
  staff: { id: string; name: string; title: string }[];
};
type Slot = { staff_id: string; staff_name: string; starts_at: string; ends_at: string };

/**
 * 顧客線上預約：選服務 → 選人（可不指定）→ 選日期時間 → 留稱呼電話 → 確認。
 * 每一步都放在網址參數，上一頁不會掉資料；開頁不保留名額，送出時伺服器重新檢查。
 * 從作品連結進來（例：IG 短影音）會先幫顧客選好同款服務，可以改選。
 */
export default async function PublicBooking({ params, searchParams }: {
  params: Promise<{ code: string }>;
  searchParams: Promise<{ s?: string; st?: string; d?: string; t?: string }>;
}) {
  const [{ code }, sp] = await Promise.all([params, searchParams]);
  const db = await createClient();
  const first = !sp.s && !sp.d && !sp.t && !sp.st;
  const { data } = /^[a-z0-9]{6,32}$/i.test(code) ? await db.rpc("public_booking_info", { p_code: code, p_count: first }) : { data: null };
  const info = data as Info | null;
  if (!info) {
    return (
      <div className="flex flex-col gap-2 pt-16 text-center">
        <h1 className="m-0 text-[22px] font-semibold">目前無法線上預約</h1>
        <p className="m-0 text-[14px] text-subtle-foreground">這個預約連結已經失效，或店家暫停線上預約。請直接聯絡店家。</p>
      </div>
    );
  }
  const base = `/b/${code}`;
  const today = todayTaipei();
  const maxDay = addDays(today, info.settings.max_days_ahead);
  const linkServices = info.link.service_ids.filter((id) => info.services.some((s) => s.id === id));
  const picked = (sp.s !== undefined ? sp.s.split(",") : linkServices).filter((id) => info.services.some((s) => s.id === id));
  const preset = sp.s === undefined && linkServices.length > 0;
  const chosen = info.services.filter((s) => picked.includes(s.id));
  const hasMain = chosen.some((s) => !s.is_addon);
  const staffPick = sp.st !== undefined ? sp.st : info.link.staff_id ?? "";
  const st = info.staff.some((s) => s.id === staffPick) ? staffPick : "";
  const day = isDay(sp.d) && sp.d >= today && sp.d <= maxDay ? sp.d : today;
  const totalMin = chosen.reduce((n, s) => n + s.duration_min, 0);
  const total = chosen.reduce((n, s) => n + s.price, 0);
  let slots: Slot[] = [];
  if (hasMain) {
    const { data: rows } = await db.rpc("public_booking_slots", { p_code: code, p_day: day, p_services: picked, p_staff: st || null });
    slots = (rows ?? []) as Slot[];
  }
  // 不指定人：同一個時間只顯示一次（送出時伺服器挑第一位有空的人）
  const times = st ? slots : slots.filter((x, i) => slots.findIndex((y) => y.starts_at === x.starts_at) === i);
  const chosenSlot = sp.t ? times.find((x) => x.starts_at === sp.t) ?? null : null;
  const href = (o: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const m: Record<string, string | null> = { s: picked.join(","), st: st || null, d: day === today ? null : day, ...o };
    for (const [k, v] of Object.entries(m)) if (v !== null && v !== undefined && (v !== "" || k === "s")) p.set(k, v);
    return `${base}?${p.toString()}`;
  };
  const toggle = (id: string) => {
    const s = info.services.find((x) => x.id === id)!;
    let next = picked.includes(id) ? picked.filter((x) => x !== id) : [...picked, id];
    if (!s.is_addon && !picked.includes(id)) next = next.filter((x) => info.services.find((y) => y.id === x)?.is_addon || x === id); // 主服務一次選一項
    return href({ s: next.join(","), t: null });
  };
  const mains = info.services.filter((s) => !s.is_addon), addons = info.services.filter((s) => s.is_addon);
  const days = Array.from({ length: Math.min(14, info.settings.max_days_ahead + 1) }, (_, i) => addDays(today, i));
  const step = (n: number, title: string, done?: React.ReactNode) => (
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="m-0 text-[15px] font-semibold"><span className="text-muted-foreground tabular-nums mr-1.5">{n}</span>{title}</h2>
      {done ? <span className="text-[13px] text-muted-foreground truncate">{done}</span> : null}
    </div>
  );
  const card = "rounded-[16px] border border-border bg-surface";

  return (
    <>
      <header className="flex flex-col gap-1 pt-2 pr-10">
        <span className="text-[12px] text-muted-foreground">線上預約</span>
        <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em]">{info.tenant.name}</h1>
        {info.tenant.address ? <p className="m-0 text-[13px] text-subtle-foreground">{info.tenant.address}</p> : null}
      </header>

      {/* 1. 服務 */}
      <section className="flex flex-col gap-2.5">
        {step(1, "選擇服務", chosen.length ? `${chosen.map((s) => s.name).join("＋")}・${durationText(totalMin)}` : undefined)}
        {preset ? <p className="m-0 text-[13px] text-subtle-foreground">已依你看到的作品{info.link.content_title ? `「${info.link.content_title}」` : ""}選好服務，可以再改。</p> : null}
        {!info.services.length ? <p className="m-0 text-[14px] text-muted-foreground">店家目前沒有開放線上預約的服務。</p> : null}
        <ul className="m-0 p-0 list-none flex flex-col gap-2">
          {mains.map((s) => {
            const on = picked.includes(s.id);
            return (
              <li key={s.id}>
                <Link href={toggle(s.id)} scroll={false} aria-pressed={on} className={cn(card, "flex items-start justify-between gap-3 px-4 py-3.5 state-transition", on ? "border-foreground ring-1 ring-foreground" : "hover:bg-hover")}>
                  <span className="flex flex-col gap-0.5 min-w-0">
                    <span className="font-medium">{s.name}</span>
                    <span className="text-[13px] text-muted-foreground">{s.category ? `${s.category}・` : ""}{durationText(s.duration_min)}</span>
                    {s.description ? <span className="text-[13px] text-subtle-foreground">{s.description}</span> : null}
                  </span>
                  <span className="font-semibold tabular-nums shrink-0">{formatMoney(s.price)}</span>
                </Link>
              </li>
            );
          })}
        </ul>
        {addons.length && hasMain ? (
          <>
            <span className="text-[13px] text-muted-foreground mt-1">加購</span>
            <ul className="m-0 p-0 list-none flex flex-col gap-2">
              {addons.map((s) => {
                const on = picked.includes(s.id);
                return (
                  <li key={s.id}>
                    <Link href={toggle(s.id)} scroll={false} aria-pressed={on} className={cn(card, "flex items-center justify-between gap-3 px-4 py-3 border-dashed state-transition", on ? "border-solid border-foreground ring-1 ring-foreground" : "hover:bg-hover")}>
                      <span className="flex flex-col min-w-0"><span className="font-medium">＋{s.name}</span><span className="text-[13px] text-muted-foreground">多 {durationText(s.duration_min)}</span></span>
                      <span className="font-semibold tabular-nums shrink-0">＋{formatMoney(s.price)}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </>
        ) : null}
      </section>

      {/* 2. 服務人員 */}
      {hasMain && info.staff.length > 1 ? (
        <section className="flex flex-col gap-2.5">
          {step(2, "服務人員")}
          <div className="flex gap-2 overflow-x-auto pb-1 -mx-4 px-4">
            {[{ id: "", name: "不指定", title: "最快可約" }, ...info.staff].map((s) => (
              <Link key={s.id || "any"} href={href({ st: s.id, t: null })} scroll={false} aria-pressed={st === s.id}
                className={cn("shrink-0 flex flex-col items-center justify-center min-w-[5.5rem] h-16 px-3 rounded-[14px] border text-[14px] state-transition", st === s.id ? "bg-foreground text-on-foreground border-foreground" : "border-border bg-surface hover:bg-hover")}>
                <span className="font-medium">{s.name}</span>{s.title ? <span className="text-[11px] opacity-70">{s.title}</span> : null}
              </Link>
            ))}
          </div>
        </section>
      ) : null}

      {/* 3. 日期與時間 */}
      {hasMain ? (
        <section className="flex flex-col gap-2.5">
          {step(info.staff.length > 1 ? 3 : 2, "日期與時間", shortDay(day))}
          <div className="flex gap-1.5 overflow-x-auto pb-1 -mx-4 px-4">
            {days.map((x) => (
              <Link key={x} href={href({ d: x === today ? null : x, t: null })} scroll={false} aria-current={x === day ? "date" : undefined}
                className={cn("shrink-0 flex flex-col items-center w-14 py-2 rounded-[14px] border text-[12px] state-transition", x === day ? "bg-foreground text-on-foreground border-foreground" : "border-border bg-surface hover:bg-hover")}>
                <span className={x === day ? "opacity-80" : "text-muted-foreground"}>{x === today ? "今天" : WEEKDAYS[weekdayOf(x)].slice(1)}</span>
                <span className="text-[17px] font-semibold tabular-nums">{Number(x.slice(8))}</span>
              </Link>
            ))}
          </div>
          {times.length ? (
            <div className="grid grid-cols-4 gap-2">
              {times.map((x) => (
                <Link key={x.starts_at} href={`${href({ t: x.starts_at })}#confirm`} aria-pressed={chosenSlot?.starts_at === x.starts_at}
                  className={cn("h-11 flex items-center justify-center rounded-[12px] border text-[15px] tabular-nums state-transition", chosenSlot?.starts_at === x.starts_at ? "bg-foreground text-on-foreground border-foreground" : "border-border bg-surface hover:bg-hover")}>
                  {formatTime(x.starts_at)}
                </Link>
              ))}
            </div>
          ) : (
            <p className="m-0 rounded-[14px] bg-muted px-4 py-3 text-[14px] text-subtle-foreground">這天已經約滿或沒有營業，請換一天{info.staff.length > 1 && st ? "，或改成「不指定」服務人員" : ""}。</p>
          )}
        </section>
      ) : null}

      {/* 4. 聯絡資料與確認 */}
      {chosenSlot ? (
        <section className="flex flex-col gap-2.5 scroll-mt-4" id="confirm">
          {step(info.staff.length > 1 ? 4 : 3, "確認預約")}
          <div className={cn(card, "px-4 py-3.5 flex flex-col gap-1.5 text-[14px]")}>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">時間</span><span className="font-medium">{shortDay(day)} {formatTime(chosenSlot.starts_at)}–{formatTime(chosenSlot.ends_at)}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">服務</span><span className="text-right">{chosen.map((s) => (s.is_addon ? `＋${s.name}` : s.name)).join("")}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">服務人員</span><span>{st ? chosenSlot.staff_name : "不指定（由店家安排）"}</span></div>
            <div className="flex justify-between gap-3"><span className="text-muted-foreground">預估金額</span><span className="font-semibold tabular-nums">{formatMoney(total)}</span></div>
            <p className="m-0 mt-1 text-[12px] text-muted-foreground">本頁為送出前摘要，尚未完成預約。{info.settings.requires_confirm ? "送出後需要店家確認才算成立。" : ""}實際金額以店內為準。</p>
          </div>
          <div className={cn(card, "p-4")}>
            <ActionForm action={publicBook} hidden={{ code, services: picked.join(","), staff: st, start: chosenSlot.starts_at }} submit="確認送出預約" kind="primary">
              <IdemField />
              <L label="怎麼稱呼你"><Input name="name" maxLength={40} required autoComplete="name" placeholder="例如：林小姐" /></L>
              <L label="手機" hint="店家聯絡與查詢預約用，不會公開"><Input name="phone" type="tel" inputMode="tel" maxLength={20} required autoComplete="tel" placeholder="0912345678" /></L>
              <L label="Email（選填）" hint="填了會寄預約確認與改期連結"><Input name="email" type="email" maxLength={120} autoComplete="email" /></L>
              <L label="想告訴店家的事（選填）"><Textarea name="note" maxLength={500} placeholder="例如：指甲偏短、想做裸色" /></L>
            </ActionForm>
          </div>
        </section>
      ) : null}

      {info.tenant.rules ? (
        <section className="flex flex-col gap-1.5">
          <h2 className="m-0 text-[13px] font-semibold">預約須知</h2>
          <p className="m-0 text-[13px] text-subtle-foreground whitespace-pre-wrap">{info.tenant.rules}</p>
        </section>
      ) : null}
      <p className="m-0 text-[12px] text-muted-foreground">開始前 {info.settings.change_cutoff_hours} 小時以前可以線上改期或取消。</p>
    </>
  );
}
