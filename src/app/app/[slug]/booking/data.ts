import "server-only";
import { cache } from "react";
import { createClient } from "@/lib/supabase/server";
import type { TenantContext } from "@/lib/tenant";
import { ACTIVE_STATUSES, addDays, minuteOfDay, one, taipeiAt, timeToMin, weekdayOf } from "@/lib/booking";

export type Staff = { id: string; display_name: string; title: string; user_id: string | null; accepts_online: boolean; sort_order: number; status: string };
export type Appt = {
  id: string; code: string; staff_id: string; customer_id: string; starts_at: string; ends_at: string; block_end: string; status: string;
  note: string; source_channel: string; source_link_id: string | null; created_by_type: string; customer_match: string;
  customer: { name: string; phone: string } | null; items: { name: string; duration_min: number; is_addon: boolean }[];
  amount: number | null;
};
export type DayData = {
  day: string; staff: Staff[]; appts: Appt[];
  /** 每位人員當天的上班區間（分鐘），已扣除休假、加上加開 */
  windows: Map<string, [number, number][]>;
  offs: Map<string, { start: number; end: number; note: string }[]>;
  hours: [number, number] | null;
  canMoney: boolean;
  /** 跟這個帳號綁定的服務人員（老闆、店長也可能自己接客；「切換成我的工作」用） */
  mine: string[];
};

/**
 * 一人工作室＝只有一位在職服務人員（老闆首頁叫「今天的工作」）。
 * 選單與首頁在同一次載入都要用，同一個請求只查一次。
 */
export const isSoloShop = cache(async (tenantId: string) => {
  const db = await createClient();
  const { count } = await db.from("staff_members").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("status", "active");
  return (count ?? 0) <= 1;
});

/** 這個帳號在這家商家綁定的服務人員 id（資料庫函式 my_staff_ids） */
export const myStaffIds = cache(async (tenantId: string) => {
  const db = await createClient();
  const { data } = await db.rpc("my_staff_ids", { p_tenant: tenantId });
  return (data as string[] | null) ?? [];
});

const APPT_COLS = "id, code, staff_id, customer_id, starts_at, ends_at, block_end, status, note, source_channel, source_link_id, created_by_type, customer_match, customers(name, phone), appointment_items(name, duration_min, is_addon, sort_order)";

export function mapAppts(rows: unknown[] | null, money: Map<string, number>): Appt[] {
  return ((rows ?? []) as Record<string, unknown>[]).map((r) => {
    const items = ((r.appointment_items as { name: string; duration_min: number; is_addon: boolean; sort_order: number }[]) ?? []).sort((a, b) => a.sort_order - b.sort_order);
    return { ...(r as unknown as Appt), customer: one(r.customers as Appt["customer"]), items, amount: money.get(r.id as string) ?? null };
  });
}

export async function loadAmounts(ctx: TenantContext, ids: string[]) {
  const m = new Map<string, number>();
  if (!ids.length || !ctx.permissions.has("booking.money")) return m;
  const db = await createClient();
  const { data } = await db.rpc("appointment_amounts", { p_tenant: ctx.tenant.id, p_ids: ids });
  for (const r of (data ?? []) as { id: string; total_amount: number }[]) m.set(r.id, Number(r.total_amount));
  return m;
}

