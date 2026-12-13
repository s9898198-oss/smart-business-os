import { StatStrip } from "@/components/ui/misc";
import { formatMoney } from "@/lib/pricing";

export type Pnl = { income: number; cost: number; profit: number; new_orders: number; company: number };
export type PnlKey = "income" | "cost" | "gross" | "company" | "profit" | "orders";

/**
 * 月經營數字（業主 12/13：營業額、成本、毛利、公司成本、利潤、案件）。今日總覽、經營數字明細頁共用。
 * 給 href 時每一格都能點進明細頁，只看那一項（?show=income…）：是哪幾筆加起來、怎麼算的。
 * active＝目前在看哪一格（明細頁上那一格會標黑線，讓人知道自己點的是哪個）。
 */
export function MonthlyNumbers({ p, href, active, month }: { p: Pnl; href?: string; active?: PnlKey; month?: string }) {
  const company = p.company ?? 0;
  const gross = p.income - p.cost;                 // 毛利：營業額減掉案件直接花的錢
  const profit = gross - company;                  // 利潤：再扣公司自己的費用（＝monthly_pnl.profit）
  const link = (k: PnlKey) => (href !== undefined ? `${href}?show=${k}${month ? `&month=${month}` : ""}` : undefined);
  return (
    <StatStrip stats={[
      { label: "營業額", value: formatMoney(p.income), note: "當月確認入帳", href: link("income"), active: active === "income" },
      { label: "成本", value: formatMoney(p.cost), note: "案件直接花的錢", href: link("cost"), active: active === "cost" },
      { label: "毛利", value: formatMoney(gross), tone: gross < 0 ? "danger" : undefined, note: "營業額－成本", href: link("gross"), active: active === "gross" },
      { label: "公司成本", value: formatMoney(company), note: "訂閱、廣告等", href: link("company"), active: active === "company" },
      { label: "利潤", value: formatMoney(profit), tone: profit < 0 ? "danger" : undefined, note: "毛利－公司成本", href: link("profit"), active: active === "profit" },
      { label: "案件", value: p.new_orders, note: "當月新簽", href: link("orders"), active: active === "orders" },
    ]} />
  );
}
