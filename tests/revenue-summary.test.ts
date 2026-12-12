/** 分潤報表彙總（純計算）。 */
import { describe, expect, it } from "vitest";
import { summarizeShares, type ShareRow } from "@/lib/revenue";

const base = { order_code: "O-1", order_title: "網站＋系統", order_day: "2026-12-12", order_total: 6980000, paid_total: 0, item_name: "套餐", product_id: null, share_type: "percent", share_value: 2500 };
const row = (o: Partial<ShareRow>): ShareRow => ({ ...base, order_id: "o1", order_status: "pending", product_name: "品牌網站", amount: 3980000, partner_id: null, partner_name: null, share_amount: null, ...o } as ShareRow);

describe("分潤報表彙總", () => {
  it("網站 39,800 分給兩位各 25%、系統 30,000 → 金額只算一次；分出 19,900、留下 50,000", () => {
    const s = summarizeShares([
      row({ partner_id: "p1", partner_name: "設計", share_amount: 995000 }),
      row({ partner_id: "p2", partner_name: "工程", share_amount: 995000 }),
      row({ product_name: "智慧營運系統", amount: 3000000 }),
    ]);
    expect(s).toMatchObject({ revenue: 6980000, shared: 1990000, kept: 4990000, settleable: 0 });
    expect(s.byProduct).toEqual([
      { name: "品牌網站", amount: 3980000, shared: 1990000, kept: 1990000 },
      { name: "智慧營運系統", amount: 3000000, shared: 0, kept: 3000000 },
    ]);
  });
  it("只有已付清的案件分潤算可結算", () => {
    const s = summarizeShares([
      row({ partner_id: "p1", partner_name: "設計", share_amount: 1990000, order_status: "paid" }),
      row({ order_id: "o2", partner_id: "p1", partner_name: "設計", share_amount: 1000000, order_status: "partial" }),
    ]);
    expect(s.settleable).toBe(1990000);
    expect(s.byPartner).toEqual([{ id: "p1", name: "設計", share: 2990000, settleable: 1990000, orders: 2 }]);
  });
});
