/** 分潤報表的彙總（純計算，資料由資料庫函式 revenue_share_report 提供）。 */
export type ShareRow = {
  order_id: string; order_code: string; order_title: string | null; order_day: string; order_status: string; order_total: number; paid_total: number;
  item_name: string; product_id: string | null; product_name: string; amount: number;
  partner_id: string | null; partner_name: string | null; share_type: string | null; share_value: number | null; share_amount: number | null;
};

export type ShareSummary = {
  revenue: number; shared: number; kept: number; settleable: number;
  byPartner: { id: string; name: string; share: number; settleable: number; orders: number }[];
  byProduct: { name: string; amount: number; shared: number; kept: number }[];
};

/** 同一個拆帳項目若分給多位夥伴會有多列；金額只算一次。只有「已付清」的案件分潤列為可結算。 */
export function summarizeShares(rows: ShareRow[]): ShareSummary {
  const seen = new Set<string>();
  const products = new Map<string, { name: string; amount: number; shared: number }>();
  const partners = new Map<string, { id: string; name: string; share: number; settleable: number; orders: Set<string> }>();
  let revenue = 0, shared = 0, settleable = 0;
  for (const r of rows) {
    const key = `${r.order_id}|${r.item_name}|${r.product_name}`;
    const p = products.get(r.product_name) ?? { name: r.product_name, amount: 0, shared: 0 };
    if (!seen.has(key)) { seen.add(key); revenue += r.amount; p.amount += r.amount; }
    if (r.partner_id && r.share_amount) {
      shared += r.share_amount; p.shared += r.share_amount;
      const pa = partners.get(r.partner_id) ?? { id: r.partner_id, name: r.partner_name ?? "合作夥伴", share: 0, settleable: 0, orders: new Set<string>() };
      pa.share += r.share_amount; pa.orders.add(r.order_id);
      if (r.order_status === "paid") { pa.settleable += r.share_amount; settleable += r.share_amount; }
      partners.set(r.partner_id, pa);
    }
    products.set(r.product_name, p);
  }
  return {
    revenue, shared, kept: revenue - shared, settleable,
    byPartner: [...partners.values()].map((p) => ({ id: p.id, name: p.name, share: p.share, settleable: p.settleable, orders: p.orders.size })).sort((a, b) => b.share - a.share),
    byProduct: [...products.values()].map((p) => ({ ...p, kept: p.amount - p.shared })).sort((a, b) => b.amount - a.amount),
  };
}
