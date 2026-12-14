import Link from "next/link";
import { Fragment } from "react";
import { Plus } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import type { TenantContext } from "@/lib/tenant";
import { EmptyState, Panel, Section, StatStrip, formatTime, todayTaipei, dayKey } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import { formatMoney } from "@/lib/pricing";
import { resolveSiteUrl } from "@/lib/site-url";
import { addDays, bookingRole, canUseBookingPage, durationText, freeGaps, hm, homeLabel, minuteOfDay, nowMs, shortDay, sourceLabel, taipeiAt, type BookingRole } from "@/lib/booking";
import type { HomeCard, HomeView } from "@/lib/industry/config";
import type { RoleLayout } from "@/lib/industry/layout";
import { loadDay, type Appt } from "./booking/data";
import { ApptRow, serviceText } from "./booking/ui";
import { CopyButton } from "./booking/client";

/**
 * 美業四種預設首頁（交接文件「四種角色」），F2 起拆成卡片，哪個角色看哪些卡片、什麼順序由產業設定檔決定（industry/layout.ts）：
 *   員工＝我的今日：quick、next（下一位顧客、上次紀錄）、today_list（今日行程，只看指派給自己的）
 *   店長／櫃台＝門店今日：quick、todo（待確認、取消留下的空檔）、stats、today_list（全店今日預約）
 *   老闆＝經營總覽：quick、owner_kpi、todo、sources（本月預約來源、新客）、share_link、today_list；下面接原本的本月經營數字
 *   一人工作室＝今天的工作：quick、next、todo、today_list、sources、share_link
 * 「我的工作」（老闆、店長自己也接客時可切換）：用員工的卡片，只看綁定自己的服務人員。
 * 每張卡片自己檢查角色與權限（例：來源統計只給老闆），設定檔放錯位置也不會多看到資料。能看到什麼仍由資料權限決定。
 * 還沒做好的階段（報到、結帳、收款）不放按鈕。
 */
