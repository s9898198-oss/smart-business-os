import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/pricing";
import { cn } from "@/lib/cn";
import { createManualOrder, createQuote } from "./actions";
import { DAY_MODE, ORDER_STATUS, QUOTE_STATUS, dueLabel, type Deliverable } from "./labels";
import { loadCaseSocial } from "@/lib/social/case-posts";
import { casesByMonth, taipeiDay } from "@/lib/finance/month-detail";

export default async function OrderPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ tab?: string; month?: string; todo?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "order");
  const base = `/app/${slug}/order`;
  // 業主 12/13：從今日總覽點「待收款案件」→ 標題就是待收款案件、下面直接列出來；處理完一筆按返回接著下一筆
  const todo = sp.todo === "unpaid" ? "unpaid" : null;
  const header = todo
    ? <div className="px-5 md:px-0"><PageHeader back={{ href: `/app/${slug}`, label: "今日總覽" }} title="待收款案件" description="還沒收齊款的進行中案件（未收款、部分收款）。點一筆記收款，處理完按返回接著下一筆。" /></div>
    : <div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="報價與案件" description="報價成交後自動變成案件；也可以直接新增案件。準備期從簽約隔天起算，剩 7 天、剩 3 天、到期當天會提醒。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const tab = sp.tab === "quotes" ? "quotes" : sp.tab === "closed" ? "closed" : "cases";
  const canMoney = ctx.permissions.has("revenue.manage");
  const today = todayTaipei();
  const thisMonth = today.slice(0, 7);
  // 業主 12/13：這頁不放經營數字（今日總覽有），改成「每月案件」，點某個月只看那個月簽的案件
  const pick = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") ? sp.month! : null;
  const supabase = await createClient();

  const [{ data: orders }, { data: quotes }, { data: customers }] = await Promise.all([
    supabase.from("orders").select("id, code, title, status, total, paid_total, due_on, signed_on, created_at, service_end_on, delivered_at, day_mode, holidays, prep_r7_on, prep_r3_on, started_on, customer_id, customers!orders_tenant_id_customer_id_fkey(name), order_deliverables(label, target_qty, scheduled_qty, done_qty)")
      .eq("tenant_id", ctx.tenant.id).order("due_on", { ascending: true, nullsFirst: false }).limit(300),
    supabase.from("quotes").select("id, code, title, status, total, created_at, customers!quotes_tenant_id_customer_id_fkey(name)").eq("tenant_id", ctx.tenant.id).order("created_at", { ascending: false }).limit(100),
    supabase.from("customers").select("id, name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("name").limit(500),
  ]);
  const open = (orders ?? []).filter((o) => o.status !== "cancelled" && !o.delivered_at);
  const closed = (orders ?? []).filter((o) => o.status === "cancelled" || o.delivered_at);
  const left = new Map<string, number | null>();
  await Promise.all(open.filter((o) => o.due_on).map(async (o) => {
    const { data } = await supabase.rpc("prep_days_left", { p_due: o.due_on, p_mode: o.day_mode, p_holidays: o.holidays ?? [] });
    left.set(o.id, data as number | null);
  }));
  // 社群發布狀況（綁了社群帳號的案件才有；沒有社群權限時讀不到，自然不顯示）
  const signedMonth = (o: { signed_on: string | null; created_at: string }) => (o.signed_on ?? taipeiDay(o.created_at)).slice(0, 7);
  // 最近 6 個月放成一排格子；更早、有案件的月份放在下面一行小字
  const allMonths = casesByMonth(orders ?? [], thisMonth, 36);
  const months = allMonths.slice(0, 6), older = allMonths.slice(6).filter((m) => m.count > 0);
  const picked = pick ? (orders ?? []).filter((o) => o.status !== "cancelled" && signedMonth(o) === pick).sort((a, b) => (a.signed_on ?? "").localeCompare(b.signed_on ?? "")) : [];
  const monthName = (m: string) => (m.slice(0, 4) === thisMonth.slice(0, 4) ? `${Number(m.slice(5))} 月` : `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`);
  const unpaid = open.filter((o) => o.status === "pending" || o.status === "partial");
  const listed = todo ? unpaid : pick ? picked : tab === "quotes" ? [] : tab === "closed" ? closed : open;
  const social = await loadCaseSocial(supabase, ctx.tenant.id, listed.map((o) => ({ id: o.id, service_end_on: o.service_end_on, due_on: o.due_on, deliverables: (o.order_deliverables ?? []) as Deliverable[] })));
  const stages = open.map((o) => dueLabel(left.get(o.id), o.due_on, o, today).stage);
  const count = (k: string) => stages.filter((x) => x === k).length;
  const overdue = count("overdue"), dueToday = count("today"), r3 = count("r3"), r7 = count("r7");
  const tabLink = (key: string, label: string, n: number) => (
    <Link href={`${base}?tab=${key}`} className={cn("inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border text-[13px]", !pick && tab === key ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>
      {label}<span className="tabular-nums opacity-70">{n}</span>
    </Link>
  );

  const listPanel = (
        <Panel>
          {listed.length === 0 ? (
            todo ? <EmptyState title="沒有待收款的案件" body="進行中的案件都收齊款了。" />
              : pick ? <EmptyState title={`${monthName(pick)}沒有新簽的案件`} body="這裡看的是簽約日；取消的案件不算。" />
              : <EmptyState title={tab === "cases" ? "目前沒有進行中的案件" : "還沒有結案的案件"} body="報價成交後會自動出現在這裡，也可以從下方直接新增案件。" />
          ) : (
            <ul className="m-0 p-0 list-none">
              {listed.map((o) => {
                const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null;
                const st = ORDER_STATUS[o.status];
                const due = dueLabel(left.get(o.id), o.due_on, o, today);
                return (
                  <li key={o.id} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/${o.id}`} className="grid gap-1.5 px-5 md:px-6 py-3.5 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                      <span className="flex flex-col gap-0.5 min-w-0">
                        <span className="font-medium">{o.title || o.code}<span className="text-muted-foreground font-normal">・{c?.name}</span></span>
                        {/* 業主 12/13：這一行只放短影音發了幾篇、圖文發了幾篇、幾號合作截止 */}
                        <span className="text-[13px] text-muted-foreground">
                          {[...((o.order_deliverables ?? []) as Deliverable[]).map((d) => `${d.label} 已發 ${d.done_qty}／${d.target_qty}`), o.service_end_on ? `${formatDate(o.service_end_on)} 合作截止` : ""].filter(Boolean).join("・") || o.code}
                        </span>
                        {social.get(o.id)?.alert.beyond || social.get(o.id)?.alert.failed ? (
                          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                            {social.get(o.id)!.alert.beyond ? <Status kind="danger">{social.get(o.id)!.alert.beyond} 篇排到合作截止之後</Status> : null}
                            {social.get(o.id)!.alert.failed ? <Status kind="danger">{social.get(o.id)!.alert.failed} 篇發布失敗</Status> : null}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-4 gap-y-1 md:justify-end">
                        {o.delivered_at ? <Status kind="ok">已結案</Status> : o.status === "cancelled" ? null : <Status kind={due.tone}>{due.text}</Status>}
                        <Status kind={st.tone}>{st.label}</Status>
                        <span className="tabular-nums font-semibold">{formatMoney(o.total)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
  );
  if (todo) {
    return (
      <>
        {header}
        <div className="px-5 md:px-0 flex items-baseline justify-between gap-3">
          <h2 className="m-0 text-[14px] font-semibold">{unpaid.length} 件・還差 {formatMoney(unpaid.reduce((x, o) => x + Number(o.total) - Number(o.paid_total), 0))}</h2>
          <Link href={base} className="text-[12px] text-muted-foreground underline underline-offset-4">看全部案件</Link>
        </div>
        {listPanel}
      </>
    );
  }

  return (
    <>
      {header}
      <Section title="每月案件" aside={canMoney ? <span className="flex gap-3"><Link href={`${base}/expenses`} className="underline underline-offset-4">公司費用</Link><Link href={`${base}/shares`} className="underline underline-offset-4">分潤報表</Link></span> : "依簽約日"}>
        <StatStrip stats={months.map((m) => ({
          label: monthName(m.month), value: `${m.count} 件`, note: m.count ? `簽約 ${formatMoney(m.total)}` : "沒有新簽",
          href: pick === m.month ? base : `${base}?month=${m.month}`, active: pick === m.month,
        }))} />
        {older.length ? (
          <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">更早：{older.map((m, i) => (
            <span key={m.month}>{i ? "・" : ""}<Link href={`${base}?month=${m.month}`} className={cn("underline underline-offset-4", pick === m.month && "text-foreground font-medium")}>{monthName(m.month)}（{m.count} 件）</Link></span>
          ))}</p>
        ) : null}
      </Section>
      {overdue || dueToday || r3 || r7 ? (
        <div className="px-5 md:px-0 flex flex-wrap gap-3 text-[14px]">
          {overdue ? <Status kind="danger">{overdue} 件準備期逾期</Status> : null}
          {dueToday ? <Status kind="danger">{dueToday} 件今天到期</Status> : null}
          {r3 ? <Status kind="danger">{r3} 件剩 3 天內</Status> : null}
          {r7 ? <Status kind="warn">{r7} 件剩 7 天內</Status> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2 px-5 md:px-0">
        {tabLink("cases", "進行中案件", open.length)}
        {tabLink("quotes", "報價", (quotes ?? []).filter((q) => q.status === "draft" || q.status === "sent").length)}
        {tabLink("closed", "已結案／取消", closed.length)}
      </div>

      {pick ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 md:px-0">
          <h2 className="m-0 text-[14px] font-semibold">{monthName(pick)}簽約的案件・{picked.length} 件{picked.length ? `・合計 ${formatMoney(picked.reduce((a, o) => a + Number(o.total), 0))}` : ""}</h2>
          <span className="flex gap-3 text-[12px] text-muted-foreground">
            {canMoney ? <Link href={`${base}/numbers?month=${pick}`} className="underline underline-offset-4">看 {monthName(pick)}經營數字</Link> : null}
            <Link href={base} className="underline underline-offset-4">回到全部案件</Link>
          </span>
        </div>
      ) : null}

      {pick || tab !== "quotes" ? (
        listPanel
      ) : (
        <Panel>
          {(quotes ?? []).length === 0 ? <EmptyState title="還沒有報價" body="從下方選客戶建立第一張報價。" /> : (
            <ul className="m-0 p-0 list-none">
              {(quotes ?? []).map((q) => {
                const c = (Array.isArray(q.customers) ? q.customers[0] : q.customers) as { name: string } | null;
                const st = QUOTE_STATUS[q.status];
                return (
                  <li key={q.id} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/quotes/${q.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 md:px-6 py-3.5 hover:bg-hover">
                      <span className="flex flex-col min-w-0"><span className="font-medium">{q.title || q.code}<span className="text-muted-foreground font-normal">・{c?.name}</span></span><span className="text-[13px] text-muted-foreground font-mono">{q.code}</span></span>
                      <span className="flex items-center gap-4"><Status kind={st.tone}>{st.label}</Status><span className="tabular-nums font-semibold">{formatMoney(q.total)}</span></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}

      <Section title="新增案件" aside="不用報價、直接記一筆">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={createManualOrder} hidden={{ slug }} submit="新增案件" kind="primary">
            <div className="grid gap-3 md:grid-cols-3">
              <L label="案件名稱" className="md:col-span-2"><Input name="title" required maxLength={80} placeholder="品牌短影音｜方案三" /></L>
              <L label="金額（元）"><Input name="amount" required inputMode="decimal" placeholder="39990" /></L>
              <L label="客戶" className="md:col-span-2" hint="新客戶請先到「客戶 → 新增客戶」建立，那裡也可以直接選方案建案件">
                <Select name="customerId" required defaultValue="">{[<option key="" value="" disabled>選擇客戶</option>, ...(customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)]}</Select>
              </L>
              <L label="簽約日"><Input name="signedOn" type="date" required defaultValue={today} /></L>
              <L label="準備天數" hint="從簽約隔天起算"><Input name="workDays" inputMode="numeric" defaultValue={25} /></L>
              <L label="怎麼算"><Select name="dayMode" defaultValue="business">{Object.entries(DAY_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
              <L label="服務月數" hint="從準備到期日起算，例：方案三 3"><Input name="serviceMonths" inputMode="numeric" placeholder="3" /></L>
              <L label="休假日" className="md:col-span-3" hint="只有「工作天」才扣，用逗號或空白分開，例：2026-12-25, 2027-01-01"><Input name="holidays" maxLength={1500} /></L>
              <L label="交付內容" className="md:col-span-2" hint="例：短影音 30、圖文 30（可空白）"><Input name="deliverables" maxLength={300} placeholder="短影音 30、圖文 30" /></L>
            </div>
          </ActionForm>
        </Panel>
      </Section>

      <Section title="新增報價">
        <Panel className="px-5 md:px-6 py-5">
          {(customers ?? []).length ? (
            <ActionForm action={createQuote} hidden={{ slug }} submit="建立報價" inline>
              <L label="客戶" className="md:w-56"><Select name="customerId" required defaultValue="">{[<option key="" value="" disabled>選擇客戶</option>, ...(customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)]}</Select></L>
              <L label="報價名稱" className="md:w-64"><Input name="title" maxLength={80} placeholder="品牌短影音方案" /></L>
              <L label="來源" className="md:w-36">
                <Select name="source" defaultValue="manual"><option value="manual">一般</option><option value="line">LINE</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="website">網站</option><option value="referral">介紹</option></Select>
              </L>
            </ActionForm>
          ) : <p className="m-0 text-[14px] text-subtle-foreground">要先有客戶才能報價。<Link href={`/app/${slug}/crm`} className="underline underline-offset-4">到「客戶」新增</Link></p>}
        </Panel>
      </Section>
    </>
  );
}
