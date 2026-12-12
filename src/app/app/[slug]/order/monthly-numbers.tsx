import { StatStrip } from "@/components/ui/misc";
import { formatMoney } from "@/lib/pricing";

export type Pnl = { income: number; cost: number; profit: number; new_orders: number; company: number };

/** 月經營數字（業主 12/13：營業額、成本、毛利、案件、公司成本）。報價與案件頁、今日總覽共用 */
export function MonthlyNumbers({ p }: { p: Pnl }) {
  const company = p.company ?? 0;
  const gross = p.income - p.cost;                 // 毛利：營業額減掉案件直接花的錢
  const left = gross - company;                    // 再扣公司自己的費用
  return (
    <StatStrip stats={[
      { label: "營業額", value: formatMoney(p.income), note: "當月確認入帳" },
      { label: "成本", value: formatMoney(p.cost), note: "案件直接花的錢" },
      { label: "毛利", value: formatMoney(gross), tone: gross < 0 ? "danger" : undefined, note: `扣公司成本後 ${formatMoney(left)}` },
      { label: "案件", value: p.new_orders, note: "當月新簽" },
      { label: "公司成本", value: formatMoney(company), note: "訂閱、廣告等" },
    ]} />
  );
}
