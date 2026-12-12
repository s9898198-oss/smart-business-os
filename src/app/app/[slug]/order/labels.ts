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

/** 期限顯示：剩幾個工作天；5 天內提醒；逾期標紅 */
export function dueLabel(left: number | null | undefined, due: string | null): { text: string; tone: Tone } {
  if (!due) return { text: "未設期限", tone: "muted" };
  if (left === null || left === undefined) return { text: `期限 ${formatDate(due)}`, tone: "muted" };
  if (left < 0) return { text: `逾期 ${-left} 天（${formatDate(due)}）`, tone: "danger" };
  if (left === 0) return { text: `今天到期`, tone: "danger" };
  if (left <= 5) return { text: `剩 ${left} 個工作天（${formatDate(due)}）`, tone: "warn" };
  return { text: `剩 ${left} 個工作天`, tone: "muted" };
}
