/**
 * 價格計算（純函式，前後端共用、可單元測試）。
 * 金額一律是整數「分」（39,800 元 = 3980000），只有顯示時才換算成元。
 */

export type Billing = "one_time" | "monthly" | "yearly";
export type PromotionKind = "percent" | "amount" | "fixed_price";

export const BILLING_LABELS: Record<Billing, string> = { one_time: "一次付清", monthly: "月費", yearly: "年費" };
export const PROMOTION_LABELS: Record<PromotionKind, string> = { percent: "打折", amount: "折抵金額", fixed_price: "優惠價" };

export type Promotion = {
  id: string;
  name: string;
  kind: PromotionKind;
  value: number;
  product_id: string | null;
  starts_on: string | null;
  ends_on: string | null;
  status: "active" | "archived";
};

/** 元（使用者輸入，可含逗號）→ 分。不接受負數與超過兩位小數。 */
export function parseMoney(input: string): number | null {
  const s = input.replace(/[,\s，]/g, "").replace(/^NT\$?/i, "");
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(s)) return null;
  const [int, dec = ""] = s.split(".");
  return Number(int) * 100 + Number((dec + "00").slice(0, 2));
}

/** 分 → 「39,800」或「39,800.50」 */
export function formatMoney(cents: number, currency = "TWD"): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  const yuan = Math.floor(abs / 100);
  const rest = abs % 100;
  const prefix = currency === "TWD" ? "NT$" : `${currency} `;
  return `${sign}${prefix}${yuan.toLocaleString("en-US")}${rest ? "." + String(rest).padStart(2, "0") : ""}`;
}

/** 分 → 表單預設值「39800」 */
export function moneyInputValue(cents: number): string {
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2);
}

/** 百分比（使用者輸入「10」或「12.5」）→ 萬分比 */
export function parsePercent(input: string): number | null {
  const s = input.trim().replace(/%$/, "");
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return null;
  const bp = Math.round(Number(s) * 100);
  return bp > 0 && bp <= 10000 ? bp : null;
}
export function formatPercent(bp: number): string {
  return `${(bp / 100).toLocaleString("en-US", { maximumFractionDigits: 2 })}%`;
}

export function promotionActiveOn(p: Promotion, day: string): boolean {
  return p.status === "active" && (!p.starts_on || p.starts_on <= day) && (!p.ends_on || p.ends_on >= day);
}

/** 單一優惠套用在某價格上的結果（不會低於 0，也不會變貴）。 */
export function applyPromotion(amount: number, p: Pick<Promotion, "kind" | "value">): number {
  let out: number;
  if (p.kind === "percent") out = amount - Math.round((amount * p.value) / 10000);
  else if (p.kind === "amount") out = amount - p.value;
  else out = p.value;
  return Math.max(0, Math.min(amount, out));
}

/**
 * 某商品在某天的最佳優惠價：只取「對客人最划算的一個」，不疊加。
 * 回傳 null 代表沒有可用優惠。
 */
export function bestPromotion(amount: number, productId: string, promotions: Promotion[], day: string): { promotion: Promotion; amount: number } | null {
  let best: { promotion: Promotion; amount: number } | null = null;
  for (const p of promotions) {
    if (p.product_id && p.product_id !== productId) continue;
    if (!promotionActiveOn(p, day)) continue;
    const a = applyPromotion(amount, p);
    if (a < amount && (!best || a < best.amount)) best = { promotion: p, amount: a };
  }
  return best;
}

export function describePromotion(p: Pick<Promotion, "kind" | "value">, currency = "TWD"): string {
  if (p.kind === "percent") return `折 ${formatPercent(p.value)}`;
  if (p.kind === "amount") return `折抵 ${formatMoney(p.value, currency)}`;
  return `優惠價 ${formatMoney(p.value, currency)}`;
}

/** 方案期間文字：一次付清＋兩個月 →「一次付清・服務 2 個月」 */
export function describePlan(plan: { billing: Billing; service_months: number | null; gift_days: number; trial_days: number }): string {
  const parts = [BILLING_LABELS[plan.billing]];
  if (plan.billing === "one_time" && plan.service_months) parts.push(`服務 ${plan.service_months} 個月`);
  if (plan.billing === "one_time" && !plan.service_months) parts.push("不限期");
  // 買斷不限期本來就不會到期，加送天數沒有意義，不顯示（開通時也不會產生贈送）
  if (plan.gift_days && !(plan.billing === "one_time" && !plan.service_months)) parts.push(`加送 ${plan.gift_days} 天`);
  if (plan.trial_days) parts.push(`試用 ${plan.trial_days} 天`);
  return parts.join("・");
}

/**
 * 組合商品拆帳檢查：各項拆帳金額加總要等於組合售價，報表才對得起來。
 * 回傳差額（分）；0 代表剛好。
 */
export function bundleAllocationGap(bundlePrice: number, allocations: number[]): number {
  return bundlePrice - allocations.reduce((s, a) => s + a, 0);
}

/** 分潤：依規則算出合作夥伴可分金額（分）。萬分比四捨五入到分。 */
export function shareAmount(base: number, rule: { share_type: "percent" | "fixed"; value: number }): number {
  return rule.share_type === "percent" ? Math.round((base * rule.value) / 10000) : Math.min(base, rule.value);
}
