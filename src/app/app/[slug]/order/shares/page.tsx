import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { formatMoney, formatPercent } from "@/lib/pricing";
import { summarizeShares, type ShareRow } from "@/lib/revenue";
import { ORDER_STATUS } from "../labels";

export const metadata = { title: "分潤報表" };

function monthRange(month: string) {
  const [y, m] = month.split("-").map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, "0")}` };
}
function shiftMonth(month: string, n: number) {
  const [y, m] = month.split("-").map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return d.toISOString().slice(0, 7);
}

export default async function SharesPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ month?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "order");
  const base = `/app/${slug}/order`;
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={<Link href={base} className="hover:underline underline-offset-4">報價與案件</Link>} title="分潤報表" description="依成交當下的拆帳與分潤比例計算；之後改比例不影響舊案件。這裡只計算，不會自動撥款。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("revenue.manage")) {
    return (<>{header}<Panel><EmptyState title="你的角色沒有使用權限" body="分潤報表預設只有老闆可以查看。" /></Panel></>);
  }
  const today = todayTaipei();
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const { from, to } = monthRange(month);
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("revenue_share_report", { p_tenant: ctx.tenant.id, p_from: from, p_to: to });
  const rows = (data ?? []) as ShareRow[];
  const s = summarizeShares(rows);
  const orders = [...new Map(rows.map((r) => [r.order_id, r])).values()];

  return (
    <>
      {header}
      <Section title={`${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月成交`} aside={<span className="flex gap-3"><Link href={`?month=${shiftMonth(month, -1)}`} className="underline underline-offset-4">上個月</Link>{month < today.slice(0, 7) ? <Link href={`?month=${shiftMonth(month, 1)}`} className="underline underline-offset-4">下個月</Link> : null}</span>}>
        {error ? <Panel><EmptyState title="讀取失敗" body="請重新整理再試一次。" /></Panel> : (
          <StatStrip stats={[
            { label: "成交金額", value: formatMoney(s.revenue) },
            { label: "分給合作夥伴", value: formatMoney(s.shared) },
            { label: "我們留下", value: formatMoney(s.kept) },
            { label: "已付清、可結算的分潤", value: formatMoney(s.settleable), note: "案件全部收款後才列入" },
          ]} />
        )}
      </Section>

      <Section title="依合作夥伴">
        <Panel>
          {s.byPartner.length === 0 ? <EmptyState title="這個月沒有分潤" body="商品設定了分潤比例，成交後就會出現在這裡。" /> : (
            <ul className="m-0 p-0 list-none">
              {s.byPartner.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                  <span className="flex flex-col"><span className="font-medium">{p.name}</span><span className="text-[13px] text-muted-foreground">{p.orders} 件案件・可結算 {formatMoney(p.settleable)}</span></span>
                  <span className="font-semibold tabular-nums">{formatMoney(p.share)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="依商品" aside="組合商品依拆帳金額分開計算">
        <Panel>
          {s.byProduct.length === 0 ? <EmptyState title="這個月沒有成交" body="報價成交或新增案件後會出現在這裡。" /> : (
            <ul className="m-0 p-0 list-none">
              {s.byProduct.map((p) => (
                <li key={p.name} className="flex flex-wrap items-center justify-between gap-2 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                  <span className="flex flex-col"><span className="font-medium">{p.name}</span><span className="text-[13px] text-muted-foreground">{p.shared ? `分出 ${formatMoney(p.shared)}・我們留下 ${formatMoney(p.kept)}` : "沒有分潤，全部歸我們"}</span></span>
                  <span className="font-semibold tabular-nums">{formatMoney(p.amount)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>

      {orders.length ? (
        <Section title="案件明細">
          <Panel>
            <ul className="m-0 p-0 list-none">
              {orders.map((o) => {
                const st = ORDER_STATUS[o.order_status] ?? { label: o.order_status, tone: "muted" as const };
                const items = rows.filter((r) => r.order_id === o.order_id);
                return (
                  <li key={o.order_id} className="px-5 md:px-6 py-3 border-b border-border last:border-b-0 flex flex-col gap-1.5">
                    <span className="flex flex-wrap items-center gap-2">
                      <Link href={`${base}/${o.order_id}`} className="font-medium hover:underline underline-offset-4">{o.order_title || o.item_name}</Link>
                      <span className="text-[13px] text-muted-foreground">{o.order_code}・{formatDate(o.order_day)}</span>
                      <Status kind={st.tone}>{st.label}</Status>
                    </span>
                    <ul className="m-0 p-0 list-none flex flex-col gap-0.5 text-[13px]">
                      {items.map((r, i) => (
                        <li key={i} className="flex flex-wrap justify-between gap-2">
                          <span>{r.product_name} {formatMoney(r.amount)}{r.partner_name ? `・${r.partner_name} ${r.share_type === "percent" ? formatPercent(r.share_value ?? 0) : formatMoney(r.share_value ?? 0)}` : ""}</span>
                          <span className="tabular-nums">{r.partner_name ? `分潤 ${formatMoney(r.share_amount ?? 0)}` : "歸我們"}</span>
                        </li>
                      ))}
                    </ul>
                  </li>
                );
              })}
            </ul>
          </Panel>
        </Section>
      ) : null}
      <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">直接新增的案件（沒有選商品）沒有拆帳資料，不會出現在分潤報表。</p>
    </>
  );
}
