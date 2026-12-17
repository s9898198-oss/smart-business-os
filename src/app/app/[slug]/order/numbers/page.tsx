import Link from "next/link";
import type { ReactNode } from "react";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { formatMoney } from "@/lib/pricing";
import { loadMonthDetail, shiftMonth, type CaseRef, type MonthDetail } from "@/lib/finance/month-detail";
import { ORDER_STATUS, PAYMENT_KIND, PAYMENT_METHOD } from "../labels";
import { MonthlyNumbers, type Pnl, type PnlKey } from "../monthly-numbers";

export const metadata = { title: "經營數字明細" };

const EXPENSE_KIND: Record<string, string> = { ad: "廣告", subscription: "訂閱", topup: "儲值", other: "其他" };
const SHOW_KEYS = ["income", "cost", "gross", "company", "profit", "orders"] as const;
/** 只看一項時的標題與一句話算法 */
const FOCUS: Record<PnlKey, { label: string; how: string }> = {
  income: { label: "營業額", how: "這個月「確認入帳」的收款加起來。看的是收到錢的日子，不是簽約日。" },
  cost: { label: "成本", how: "這個月記在案件上的花費（外包、拍攝、廣告費等）。作廢的不算。" },
  gross: { label: "毛利", how: "營業額減掉成本。點上面任一項可以看是哪幾筆。" },
  company: { label: "公司成本", how: "這個月已付的公司費用（訂閱、廣告等）。儲值、預計扣款、作廢的不算。" },
  profit: { label: "利潤", how: "毛利再減掉公司成本。點上面任一項可以看是哪幾筆。" },
  orders: { label: "案件", how: "這個月簽約的案件數，取消的不算。點案件名稱可以打開那個案件。" },
};
const ALLOCATION: Record<string, string> = { company: "算公司的", case: "歸一個案件", shared: "多案共用" };

/** 一筆明細：左邊名稱＋小字，右邊金額 */
function Row({ title, sub, right }: { title: ReactNode; sub?: ReactNode; right: ReactNode }) {
  return (
    <li className="flex items-start justify-between gap-4 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
      <span className="flex flex-col gap-0.5 min-w-0">
        <span className="font-medium [overflow-wrap:anywhere]">{title}</span>
        {sub ? <span className="text-[13px] text-muted-foreground [overflow-wrap:anywhere]">{sub}</span> : null}
      </span>
      <span className="shrink-0 flex items-center gap-3 tabular-nums font-semibold">{right}</span>
    </li>
  );
}
function Total({ label, value }: { label: string; value: ReactNode }) {
  return (
    <li className="flex items-center justify-between gap-4 px-5 md:px-6 py-3 bg-muted/40 text-[14px]">
      <span className="text-muted-foreground">{label}</span><span className="tabular-nums font-semibold">{value}</span>
    </li>
  );
}

