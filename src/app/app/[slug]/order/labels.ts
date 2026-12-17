import { formatDate } from "@/components/ui/misc";

type Tone = "ok" | "warn" | "danger" | "muted" | "ink";
export const ORDER_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "未收款", tone: "muted" },
  partial: { label: "部分收款", tone: "warn" },
  paid: { label: "已付清", tone: "ok" },
  cancelled: { label: "已取消", tone: "muted" },
};
export const QUOTE_STATUS: Record<string, { label: string; tone: Tone }> = {
  draft: { label: "草稿", tone: "muted" },
  sent: { label: "已送出", tone: "ink" },
  accepted: { label: "已成交", tone: "ok" },
  rejected: { label: "未接受", tone: "muted" },
  cancelled: { label: "已取消", tone: "muted" },
};
export const PAYMENT_KIND: Record<string, string> = { deposit: "訂金", final: "尾款", full: "全額", other: "其他" };
export const PAYMENT_METHOD: Record<string, string> = { transfer: "匯款", cash: "現金", card: "刷卡", other: "其他" };
export const PAYMENT_STATUS: Record<string, { label: string; tone: Tone }> = {
  pending: { label: "待確認", tone: "warn" }, confirmed: { label: "已入帳", tone: "ok" }, rejected: { label: "已退回", tone: "muted" },
};

export type Deliverable = { label: string; target_qty: number; scheduled_qty: number; done_qty: number };

/** 「短影音 8/30（排程 12）・圖文 3/30」 */
export function progressText(ds: Deliverable[] | null | undefined): string {
  return (ds ?? []).map((d) => `${d.label} ${d.done_qty}/${d.target_qty}${d.scheduled_qty > d.done_qty ? `（排程 ${d.scheduled_qty}）` : ""}`).join("・");
}

export type DayMode = "business" | "calendar";
export const DAY_MODE: Record<DayMode, string> = { business: "工作天（扣六日與休假日）", calendar: "日曆天（每天都算）" };

/** 「2026-12-25, 2027-01-01」或「2026/12/25 2027/1/1」→ 排序去重的日期；格式錯回 null */
export function parseHolidays(text: string): string[] | null {
  const words = text.split(/[\s,，、;；]+/).map((w) => w.trim()).filter(Boolean);
  if (words.length > 120) return null;
  const out = new Set<string>();
  for (const w of words) {
    const m = w.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})$/);
    if (!m) return null;
    const iso = `${m[1]}-${m[2].padStart(2, "0")}-${m[3].padStart(2, "0")}`;
    const d = new Date(`${iso}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== iso) return null;
    out.add(iso);
  }
  return [...out].sort();
}

export type PrepStage = "started" | "overdue" | "today" | "r3" | "r7" | "normal" | "none";
type PrepInput = { due_on: string | null; prep_r7_on?: string | null; prep_r3_on?: string | null; started_on?: string | null; day_mode?: string | null };

/**
 * 準備期提醒（跟均祐企業同一套）：剩 7 天、剩 3 天、到期當天各提醒一次；
 * 已經開始營運的案件不再報逾期。left＝剩幾個計算日（今天不算；逾期為負的日曆天）。
 */
export function prepStage(o: PrepInput, left: number | null | undefined, today: string): PrepStage {
  if (o.started_on) return "started";
  if (!o.due_on) return "none";
  if (left !== null && left !== undefined) {
    if (left < 0) return "overdue";
    if (left === 0) return "today";
  } else {
    if (today > o.due_on) return "overdue";
    if (today === o.due_on) return "today";
  }
  if (o.prep_r3_on && today >= o.prep_r3_on) return "r3";
  if (o.prep_r7_on && today >= o.prep_r7_on) return "r7";
  return "normal";
}

/** 期限顯示：剩幾天（依案件的算法）；剩 7 天、剩 3 天、當天提醒；逾期標紅；已開始營運標綠 */
export function dueLabel(left: number | null | undefined, due: string | null, o?: Omit<PrepInput, "due_on">, today?: string): { text: string; tone: Tone; stage: PrepStage } {
  const unit = o?.day_mode === "calendar" ? "天" : "個工作天";
  const stage = prepStage({ ...(o ?? {}), due_on: due }, left, today ?? new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10));
  switch (stage) {
    case "started": return { text: `已開始營運（${formatDate(o!.started_on!)} 起）`, tone: "ok", stage };
    case "none": return { text: "未設期限", tone: "muted", stage };
    case "overdue": return { text: left !== null && left !== undefined ? `準備期逾期 ${-left} 天（${formatDate(due!)}）` : `準備期逾期（${formatDate(due!)}）`, tone: "danger", stage };
    case "today": return { text: "今天到期", tone: "danger", stage };
    case "r3": return { text: `剩 ${left ?? "?"} ${unit}（${formatDate(due!)}）`, tone: "danger", stage };
    case "r7": return { text: `剩 ${left ?? "?"} ${unit}（${formatDate(due!)}）`, tone: "warn", stage };
    default: return { text: left !== null && left !== undefined ? `剩 ${left} ${unit}` : `期限 ${formatDate(due!)}`, tone: "muted", stage };
  }
}

/** 公司費用：被「修改」更正掉的舊支出，備註前面加這段；畫面用它顯示「已更正」而不是「已作廢」 */
export const CORRECTED = "已更正：";
