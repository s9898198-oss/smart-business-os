/** 價格計算單元測試（不需要資料庫）。 */
import { describe, expect, it } from "vitest";
import { applyPromotion, describePlan, bestPromotion, bundleAllocationGap, formatMoney, parseMoney, parsePercent, shareAmount, type Promotion } from "@/lib/pricing";

const promo = (o: Partial<Promotion>): Promotion => ({ id: "p", name: "x", kind: "percent", value: 1000, product_id: null, starts_on: null, ends_on: null, status: "active", ...o });

describe("金額輸入與顯示", () => {
  it("39,800 → 3980000 分；顯示回 NT$39,800", () => {
    expect(parseMoney("39,800")).toBe(3980000);
    expect(parseMoney("NT$49800")).toBe(4980000);
    expect(formatMoney(3980000)).toBe("NT$39,800");
  });
  it("不接受負數、文字、三位小數", () => {
    expect(parseMoney("-1")).toBeNull();
    expect(parseMoney("abc")).toBeNull();
    expect(parseMoney("1.234")).toBeNull();
  });
  it("百分比 50 → 5000 萬分比；超過 100 不接受", () => {
    expect(parsePercent("50")).toBe(5000);
    expect(parsePercent("101")).toBeNull();
  });
});

describe("優惠", () => {
  it("品牌短影音方案三：原價 49,800，優惠價 39,990", () => {
    expect(applyPromotion(4980000, { kind: "fixed_price", value: 3999000 })).toBe(3999000);
  });
  it("優惠不會讓價格變貴、也不會低於 0", () => {
    expect(applyPromotion(1000, { kind: "fixed_price", value: 5000 })).toBe(1000);
    expect(applyPromotion(1000, { kind: "amount", value: 5000 })).toBe(0);
  });
  it("多個優惠只取最划算的一個；過期或別的商品的優惠不算", () => {
    const list = [
      promo({ id: "a", kind: "percent", value: 1000 }),
      promo({ id: "b", kind: "fixed_price", value: 3999000, product_id: "plan3" }),
      promo({ id: "c", kind: "fixed_price", value: 100, product_id: "other" }),
      promo({ id: "d", kind: "fixed_price", value: 100, ends_on: "2026-01-01" }),
    ];
    expect(bestPromotion(4980000, "plan3", list, "2026-12-12")?.promotion.id).toBe("b");
    expect(bestPromotion(2380000, "plan1", list, "2026-12-12")?.amount).toBe(2142000);
  });
});

describe("組合與分潤", () => {
  it("69,800 ＝ 網站 39,800 ＋ 系統 30,000 → 差額 0", () => {
    expect(bundleAllocationGap(6980000, [3980000, 3000000])).toBe(0);
  });
  it("網站 39,800 分潤 50% → 19,900", () => {
    expect(shareAmount(3980000, { share_type: "percent", value: 5000 })).toBe(1990000);
  });
});

describe("方案說明", () => {
  it("買斷不限期不顯示加送天數；有期限才顯示", () => {
    expect(describePlan({ billing: "one_time", service_months: null, gift_days: 30, trial_days: 0 })).not.toContain("加送");
    expect(describePlan({ billing: "one_time", service_months: 3, gift_days: 30, trial_days: 0 })).toContain("加送 30 天");
    expect(describePlan({ billing: "monthly", service_months: null, gift_days: 30, trial_days: 0 })).toContain("加送 30 天");
  });
});