export async function BeautyHome({ ctx, slug, solo, layout, mine = false }: { ctx: TenantContext; slug: string; solo: boolean; layout: RoleLayout; mine?: boolean }) {
  const realRole: BookingRole = bookingRole(ctx);
  // 「我的工作」：卡片和文字都照員工的（我的行程、只看自己的），連結名稱仍照實際角色（預約總表看得到全店）
  const role: BookingRole = mine ? "staff" : realRole;
  const view: HomeView = role === "staff" ? "staff" : solo ? "solo" : role;
  const cards = layout.cards[view];
  const want = (c: HomeCard) => cards.includes(c);
  const db = await createClient();
  const today = todayTaipei();
  const base = `/app/${slug}/booking`;
  const day = await loadDay(ctx, today, { includeCancelled: true });
  const d = mine ? { ...day, staff: day.staff.filter((s) => day.mine.includes(s.id)), appts: day.appts.filter((a) => day.mine.includes(a.staff_id)) } : day;
  const now = nowMs();
  const nowMin = minuteOfDay(new Date().toISOString());
  const staffName = new Map(d.staff.map((s) => [s.id, s.display_name]));
  const active = d.appts.filter((a) => a.status !== "cancelled" && a.status !== "no_show");
  const next = active.find((a) => new Date(a.ends_at).getTime() > now) ?? null;
  const pendingAll = await db.from("appointments").select("id, code, starts_at, customers(name)").eq("tenant_id", ctx.tenant.id).eq("status", "pending").gte("starts_at", new Date().toISOString()).order("starts_at").limit(10);
  const pending = (pendingAll.data ?? []) as unknown as { id: string; code: string; starts_at: string; customers: { name: string } | null }[];
  const cancelledToday = d.appts.filter((a) => a.status === "cancelled" && new Date(a.block_end).getTime() > now);
  const gaps = d.staff.flatMap((s) => freeGaps(d.windows.get(s.id) ?? [], active.filter((a) => a.staff_id === s.id).map((a) => [minuteOfDay(a.starts_at), minuteOfDay(a.block_end) || 1440]), 60)
    .filter(([, b]) => b > nowMin).map(([a, b]) => ({ s, a: Math.max(a, Math.ceil(nowMin / 15) * 15), b })).filter((g) => g.b - g.a >= 60));

  // 上次紀錄：下一位顧客的上一次預約（員工只查得到自己做過的）
  let last: { starts_at: string; items: string; note: string } | null = null;
  if (next && want("next")) {
    const { data } = await db.from("appointments").select("starts_at, note, appointment_items(name, is_addon, sort_order)")
      .eq("tenant_id", ctx.tenant.id).eq("customer_id", next.customer_id).lt("starts_at", taipeiAt(today, "00:00")).in("status", ["done", "booked", "checked_in", "in_service"])
      .order("starts_at", { ascending: false }).limit(1).maybeSingle();
    if (data) last = { starts_at: data.starts_at, note: data.note, items: (data.appointment_items ?? []).sort((x, y) => x.sort_order - y.sort_order).map((i) => (i.is_addon ? `＋${i.name}` : i.name)).join("") };
  }

  const nextCard = (
    <Panel className="p-5 md:p-6 flex flex-col gap-3">
      {next ? (
        <>
          <div className="flex items-start justify-between gap-3">
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className="text-[12px] text-muted-foreground">{new Date(next.starts_at).getTime() <= now ? "進行中" : "下一位"}・{formatTime(next.starts_at)}–{formatTime(next.ends_at)}{role !== "staff" || d.staff.length > 1 ? `・${staffName.get(next.staff_id) ?? ""}` : ""}</span>
              <span className="text-[22px] font-semibold tracking-[-0.02em] truncate">{next.customer?.name ?? "顧客"}</span>
              <span className="text-[14px] text-subtle-foreground">{serviceText(next)}{next.status === "pending" ? "・待確認" : ""}</span>
            </div>
            <span className="text-[28px] font-semibold tabular-nums tracking-[-0.03em]">{formatTime(next.starts_at)}</span>
          </div>
          <div className="rounded-[12px] bg-muted px-3.5 py-2.5 text-[13px]">
            <span className="font-medium">上次紀錄　</span>
            {last ? <span className="text-subtle-foreground">{shortDay(dayKey(last.starts_at))}・{last.items}{last.note ? `・${last.note}` : ""}</span> : <span className="text-subtle-foreground">第一次來，或沒有你能看的紀錄</span>}
          </div>
          {next.note ? <p className="m-0 text-[13px] text-subtle-foreground">備註：{next.note}</p> : null}
          <div className="flex gap-2">
            <Link href={`${base}/${next.id}`} className="inline-flex items-center h-11 md:h-10 px-4 rounded-[12px] bg-foreground text-on-foreground text-[14px] font-semibold hover:bg-primary-hover">查看預約</Link>
            {next.customer?.phone ? <a href={`tel:${next.customer.phone}`} className="inline-flex items-center h-11 md:h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">打電話</a> : null}
          </div>
        </>
      ) : <EmptyState title="今天沒有接下來的預約" body={role === "staff" ? "被指派給你的預約會出現在這裡。" : "可以把空檔分享給候補顧客，或按「新增預約」。"} />}
    </Panel>
  );

  const todayList = (
    <Section title={role === "staff" ? "今日行程" : "今日預約"} aside={<Link href={base} className="underline underline-offset-4">{realRole === "staff" ? "我的預約" : "預約總表"}</Link>}>
      <Panel>
        {d.appts.length ? <ul className="m-0 p-0 list-none">{d.appts.map((a: Appt) => <li key={a.id} className={cn("border-b border-border last:border-b-0", new Date(a.ends_at).getTime() < now && "opacity-60")}><ApptRow a={a} href={`${base}/${a.id}`} staffName={staffName.get(a.staff_id)} showStaff={role !== "staff" && d.staff.length > 1} /></li>)}</ul>
          : <EmptyState title="今天沒有預約" body={role === "staff" ? "被指派給你的預約會出現在這裡。" : "從「＋」新增預約，或分享線上預約連結。"} />}
      </Panel>
      {mine ? <p className="m-0 px-5 md:px-0 text-[12px] text-muted-foreground">只顯示指派給你的預約。切回「{homeLabel(realRole, solo)}」可以看整間店。</p>
        : role === "staff" ? <p className="m-0 px-5 md:px-0 text-[12px] text-muted-foreground">只顯示指派給你的顧客與預約。報到、結帳會在下一階段開放。</p> : null}
    </Section>
  );

  const todo = (pending.length || cancelledToday.length) ? (
    <Section title="待處理" aside={`${pending.length + cancelledToday.length} 件`}>
      <Panel>
        <ul className="m-0 p-0 list-none">
          {pending.map((p) => (
            <li key={p.id} className="border-b border-border last:border-b-0">
              <Link href={`${base}/${p.id}`} className="flex items-center justify-between gap-3 px-5 md:px-6 py-3.5 hover:bg-hover">
                <span className="flex flex-col min-w-0"><span className="font-medium">線上預約待確認：{p.customers?.name ?? "顧客"}</span><span className="text-[13px] text-muted-foreground">{shortDay(dayKey(p.starts_at))} {formatTime(p.starts_at)}</span></span>
                <span className="text-[13px] underline underline-offset-4 shrink-0">去確認</span>
              </Link>
            </li>
          ))}
          {cancelledToday.map((a) => {
            const len = Math.round((new Date(a.block_end).getTime() - new Date(a.starts_at).getTime()) / 60000);
            return (
              <li key={a.id} className="border-b border-border last:border-b-0">
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3.5">
                  <span className="flex flex-col min-w-0">
                    <span className="font-medium">{a.customer?.name ?? "顧客"}取消，空出 {formatTime(a.starts_at)}–{formatTime(a.block_end)}</span>
                    <span className="text-[13px] text-muted-foreground">{staffName.get(a.staff_id)}・{durationText(len)}可以補人</span>
                  </span>
                  <Link href={`${base}/new?st=${a.staff_id}`} className="inline-flex items-center h-10 px-3.5 rounded-[12px] border border-border bg-surface text-[13px] font-semibold hover:bg-hover">查看空檔</Link>
                </div>
              </li>
            );
          })}
        </ul>
      </Panel>
    </Section>
  ) : null;

  const quick = (
    <div className="hidden md:flex gap-2">
      <Link href={`${base}/new`} className="inline-flex items-center gap-1.5 h-10 px-4 rounded-[12px] bg-foreground text-on-foreground text-[14px] font-semibold hover:bg-primary-hover"><Plus size={16} aria-hidden="true" />新增預約</Link>
      <Link href={base} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">{realRole === "staff" ? "我的預約" : "預約總表"}</Link>
    </div>
  );

  // 預約連結（一人工作室：回私訊時直接複製）
  let shareLink: string | null = null;
  if (want("share_link") && (solo || role === "owner") && canUseBookingPage(ctx)) {
    const [{ data: st }, { data: l }] = await Promise.all([
      db.from("booking_settings").select("public_enabled").eq("tenant_id", ctx.tenant.id).maybeSingle(),
      db.from("booking_links").select("code").eq("tenant_id", ctx.tenant.id).eq("status", "active").eq("channel", "direct").order("created_at").limit(1).maybeSingle(),
    ]);
    if (st?.public_enabled && l) shareLink = `${resolveSiteUrl().url}/b/${l.code}`;
  }

  const stats = (
    <StatStrip stats={[
      { label: "今日預約", value: `${active.length} 筆`, href: base },
      { label: "待確認", value: pending.length, tone: "warn", note: pending.length ? "線上預約" : "沒有" },
      { label: "今日取消", value: d.appts.filter((a) => a.status === "cancelled").length, note: "時段已釋出" },
      { label: "接下來的空檔", value: gaps.length, note: gaps.length ? gaps.slice(0, 2).map((g) => `${g.s.display_name} ${hm(g.a)}`).join("、") : "沒有 1 小時以上的空檔" },
    ]} />
  );

  // 本月預約來源（取消、新客）：只給老闆（多人店的經營總覽、一人店的今天的工作）；員工、店長不算經營數字。
  // 到店、實收要等 B3 報到與收款完成才有真實資料，這裡不放假數字。
  const monthStart = taipeiAt(today.slice(0, 8) + "01", "00:00");
  const nextMonth = taipeiAt(addDays(today.slice(0, 8) + "28", 4).slice(0, 8) + "01", "00:00");
  const ownerMonth = role === "owner" && (want("sources") || want("owner_kpi"));
  const [{ data: monthRows }, { data: linkRows }] = await Promise.all([
    ownerMonth ? db.from("appointments").select("status, source_channel, source_link_id, customer_match, created_by_type")
      .eq("tenant_id", ctx.tenant.id).gte("created_at", monthStart).lt("created_at", nextMonth).limit(5000) : Promise.resolve({ data: [] }),
    ownerMonth && canUseBookingPage(ctx) ? db.from("booking_links").select("id, label").eq("tenant_id", ctx.tenant.id) : Promise.resolve({ data: [] as { id: string; label: string }[] }),
  ]);
  const linkLabel = new Map((linkRows ?? []).map((l) => [l.id, l.label]));
  type Row = { status: string; source_channel: string; source_link_id: string | null; customer_match: string; created_by_type: string };
  const groups = new Map<string, { label: string; n: number; newC: number; cancelled: number; online: boolean }>();
  for (const r of (monthRows ?? []) as Row[]) {
    // 有連結：依連結分（同一個管道的不同貼文分開看）；沒有連結：依店內登記的方式
    const key = r.source_link_id ?? `ch:${r.source_channel}`;
    const g = groups.get(key) ?? { label: (r.source_link_id && linkLabel.get(r.source_link_id)) || sourceLabel(r.source_channel), n: 0, newC: 0, cancelled: 0, online: r.created_by_type === "customer" };
    g.n++; if (r.customer_match === "new") g.newC++; if (r.status === "cancelled") g.cancelled++;
    groups.set(key, g);
  }
  const rows = [...groups.values()].sort((a, b) => b.n - a.n);
  const totalNew = rows.reduce((n, g) => n + g.newC, 0), totalN = rows.reduce((n, g) => n + g.n, 0), onlineN = rows.filter((g) => g.online).reduce((n, g) => n + g.n, 0);

  // 一人工作室：來源用精簡清單、預約連結附「回私訊時貼給顧客」；多人店的老闆：來源用表格
  const compact = view === "solo";
  const sources = role !== "owner" ? null : compact ? (
    <Section title="本月預約從哪裡來" aside={canUseBookingPage(ctx) ? <Link href={`${base}/links`} className="underline underline-offset-4">看各連結明細</Link> : "依預約建立日"}>
      <Panel>
        {rows.length ? (
          <ul className="m-0 p-0 list-none">
            <li className="flex items-baseline justify-between gap-3 px-5 md:px-6 py-3 text-[13px] text-muted-foreground">
              <span>本月 {totalN} 筆預約・新客 {totalNew} 位</span><span>線上 {onlineN}・店內 {totalN - onlineN}</span>
            </li>
            {rows.slice(0, 4).map((g) => (
              <li key={g.label} className="flex items-baseline justify-between gap-3 px-5 md:px-6 py-2.5 border-t border-border text-[14px]">
                <span className="min-w-0 truncate">{g.label}</span>
                <span className="shrink-0 tabular-nums">{g.n} 筆{g.newC ? <span className="text-muted-foreground">・新客 {g.newC}</span> : null}{g.cancelled ? <span className="text-muted-foreground">・取消 {g.cancelled}</span> : null}</span>
              </li>
            ))}
            {rows.length > 4 ? <li className="px-5 md:px-6 py-2.5 border-t border-border text-[13px] text-muted-foreground">另外 {rows.length - 4} 個來源共 {rows.slice(4).reduce((n, g) => n + g.n, 0)} 筆</li> : null}
          </ul>
        ) : <EmptyState title="這個月還沒有預約" body="每條預約連結會自動記下來源，有預約後這裡會依來源統計。" />}
      </Panel>
    </Section>
  ) : (
    <Section title="本月預約從哪裡來" aside={canUseBookingPage(ctx) ? <Link href={`${base}/links`} className="underline underline-offset-4">管理來源連結</Link> : "依預約建立日"}>
      <Panel>
        {rows.length ? (
          <table className="w-full text-[14px] border-collapse">
            <thead><tr className="text-left text-[12px] text-muted-foreground"><th className="font-normal px-5 md:px-6 py-2.5">來源</th><th className="font-normal px-3 py-2.5 text-right">預約</th><th className="font-normal px-3 py-2.5 text-right">新客</th><th className="font-normal px-5 md:px-6 py-2.5 text-right">取消</th></tr></thead>
            <tbody>
              {rows.map((g) => (
                <tr key={g.label} className="border-t border-border">
                  <td className="px-5 md:px-6 py-3">{g.label}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{g.n}</td>
                  <td className="px-3 py-3 text-right tabular-nums">{g.newC}</td>
                  <td className="px-5 md:px-6 py-3 text-right tabular-nums text-muted-foreground">{g.cancelled}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <EmptyState title="這個月還沒有預約" body="每條預約連結會自動記下來源，有預約後這裡會依來源統計。" />}
      </Panel>
      <p className="m-0 px-5 md:px-0 text-[12px] text-muted-foreground">到店人數與首次到店實收，會在報到、結帳（B3）完成後顯示真實資料；這裡不先放估計數字。{d.canMoney && active.some((a) => a.amount !== null) ? `今日預約預估金額 ${formatMoney(active.reduce((n, a) => n + (a.amount ?? 0), 0))}（未收款）。` : ""}</p>
    </Section>
  );

  const ownerKpi = role === "owner" ? (
    <StatStrip stats={[
      { label: "本月新客預約", value: `${totalNew} 位`, note: "第一次建立顧客檔的預約" },
      { label: "本月預約", value: `${totalN} 筆`, note: `線上 ${onlineN}・店內 ${totalN - onlineN}` },
      { label: "今日預約", value: `${active.length} 筆`, href: base },
      { label: "待確認", value: pending.length, tone: "warn" },
    ]} />
  ) : null;

  const share = shareLink ? (
    <Section title="預約連結" aside={compact ? "回私訊時貼給顧客" : undefined}>
      <Panel className="px-5 py-4 md:px-6 flex flex-wrap items-center gap-2">
        <code className="text-[12px] bg-muted rounded-[8px] px-2 py-1.5 break-all">{shareLink}</code>
        <CopyButton text={shareLink} label="複製預約連結" />
      </Panel>
    </Section>
  ) : compact && canUseBookingPage(ctx) ? (
    <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">開放線上預約後，這裡會出現可以貼給顧客的預約連結。<Link href={`${base}/links`} className="underline underline-offset-4">去設定</Link></p>
  ) : null;

  const render: Record<HomeCard, React.ReactNode> = {
    quick, next: nextCard, today_list: todayList, todo, stats, owner_kpi: ownerKpi, sources, share_link: share,
  };
  return <>{cards.map((c) => <Fragment key={c}>{render[c]}</Fragment>)}</>;
}