export default async function NumbersPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ month?: string; show?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const today = todayTaipei();
  const thisMonth = today.slice(0, 7);
  const month = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") && sp.month! <= thisMonth ? sp.month! : thisMonth;
  const base = `/app/${slug}/order`;
  // 業主 12/13：從今日總覽點哪一格，就只看那一項（不要一整頁全部攤開、還要自己找）；不帶 show 才是全部明細
  const show = (SHOW_KEYS as readonly string[]).includes(sp.show ?? "") ? (sp.show as PnlKey) : null;
  const q = (m: string | null, k: PnlKey | null = show) => {
    const u = new URLSearchParams();
    if (k) u.set("show", k);
    if (m) u.set("month", m);
    const t = u.toString();
    return t ? `?${t}` : "?";
  };
  const nav = (
    <span className="flex flex-wrap gap-3 text-[14px]">
      <Link href={q(shiftMonth(month, -1))} replace className="underline underline-offset-4">上個月</Link>
      {month < thisMonth ? <Link href={q(shiftMonth(month, 1))} replace className="underline underline-offset-4">下個月</Link> : null}
      {month !== thisMonth ? <Link href={q(null)} replace className="underline underline-offset-4">回到這個月</Link> : null}
    </span>
  );
  const monthLabel = `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`;
  const header = (
    <div className="px-5 md:px-0">
      <PageHeader back={{ href: `/app/${slug}`, label: "今日總覽" }}
        title={show ? `${monthLabel}${FOCUS[show].label}` : `${monthLabel}經營數字`}
        description={show ? FOCUS[show].how : "每個數字是哪幾筆加起來的、怎麼算的。點案件名稱可以打開那個案件。"} actions={nav} />
    </div>
  );
  const gate = await moduleGate(slug, "order");
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("revenue.manage")) return (<>{header}<Panel><EmptyState title="你的角色沒有使用權限" body="經營數字預設只有老闆看得到。" /></Panel></>);

  const supabase = await createClient();
  let d: MonthDetail;
  try {
    d = await loadMonthDetail(supabase, ctx.tenant.id, month);
  } catch {
    return (<>{header}<Panel><EmptyState title="讀取失敗" body="請重新整理再試一次。" /></Panel></>);
  }
  const { data: pnlRows } = await supabase.rpc("monthly_pnl", { p_tenant: ctx.tenant.id, p_month: `${month}-01` });
  const p = (pnlRows as Pnl[] | null)?.[0];
  const t = d.totals;
  // 明細是另外讀的；正常一定跟今日總覽（monthly_pnl）一樣，萬一對不起來要讓老闆知道
  const mismatch = p && (Number(p.income) !== t.income || Number(p.cost) !== t.cost || Number(p.company ?? 0) !== t.company || Number(p.new_orders) !== t.orders);
  const caseLink = (o: CaseRef | null, fallback: string) => o
    ? <><Link href={`${base}/${o.id}`} className="hover:underline underline-offset-4">{o.title}</Link>{o.customer ? <span className="font-normal text-muted-foreground">・{o.customer}</span> : null}</>
    : fallback;
  const n = (k: number, unit = "筆") => `${k} ${unit}`;

  const strip = <MonthlyNumbers p={{ income: t.income, cost: t.cost, company: t.company, profit: t.profit, new_orders: t.orders }} href="" month={month === thisMonth ? undefined : month} active={show ?? undefined} />;
  const warn = mismatch ? <Notice kind="warn">明細加起來跟今日總覽的數字對不起來，請重新整理；還是一樣請告訴我們。</Notice> : null;
  const howSection = (
      <Section title="怎麼算">
        <Panel>
          <ul className="m-0 p-0 list-none">
            <Row title="營業額" sub={`這個月「確認入帳」的收款加起來，${n(d.income.length)}。看的是收到錢的日子，不是簽約日。`} right={formatMoney(t.income)} />
            <Row title="成本" sub={`這個月記在案件上的花費（外包、拍攝、廣告費等），${n(d.cost.length)}。作廢的不算。`} right={formatMoney(t.cost)} />
            <li id="gross" className="scroll-mt-20 flex items-start justify-between gap-4 px-5 md:px-6 py-3 border-b border-border bg-muted/40">
              <span className="flex flex-col gap-0.5 min-w-0"><span className="font-medium">毛利</span><span className="text-[13px] text-muted-foreground tabular-nums">營業額 {formatMoney(t.income)} － 成本 {formatMoney(t.cost)}</span></span>
              <span className={`shrink-0 tabular-nums font-semibold ${t.gross < 0 ? "text-danger" : ""}`}>{formatMoney(t.gross)}</span>
            </li>
            <Row title="公司成本" sub={`這個月已付的公司費用（訂閱、廣告等），${n(d.company.length)}。儲值、預計扣款、作廢的不算。`} right={formatMoney(t.company)} />
            <li id="profit" className="scroll-mt-20 flex items-start justify-between gap-4 px-5 md:px-6 py-3 border-b border-border bg-muted/40">
              <span className="flex flex-col gap-0.5 min-w-0"><span className="font-medium">利潤</span><span className="text-[13px] text-muted-foreground tabular-nums">毛利 {formatMoney(t.gross)} － 公司成本 {formatMoney(t.company)}</span></span>
              <span className={`shrink-0 tabular-nums font-semibold ${t.profit < 0 ? "text-danger" : ""}`}>{formatMoney(t.profit)}</span>
            </li>
            <Row title="案件" sub="這個月簽約的案件數，取消的不算。" right={n(t.orders, "件")} />
          </ul>
        </Panel>
      </Section>
  );
  const incomeSection = (
      <Section id="income" title="營業額明細" aside={n(d.income.length)}>
        <Panel>
          {d.income.length === 0 ? <EmptyState title="這個月還沒有確認入帳的收款" body="在案件頁記收款、按「確認入帳」之後會算進來。" /> : (
            <ul className="m-0 p-0 list-none">
              {d.income.map((x) => (
                <Row key={x.id} title={caseLink(x.order, "（找不到案件）")}
                  sub={[`${formatDate(x.on)} 入帳`, PAYMENT_KIND[x.kind] ?? x.kind, PAYMENT_METHOD[x.method] ?? x.method, x.note.startsWith("從均祐企業搬過來") ? "從均祐企業搬過來，入帳日用簽約日" : x.note].filter(Boolean).join("・")}
                  right={formatMoney(x.amount)} />
              ))}
              <Total label={`合計 ${n(d.income.length)}`} value={formatMoney(t.income)} />
            </ul>
          )}
        </Panel>
      </Section>
  );
  const costSection = (
      <Section id="cost" title="成本明細" aside={n(d.cost.length)}>
        <Panel>
          {d.cost.length === 0 ? <EmptyState title="這個月沒有記案件成本" body="外包、拍攝這類花在某個案件的錢，在案件頁「成本」記一筆就會算進來。" /> : (
            <ul className="m-0 p-0 list-none">
              {d.cost.map((x) => (
                <Row key={x.id} title={caseLink(x.order, "（找不到案件）")} sub={[formatDate(x.on), x.category, x.note].filter(Boolean).join("・")} right={formatMoney(x.amount)} />
              ))}
              <Total label={`合計 ${n(d.cost.length)}`} value={formatMoney(t.cost)} />
            </ul>
          )}
        </Panel>
      </Section>
  );
  const companySection = (
      <Section id="company" title="公司成本明細" aside={<Link href={`${base}/expenses?month=${month}`} className="underline underline-offset-4">到公司費用</Link>}>
        <Panel>
          {d.company.length === 0 ? <EmptyState title="這個月沒有已付的公司費用" body="訂閱、廣告這類公司的花費，在「公司費用」記一筆就會算進來。" /> : (
            <ul className="m-0 p-0 list-none">
              {d.company.map((x) => (
                <Row key={x.id} title={x.vendor || EXPENSE_KIND[x.kind] || x.kind}
                  sub={<>{[formatDate(x.on), EXPENSE_KIND[x.kind] ?? x.kind, ALLOCATION[x.allocation] ?? x.allocation].join("・")}{x.order ? <>・<Link href={`${base}/${x.order.id}`} className="underline underline-offset-4">{x.order.title}</Link></> : null}{x.note ? `・${x.note}` : ""}</>}
                  right={<><span>{formatMoney(x.amount)}</span><Link href={`${base}/expenses?month=${x.on.slice(0, 7)}&edit=${x.id}#exp-${x.id}`} className="text-[13px] font-normal underline underline-offset-4">修改</Link></>} />
              ))}
              <Total label={`合計 ${n(d.company.length)}`} value={formatMoney(t.company)} />
            </ul>
          )}
        </Panel>
      </Section>
  );
  const ordersSection = (
      <Section id="orders" title="案件明細" aside={`${n(t.orders, "件")}，這個月簽約`}>
        <Panel>
          {d.orders.length === 0 ? <EmptyState title="這個月沒有新簽的案件" body="案件看的是簽約日。" /> : (
            <ul className="m-0 p-0 list-none">
              {d.orders.map((x) => (
                <Row key={x.id} title={caseLink(x.order, "")}
                  sub={<span className="flex flex-wrap items-center gap-x-3">{formatDate(x.on)} 簽約<Status kind={ORDER_STATUS[x.status]?.tone ?? "muted"}>{ORDER_STATUS[x.status]?.label ?? x.status}</Status></span>}
                  right={formatMoney(x.total)} />
              ))}
              <Total label={`簽約金額合計 ${n(t.orders, "件")}`} value={formatMoney(d.orders.reduce((a, x) => a + x.total, 0))} />
            </ul>
          )}
        </Panel>
        <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">簽約金額是合約上的錢；營業額看的是這個月實際確認入帳的錢，兩個不一定一樣。</p>
      </Section>
  );
  // 毛利、利潤是算出來的：只給一張「A － B ＝ C」的算式卡，A、B 點了就換去看那一項的明細
  const formula = (rows: { k: PnlKey; label: string; value: number; sign?: string }[], result: { label: string; value: number }) => (
    <Panel>
      <ul className="m-0 p-0 list-none">
        {rows.map((r) => (
          <li key={r.k} className="border-b border-border">
            <Link href={q(month === thisMonth ? null : month, r.k)} replace className="flex items-center justify-between gap-4 px-5 md:px-6 py-4 hover:bg-hover state-transition focus-ring">
              <span className="flex items-center gap-3 min-w-0"><span className="w-4 text-center text-muted-foreground tabular-nums" aria-hidden="true">{r.sign ?? ""}</span><span className="font-medium">{r.label}</span><span className="text-[13px] text-muted-foreground">看明細</span></span>
              <span className="shrink-0 tabular-nums font-semibold">{formatMoney(r.value)}</span>
            </Link>
          </li>
        ))}
        <li className="flex items-center justify-between gap-4 px-5 md:px-6 py-4 bg-muted/40">
          <span className="flex items-center gap-3"><span className="w-4 text-center text-muted-foreground" aria-hidden="true">＝</span><span className="font-semibold">{result.label}</span></span>
          <span className={`shrink-0 tabular-nums text-[18px] font-semibold ${result.value < 0 ? "text-danger" : ""}`}>{formatMoney(result.value)}</span>
        </li>
      </ul>
    </Panel>
  );
  const allLink = (
    <p className="m-0 px-5 md:px-0 text-[14px]">
      <Link href={q(month === thisMonth ? null : month, null)} replace className="underline underline-offset-4">看全部數字的明細與算法</Link>
    </p>
  );

  if (show) {
    const focus = {
      income: incomeSection,
      cost: costSection,
      company: companySection,
      orders: ordersSection,
      gross: formula([{ k: "income", label: "營業額", value: t.income }, { k: "cost", label: "成本", value: t.cost, sign: "－" }], { label: "毛利", value: t.gross }),
      profit: formula([{ k: "gross", label: "毛利", value: t.gross }, { k: "company", label: "公司成本", value: t.company, sign: "－" }], { label: "利潤", value: t.profit }),
    }[show];
    return (
      <>
        {header}
        {strip}
        {warn}
        {focus}
        {allLink}
      </>
    );
  }

  return (
    <>
      {header}
      {strip}
      {warn}
      {howSection}
      {incomeSection}
      {costSection}
      {companySection}
      {ordersSection}
    </>
  );
}