/** 一天的預約總表資料。員工只會拿到自己（資料庫 RLS 決定），這裡不再另外過濾。 */
export async function loadDay(ctx: TenantContext, day: string, opts: { includeCancelled?: boolean } = {}): Promise<DayData> {
  const db = await createClient();
  const t = ctx.tenant.id;
  const dow = weekdayOf(day);
  const from = taipeiAt(day, "00:00"), to = taipeiAt(addDays(day, 1), "00:00");
  const all = ctx.permissions.has("booking.all");
  let apptQ = db.from("appointments").select(APPT_COLS).eq("tenant_id", t).gte("starts_at", from).lt("starts_at", to).order("starts_at");
  if (!opts.includeCancelled) apptQ = apptQ.in("status", [...ACTIVE_STATUSES, "done", "no_show"]);
  const [{ data: staffRows }, { data: shifts }, { data: offs }, { data: hours }, { data: appts }, mine] = await Promise.all([
    db.from("staff_members").select("id, display_name, title, user_id, accepts_online, sort_order, status").eq("tenant_id", t).eq("status", "active").order("sort_order").order("display_name"),
    db.from("staff_shifts").select("staff_id, start_time, end_time").eq("tenant_id", t).eq("weekday", dow),
    db.from("staff_time_off").select("staff_id, kind, starts_at, ends_at, note").eq("tenant_id", t).lt("starts_at", to).gt("ends_at", from),
    db.from("business_hours").select("open_time, close_time").eq("tenant_id", t).eq("weekday", dow),
    apptQ,
    myStaffIds(t),
  ]);
  const myIds = new Set(mine);
  const staff = ((staffRows ?? []) as Staff[]).filter((s) => all || myIds.has(s.id));
  const clamp = (iso: string, end: boolean) => (iso <= from ? 0 : iso >= to ? (end ? 1440 : 0) : minuteOfDay(iso));
  const windows = new Map<string, [number, number][]>();
  const offMap = new Map<string, { start: number; end: number; note: string }[]>();
  const bh = (hours ?? []).map((h) => [timeToMin(h.open_time), timeToMin(h.close_time)] as [number, number]);
  for (const s of staff) {
    let w = (shifts ?? []).filter((x) => x.staff_id === s.id).map((x) => [timeToMin(x.start_time), timeToMin(x.end_time)] as [number, number]);
    if (bh.length) w = w.flatMap(([a, b]) => bh.map(([c, d]) => [Math.max(a, c), Math.min(b, d)] as [number, number]).filter(([x, y]) => y > x));
    for (const o of (offs ?? []).filter((x) => x.staff_id === s.id && x.kind === "extra")) w.push([clamp(o.starts_at, false), clamp(o.ends_at, true)]);
    const off = (offs ?? []).filter((x) => x.staff_id === s.id && x.kind === "off").map((o) => ({ start: clamp(o.starts_at, false), end: clamp(o.ends_at, true), note: o.note ?? "" }));
    offMap.set(s.id, off);
    // 扣掉休假
    let cut = w.sort((a, b) => a[0] - b[0]);
    for (const o of off) cut = cut.flatMap(([a, b]) => (o.end <= a || o.start >= b ? [[a, b]] : [[a, o.start], [o.end, b]].filter(([x, y]) => y > x)) as [number, number][]);
    windows.set(s.id, cut);
  }
  const ids = (appts ?? []).map((a) => a.id as string);
  const money = await loadAmounts(ctx, ids);
  return {
    day, staff, appts: mapAppts(appts, money), windows, offs: offMap,
    hours: bh.length ? [Math.min(...bh.map((x) => x[0])), Math.max(...bh.map((x) => x[1]))] : null,
    canMoney: ctx.permissions.has("booking.money"),
    mine: [...myIds],
  };
}

/** 今天的開始／結束分鐘範圍（畫格子用）：班表、營業時間、預約三者取聯集，至少 10:00～20:00 */
export function dayRange(d: DayData): [number, number] {
  let lo = 10 * 60, hi = 20 * 60;
  for (const w of d.windows.values()) for (const [a, b] of w) { lo = Math.min(lo, a); hi = Math.max(hi, b); }
  if (d.hours) { lo = Math.min(lo, d.hours[0]); hi = Math.max(hi, d.hours[1]); }
  for (const a of d.appts) { lo = Math.min(lo, minuteOfDay(a.starts_at)); hi = Math.max(hi, minuteOfDay(a.block_end) || 1440); }
  return [Math.floor(lo / 60) * 60, Math.min(1440, Math.ceil(hi / 60) * 60)];
}
