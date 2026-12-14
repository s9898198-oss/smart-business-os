import type { TenantContext } from "@/lib/tenant";

/**
 * 美業預約共用：角色判斷、狀態與來源名稱、台北時間計算。
 * 這裡只做「畫面要長怎樣」；能不能看、能不能改由資料庫（RLS、函式）決定。
 */

export type BookingRole = "owner" | "manager" | "staff";

/** 這家商家是不是走美業版面：產業模板有設定 home=beauty，而且這個人能用預約。 */
export function isBeautyMode(ctx: TenantContext) {
  return ctx.tenant.industryConfig.home === "beauty" && canUseBooking(ctx);
}
export function canUseBooking(ctx: TenantContext) {
  return ctx.activeModules.has("booking") && ctx.permissions.has("module.booking");
}
export function canUseBookingPage(ctx: TenantContext) {
  return canUseBooking(ctx) && ctx.activeModules.has("booking_page") && ctx.permissions.has("module.booking_page");
}
/** 預設首頁跟著角色走：看全店＋商家設定＝老闆；看全店＝店長／櫃台；其他＝員工。 */
export function bookingRole(ctx: TenantContext): BookingRole {
  if (ctx.permissions.has("booking.all") && ctx.permissions.has("settings.manage")) return "owner";
  if (ctx.permissions.has("booking.all")) return "manager";
  return "staff";
}
export function homeLabel(role: BookingRole, solo: boolean) {
  if (role === "owner" && solo) return "今天的工作";
  return { owner: "經營總覽", manager: "門店今日", staff: "我的今日" }[role];
}

export const STATUS_LABEL: Record<string, string> = {
  pending: "待確認", booked: "已預約", checked_in: "已報到", in_service: "服務中", done: "已完成", cancelled: "已取消", no_show: "未到",
};
export const STATUS_TONE: Record<string, "ok" | "warn" | "danger" | "muted" | "ink"> = {
  pending: "warn", booked: "ink", checked_in: "ok", in_service: "ok", done: "muted", cancelled: "muted", no_show: "danger",
};
export const ACTIVE_STATUSES = ["pending", "booked", "checked_in", "in_service"];

/** 預約來源（店內代約＋線上連結的管道）。沒有對應的一律顯示「未辨識」，不猜。 */
export const SOURCE_LABEL: Record<string, string> = {
  staff: "店內建立", phone: "電話", walk_in: "現場", line: "LINE", instagram: "Instagram", facebook: "Facebook", threads: "Threads",
  website: "官網", google: "Google", ad: "廣告", link: "預約連結", other: "其他",
};
export const LINK_CHANNELS: { value: string; label: string }[] = [
  { value: "instagram", label: "Instagram" }, { value: "facebook", label: "Facebook" }, { value: "threads", label: "Threads" },
  { value: "line", label: "LINE" }, { value: "website", label: "官網" }, { value: "google", label: "Google 商家" },
  { value: "ad", label: "廣告" }, { value: "direct", label: "直接分享" }, { value: "other", label: "其他" },
];
export const sourceLabel = (s: string | null | undefined) => (s && SOURCE_LABEL[s]) || "未辨識";

export const WEEKDAYS = ["週日", "週一", "週二", "週三", "週四", "週五", "週六"];

/** 台北日期加減天數（YYYY-MM-DD） */
export function addDays(day: string, n: number) {
  const d = new Date(day + "T12:00:00+08:00");
  d.setUTCDate(d.getUTCDate() + n);
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(d);
}
export function weekdayOf(day: string) {
  return new Date(day + "T12:00:00+08:00").getUTCDay();
}
/** 台北某天某時刻 → ISO */
export function taipeiAt(day: string, hhmm: string) {
  return new Date(`${day}T${hhmm.slice(0, 5)}:00+08:00`).toISOString();
}
/** ISO → 台北當天第幾分鐘 */
export function minuteOfDay(iso: string) {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Taipei", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(new Date(iso));
  return Number(p.find((x) => x.type === "hour")!.value) * 60 + Number(p.find((x) => x.type === "minute")!.value);
}
export const hm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
export const timeToMin = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
export function shortDay(day: string) {
  return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "numeric", day: "numeric", weekday: "short" }).format(new Date(day + "T12:00:00+08:00"));
}
export const isDay = (s: unknown): s is string => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);
export const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null);
export const durationText = (min: number) => (min >= 60 ? `${Math.floor(min / 60)} 小時${min % 60 ? ` ${min % 60} 分` : ""}` : `${min} 分`);

/**
 * 空檔：班表區間扣掉休假與預約（含整理時間），留下至少 minLen 分鐘的區段。
 * 只用來提示「哪裡有空」，真正能不能約一律以資料庫算的可約時段為準。
 */
export function freeGaps(windows: [number, number][], busy: [number, number][], minLen = 30): [number, number][] {
  const out: [number, number][] = [];
  const sorted = [...busy].sort((a, b) => a[0] - b[0]);
  for (const [ws, we] of windows) {
    let cur = ws;
    for (const [bs, be] of sorted) {
      if (be <= cur || bs >= we) continue;
      if (bs - cur >= minLen) out.push([cur, Math.min(bs, we)]);
      cur = Math.max(cur, be);
    }
    if (we - cur >= minLen) out.push([cur, we]);
  }
  return out;
}

/** 伺服器端「現在」：每次請求算一次（伺服器元件不會在瀏覽器重新渲染） */
export const nowMs = () => Date.now();
