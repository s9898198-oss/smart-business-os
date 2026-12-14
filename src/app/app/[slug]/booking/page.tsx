import Link from "next/link";
import { ChevronLeft, ChevronRight, Plus } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, StatStrip, todayTaipei } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import { addDays, bookingRole, nowMs, freeGaps, hm, isDay, minuteOfDay, shortDay, weekdayOf, WEEKDAYS, durationText } from "@/lib/booking";
import { dayRange, loadAmounts, loadDay, mapAppts } from "./data";
import { ApptDetail, ApptRow, DayGrid } from "./ui";
import { SearchBox, ViewToggle } from "./client";
import { getPreference } from "@/lib/preferences";

export const metadata = { title: "預約" };

export default async function BookingPage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ d?: string; view?: string; a?: string; q?: string; matched?: string }>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader title="預約" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const role = bookingRole(ctx);
  const setup = ctx.permissions.has("booking.setup");
  const db = await createClient();
  const today = todayTaipei();
  const day = isDay(sp.d) ? sp.d : today;
  // 網址有指定就照網址；沒有就用帳號上記的偏好（F2：換裝置也記得，取代原本只存在這台瀏覽器的設定）
  const view = sp.view === "list" ? "list" : sp.view === "cols" ? "cols" : null;
  const savedView = role !== "staff" ? await getPreference(ctx, "booking_view") : null;
  const shown = view ?? savedView;
  const title = role === "staff" ? "我的預約" : "預約總表";

  // 第一次使用：老闆／店長打開時，自動把自己加成第一位服務人員（一人工作室不用先建員工）
  if (setup) await db.rpc("ensure_booking_staff", { p_tenant: ctx.tenant.id });
  const [d, { count: serviceCount }] = await Promise.all([
    loadDay(ctx, day, { includeCancelled: true }),
    db.from("booking_services").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("status", "active"),
  ]);
  const staffName = new Map(d.staff.map((s) => [s.id, s.display_name]));
  const active = d.appts.filter((a) => a.status !== "cancelled" && a.status !== "no_show");
  const cancelled = d.appts.filter((a) => a.status === "cancelled");
  const pending = active.filter((a) => a.status === "pending");
  const gaps = d.staff.flatMap((s) => freeGaps(d.windows.get(s.id) ?? [], active.filter((a) => a.staff_id === s.id).map((a) => [minuteOfDay(a.starts_at), minuteOfDay(a.block_end) || 1440]), 60).map(([a, b]) => ({ s, a, b })));
  const nowMin = day === today ? minuteOfDay(new Date().toISOString()) : -1;
  // 今天：已經過去的時間不算空檔（從現在算起，對齊 15 分）
  const visibleGaps = gaps.map((g) => ({ ...g, a: Math.max(g.a, Math.ceil(nowMin / 15) * 15) })).filter((g) => g.b - g.a >= 60);

  const q = (sp.q ?? "").trim().slice(0, 40);
  let found: ReturnType<typeof mapAppts> = [];
  if (q) {
    const like = `%${q.replace(/[\\%_,()]/g, " ")}%`;
    const { data } = await db.from("appointments")
      .select("id, code, staff_id, customer_id, starts_at, ends_at, block_end, status, note, source_channel, source_link_id, created_by_type, customer_match, customers!inner(name, phone), appointment_items(name, duration_min, is_addon, sort_order)")
      .eq("tenant_id", ctx.tenant.id).gte("starts_at", new Date(nowMs() - 90 * 86400000).toISOString())
      .or(`name.ilike.${like},phone.ilike.${like}`, { referencedTable: "customers" }).order("starts_at", { ascending: false }).limit(30);
    found = mapAppts(data, await loadAmounts(ctx, (data ?? []).map((x) => x.id as string)));
  }

  const qs = (o: Record<string, string | null | undefined>) => {
    const p = new URLSearchParams();
    const merged = { d: day === today ? null : day, view, ...o };
    for (const [k, v] of Object.entries(merged)) if (v) p.set(k, v);
    const s = p.toString();
    return s ? `${base}?${s}` : base;
  };
  const selected = sp.a ? d.appts.find((a) => a.id === sp.a) ?? found.find((a) => a.id === sp.a) ?? null : null;
  let events: { kind: string; summary: string; created_at: string }[] = [];
  let linkLabel: string | null = null;
  if (selected) {
    const [{ data: ev }, link] = await Promise.all([
      db.from("appointment_events").select("kind, summary, created_at").eq("appointment_id", selected.id).order("id", { ascending: false }).limit(20),
      selected.source_link_id ? db.from("booking_links").select("label").eq("id", selected.source_link_id).maybeSingle() : null,
    ]);
    events = ev ?? [];
    linkLabel = link?.data?.label ?? null;
  }

  // 一週日期列（手機）：從這週一開始
  const monday = addDays(day, -((weekdayOf(day) + 6) % 7));
  const week = Array.from({ length: 7 }, (_, i) => addDays(monday, i));
  const needSetup = setup && (!serviceCount || d.staff.every((s) => !(d.windows.get(s.id) ?? []).length));

  const header = (
    <div className="px-5 md:px-0 flex flex-col gap-4">
      <PageHeader eyebrow={ctx.tenant.name} title={title}
        actions={<Link href={`${base}/new${day !== today ? `?d=${day}` : ""}`} className="hidden md:inline-flex items-center gap-1.5 h-10 px-4 rounded-[12px] bg-foreground text-on-foreground text-[14px] font-semibold hover:bg-primary-hover"><Plus size={16} aria-hidden="true" />新增預約</Link>} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Link href={qs({ d: addDays(day, -1), a: null })} aria-label="前一天" className="size-10 inline-flex items-center justify-center rounded-full border border-border bg-surface hover:bg-hover"><ChevronLeft size={18} aria-hidden="true" /></Link>
          <span className="min-w-[8.5rem] text-center font-semibold">{day === today ? "今天・" : ""}{shortDay(day)}</span>
          <Link href={qs({ d: addDays(day, 1), a: null })} aria-label="後一天" className="size-10 inline-flex items-center justify-center rounded-full border border-border bg-surface hover:bg-hover"><ChevronRight size={18} aria-hidden="true" /></Link>
          {day !== today ? <Link href={qs({ d: null, a: null })} className="text-[13px] underline underline-offset-4 ml-1">回今天</Link> : null}
        </div>
        <div className="hidden md:flex items-center gap-3">
          <SearchBox action={base} defaultValue={q} hidden={day !== today ? { d: day } : {}} />
          {role !== "staff" ? <ViewToggle slug={slug} legacyKey={`bos:booking-view:${slug}:${ctx.user.id}`} current={shown} saved={savedView} hrefs={{ cols: qs({ view: "cols", a: sp.a }), list: qs({ view: "list", a: sp.a }) }} /> : null}
        </div>
      </div>
    </div>
  );

  return (
    <>
      {header}
      {sp.matched ? <div className="px-5 md:px-0"><Notice kind="warn">這支電話已經有顧客資料，預約已接到原本的顧客檔，請核對是不是同一位。</Notice></div> : null}
      {needSetup ? (
        <Panel className="px-5 py-4 md:px-6 flex flex-col gap-2">
          <p className="m-0 font-medium">開始接預約前，先設定兩件事</p>
          <ol className="m-0 pl-5 text-[14px] text-subtle-foreground flex flex-col gap-1">
            <li className={serviceCount ? "line-through" : ""}><Link href={`${base}/services`} className="underline underline-offset-4">服務項目</Link>：名稱、時間、整理時間、價格</li>
            <li><Link href={`${base}/staff`} className="underline underline-offset-4">人員與班表</Link>：誰在、每週幾點到幾點</li>
          </ol>
        </Panel>
      ) : null}

      {q ? (
        <Section title={`搜尋「${q}」`} aside={<Link href={qs({ q: null })} className="underline underline-offset-4">清除</Link>}>
          <Panel>
            {found.length ? <ul className="m-0 p-0 list-none">{found.map((a) => <li key={a.id} className="border-b border-border last:border-b-0"><ApptRow a={a} href={`${base}/${a.id}`} staffName={staffName.get(a.staff_id)} showStaff /></li>)}</ul>
              : <EmptyState title="找不到預約" body="用電話（可以只打後幾碼）或姓名再試一次。只搜尋最近 90 天以後的預約。" />}
          </Panel>
        </Section>
      ) : null}

      {/* 今天的狀況：員工只看自己；店長、老闆看全店 */}
      <StatStrip stats={[
        { label: role === "staff" ? "我的預約" : "預約", value: `${active.length} 筆` },
        { label: "待確認", value: pending.length, tone: "warn", note: pending.length ? "線上預約等你確認" : "沒有" },
        { label: "取消", value: cancelled.length, note: cancelled.length ? "時段已釋出" : "沒有" },
        { label: "空檔（1 小時以上）", value: visibleGaps.length, note: visibleGaps.length ? visibleGaps.slice(0, 2).map((g) => `${g.s.display_name} ${hm(g.a)}`).join("、") : "沒有" },
      ]} />

      {/* 手機：一週日期列＋清單 */}
      <div className="md:hidden flex flex-col gap-3">
        <div className="grid grid-cols-7 gap-1 px-3">
          {week.map((w) => (
            <Link key={w} href={qs({ d: w === today ? null : w, a: null })} aria-current={w === day ? "date" : undefined}
              className={cn("flex flex-col items-center gap-0.5 py-2 rounded-[12px] text-[12px]", w === day ? "bg-foreground text-on-foreground" : "hover:bg-hover", w === today && w !== day && "font-semibold")}>
              <span className={w === day ? "opacity-80" : "text-muted-foreground"}>{WEEKDAYS[weekdayOf(w)].slice(1)}</span>
              <span className="text-[16px] font-semibold tabular-nums">{Number(w.slice(8))}</span>
            </Link>
          ))}
        </div>
        <Panel>
          {d.appts.length ? (
            <ul className="m-0 p-0 list-none">{d.appts.map((a) => <li key={a.id} className="border-b border-border last:border-b-0"><ApptRow a={a} href={`${base}/${a.id}`} staffName={staffName.get(a.staff_id)} showStaff={role !== "staff"} /></li>)}</ul>
          ) : <EmptyState title="這天沒有預約" body={role === "staff" ? "被指派給你的預約會出現在這裡。" : "按下方「＋」新增預約。"} />}
        </Panel>
        {visibleGaps.length && role !== "staff" ? (
          <Section title="可以補的空檔">
            <Panel>
              <ul className="m-0 p-0 list-none">
                {visibleGaps.map((g) => (
                  <li key={`${g.s.id}-${g.a}`} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/new?d=${day}&st=${g.s.id}`} className="flex justify-between gap-3 px-5 py-3 hover:bg-hover">
                      <span>{g.s.display_name}・{hm(g.a)}–{hm(g.b)}</span><span className="text-[13px] text-muted-foreground">{durationText(g.b - g.a)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            </Panel>
          </Section>
        ) : null}
      </div>

      {/* 電腦：人員分欄（預設）或當日清單，右邊看明細 */}
      <div className="hidden md:flex gap-4 items-start">
        <Panel className="flex-1 min-w-0">
          {d.staff.length === 0 ? <EmptyState title="還沒有服務人員" body={setup ? "到「人員與班表」新增服務人員。" : "請老闆或店長把你加成服務人員。"} />
            : shown === "list" || role === "staff" && d.staff.length <= 1 && shown !== "cols" ? (
              d.appts.length ? <ul className="m-0 p-0 list-none">{d.appts.map((a) => <li key={a.id} className={cn("border-b border-border last:border-b-0", sp.a === a.id && "bg-hover")}><ApptRow a={a} href={qs({ a: a.id })} staffName={staffName.get(a.staff_id)} showStaff={role !== "staff"} /></li>)}</ul>
                : <EmptyState title="這天沒有預約" body="按右上角「新增預約」。" />
            ) : <DayGrid d={d} range={dayRange(d)} hrefFor={(a) => qs({ a: a.id })} selected={sp.a} />}
        </Panel>
        <aside className="w-[340px] shrink-0 sticky top-4">
          <Panel className="p-5">
            {selected ? (
              <ApptDetail a={selected} slug={slug} staffName={staffName.get(selected.staff_id) ?? ""} linkLabel={linkLabel} canAll={ctx.permissions.has("booking.all")} events={events} />
            ) : visibleGaps.length && role !== "staff" ? (
              <div className="flex flex-col gap-3">
                <span className="text-[14px] font-semibold">今天可以補的空檔</span>
                <ul className="m-0 p-0 list-none flex flex-col">
                  {visibleGaps.slice(0, 8).map((g) => (
                    <li key={`${g.s.id}-${g.a}`} className="border-b border-hairline last:border-b-0">
                      <Link href={`${base}/new?d=${day}&st=${g.s.id}`} className="flex justify-between gap-3 py-2.5 text-[14px] hover:underline underline-offset-4">
                        <span>{g.s.display_name}・{hm(g.a)}–{hm(g.b)}</span><span className="text-muted-foreground">{durationText(g.b - g.a)}</span>
                      </Link>
                    </li>
                  ))}
                </ul>
                <p className="m-0 text-[12px] text-muted-foreground">點空檔直接新增預約；實際能約的時間以送出時重新檢查為準。</p>
              </div>
            ) : <p className="m-0 text-[14px] text-muted-foreground">點一筆預約，在這裡看明細、改期或取消。</p>}
          </Panel>
        </aside>
      </div>
    </>
  );
}
