import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { formatMoney, moneyInputValue } from "@/lib/pricing";
import { allocateShared, nextCharge } from "@/lib/finance/allocate";
import { addExpense, chargeSubscription, saveSubscription, setExpense } from "./actions";

const KIND: Record<string, string> = { ad: "廣告", subscription: "訂閱", topup: "儲值", other: "其他" };
const ALLOC: Record<string, string> = { company: "公司自己用", case: "歸某一個案件", shared: "多案共用（按服務天數攤）" };

export default async function ExpensesPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ month?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "order");
  const base = `/app/${slug}/order`;
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={<Link href={base} className="hover:underline underline-offset-4">報價與案件</Link>} title="公司費用" description="廣告、訂閱、其他營運費用。預計扣款和儲值不算進當月費用；多案共用的費用按當月服務天數攤到各案件。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("revenue.manage")) return (<>{header}<Panel><EmptyState title="沒有權限" body="公司費用只有老闆看得到。" /></Panel></>);
  const today = todayTaipei();
  const month = /^\d{4}-\d{2}$/.test(sp.month ?? "") ? sp.month! : today.slice(0, 7);
  const [y, m] = [+month.slice(0, 4), +month.slice(5, 7)];
  const next = m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, "0")}`;
  const supabase = await createClient();
  const t = ctx.tenant.id;
  const [{ data: exps }, { data: subs }, { data: orders }] = await Promise.all([
    supabase.from("company_expenses").select("id, kind, vendor, paid_on, amount, status, allocation, order_id, subscription_id, assumed, note, legacy_ref, company_expense_items(label, amount, note, sort_order)")
      .eq("tenant_id", t).gte("paid_on", `${month}-01`).lt("paid_on", `${next}-01`).order("paid_on").order("created_at"),
    supabase.from("company_subscriptions").select("id, name, vendor, amount, cycle, charge_day, started_on, status, assumed, note").eq("tenant_id", t).order("status").order("name"),
    supabase.from("orders").select("id, title, code, signed_on, due_on, service_start_on, service_end_on, status, customers!orders_tenant_id_customer_id_fkey(name)").eq("tenant_id", t).neq("status", "cancelled").order("signed_on", { ascending: false }).limit(300),
  ]);
  const list = exps ?? [];
  const live = list.filter((e) => e.status === "paid");
  const real = live.filter((e) => e.kind !== "topup");
  const sum = (xs: { amount: number }[]) => xs.reduce((a, x) => a + x.amount, 0);
  const orderName = new Map((orders ?? []).map((o) => { const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null; return [o.id, `${c?.name ?? ""}・${o.title || o.code}`]; }));
  // 多案共用：只攤已付、不是假設金額的
  const shared = allocateShared(real.filter((e) => e.allocation === "shared" && !e.assumed).map((e) => ({ id: e.id, amount: e.amount, paid_on: e.paid_on })), orders ?? []);
  const sharedBy = new Map<string, typeof shared.rows>();
  for (const r of shared.rows) sharedBy.set(r.expenseId, [...(sharedBy.get(r.expenseId) ?? []), r]);
  const monthEnd = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
  const upcoming = (subs ?? []).filter((s) => s.status === "active").map((s) => ({ s, at: nextCharge(s.charge_day, s.cycle as "monthly" | "yearly", s.started_on, month === today.slice(0, 7) ? today : `${month}-01`) }))
    .filter((x) => x.at && x.at <= monthEnd && !list.some((e) => e.subscription_id === x.s.id && e.paid_on === x.at && e.status !== "void"));

  return (
    <>
      {header}
      <div className="flex items-center gap-3 px-5 md:px-0 text-[14px]">
        <Link href={`${base}/expenses?month=${prev}`} className="underline underline-offset-4">上個月</Link>
        <span className="font-semibold">{y} 年 {m} 月</span>
        <Link href={`${base}/expenses?month=${next}`} className="underline underline-offset-4">下個月</Link>
      </div>
      <StatStrip stats={[
        { label: "本月費用（已付）", value: formatMoney(sum(real)) },
        { label: "廣告", value: formatMoney(sum(real.filter((e) => e.kind === "ad"))) },
        { label: "訂閱", value: formatMoney(sum(real.filter((e) => e.kind === "subscription"))) },
        { label: "其他", value: formatMoney(sum(real.filter((e) => e.kind === "other"))) },
      ]} />

      <Section title="本月支出" aside={`儲值 ${formatMoney(sum(live.filter((e) => e.kind === "topup")))} 另列，不算費用`}>
        <Panel>
          {!list.length ? <EmptyState title="這個月還沒有支出" body="在下方新增，或訂閱扣款後按「記一筆已扣款」。" /> : (
            <ul className="m-0 p-0 list-none">
              {list.map((e) => {
                const items = [...(e.company_expense_items ?? [])].sort((a, b) => a.sort_order - b.sort_order);
                return (
                  <li key={e.id} className="grid gap-2 px-5 md:px-6 py-3.5 border-b border-border last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <span className="flex flex-col gap-0.5 min-w-0">
                      <span className={`font-medium ${e.status === "void" ? "line-through text-muted-foreground" : ""}`}>{e.vendor || KIND[e.kind]}<span className="font-normal text-muted-foreground">・{KIND[e.kind]}・{formatDate(e.paid_on)}</span></span>
                      <span className="text-[13px] text-muted-foreground">
                        {e.allocation === "case" ? `歸 ${orderName.get(e.order_id!) ?? "案件"}` : ALLOC[e.allocation]}
                        {items.length ? `・${items.map((i) => `${i.label} ${formatMoney(i.amount)}`).join("＋")}` : ""}
                        {e.note ? `・${e.note}` : ""}{e.legacy_ref ? "・從均祐企業搬過來" : ""}
                      </span>
                      {sharedBy.get(e.id)?.length ? <span className="text-[12px] text-muted-foreground">攤到：{sharedBy.get(e.id)!.map((r) => `${orderName.get(r.orderId)} ${formatMoney(r.amount)}（${r.days}/${r.totalDays} 天${r.provisional ? "，暫定" : ""}）`).join("、")}</span> : null}
                      {shared.unallocated.some((u) => u.id === e.id) ? <span className="text-[12px] text-warn">這個月沒有服務中的案件，留在公司費用，不攤</span> : null}
                    </span>
                    <span className="flex flex-wrap items-center gap-2 md:justify-end">
                      <span className="tabular-nums font-semibold">{formatMoney(e.amount)}</span>
                      {e.status === "expected" ? <Status kind="warn">預計扣款{e.assumed ? "（金額是假設）" : ""}</Status> : e.status === "void" ? <Status kind="muted">已作廢</Status> : null}
                      {e.status === "expected" ? <ActionForm action={setExpense} hidden={{ slug, id: e.id, op: "paid" }} submit="已扣款" kind="ghost" /> : null}
                      {e.status !== "void" ? <ActionForm action={setExpense} hidden={{ slug, id: e.id, op: "void" }} submit="作廢" kind="ghost" /> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="新增支出">
        <Panel className="px-5 md:px-6 py-4">
          <ActionForm action={addExpense} hidden={{ slug }} submit="記錄" resetOnSuccess>
            <div className="grid gap-3 md:grid-cols-4">
              <L label="類型"><Select name="kind" defaultValue="ad">{Object.entries(KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
              <L label="廠商／名稱"><Input name="vendor" maxLength={60} placeholder="廣告廠商" /></L>
              <L label="日期"><Input name="paidOn" type="date" required defaultValue={today} /></L>
              <L label="金額（元）"><Input name="amount" inputMode="decimal" required placeholder="39990" /></L>
              <L label="歸屬"><Select name="allocation" defaultValue="company">{Object.entries(ALLOC).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
              <L label="案件" hint="歸某一個案件時才需要" className="md:col-span-2">
                <Select name="orderId" defaultValue=""><option value="">（不指定）</option>{(orders ?? []).map((o) => <option key={o.id} value={o.id}>{orderName.get(o.id)}</option>)}</Select>
              </L>
              <L label="狀態"><Select name="status" defaultValue="paid"><option value="paid">已付</option><option value="expected">預計扣款</option></Select></L>
              <L label="備註" className="md:col-span-3"><Input name="note" maxLength={500} /></L>
              <label className="flex items-center gap-2 text-[14px] self-end pb-2"><input type="checkbox" name="vendorCut" className="size-4" />廣告廠商抽成（÷1.2 拆成媒體費＋服務費）</label>
            </div>
          </ActionForm>
        </Panel>
      </Section>

      <Section title="訂閱" aside="扣款後按「記一筆已扣款」，同一天不會記兩次">
        <Panel>
          {upcoming.length ? <p className="m-0 px-5 md:px-6 pt-4 text-[13px] text-warn">這個月還會扣：{upcoming.map((x) => `${x.s.name} ${x.s.amount ? formatMoney(x.s.amount) : "金額未填"}（${formatDate(x.at)}）`).join("、")}。預計扣款不算進本月費用。</p> : null}
          {(subs ?? []).map((s) => {
            const at = nextCharge(s.charge_day, s.cycle as "monthly" | "yearly", s.started_on, today);
            return (
              <div key={s.id} className="grid gap-2 px-5 md:px-6 py-3.5 border-b border-border">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-medium">{s.name}<span className="font-normal text-muted-foreground">・{s.vendor || "—"}・{s.cycle === "yearly" ? "每年" : "每月"}{s.charge_day ? ` ${s.charge_day} 號` : ""}</span></span>
                  <span className="flex items-center gap-2">
                    <span className="tabular-nums font-semibold">{s.amount ? formatMoney(s.amount) : "金額未填"}</span>
                    {s.assumed ? <Status kind="warn">金額是假設</Status> : null}
                    {s.status === "paused" ? <Status kind="muted">已暫停</Status> : at ? <Status kind="ink">下次 {formatDate(at)}</Status> : null}
                  </span>
                </span>
                {s.status === "active" ? (
                  <ActionForm action={chargeSubscription} hidden={{ slug, id: s.id }} submit="記一筆已扣款" inline>
                    <L label="扣款日" className="w-40"><Input name="paidOn" type="date" defaultValue={at && at <= today ? at : today} /></L>
                    <L label="實際金額（元）" className="w-32"><Input name="amount" inputMode="decimal" defaultValue={s.amount ? moneyInputValue(s.amount) : ""} /></L>
                  </ActionForm>
                ) : null}
                <details className="text-[13px]">
                  <summary className="cursor-pointer text-muted-foreground">修改或暫停</summary>
                  <ActionForm action={saveSubscription} hidden={{ slug, id: s.id }} submit="儲存" inline className="mt-2">
                    <L label="金額（元）" className="w-28"><Input name="amount" inputMode="decimal" defaultValue={s.amount ? moneyInputValue(s.amount) : ""} /></L>
                    <L label="扣款日" className="w-20"><Input name="chargeDay" inputMode="numeric" defaultValue={s.charge_day ?? ""} /></L>
                    <L label="週期" className="w-24"><Select name="cycle" defaultValue={s.cycle}><option value="monthly">每月</option><option value="yearly">每年</option></Select></L>
                    <L label="狀態" className="w-24"><Select name="status" defaultValue={s.status}><option value="active">使用中</option><option value="paused">暫停</option></Select></L>
                    <L label="備註" className="w-56"><Input name="note" maxLength={500} defaultValue={s.note} /></L>
                  </ActionForm>
                </details>
              </div>
            );
          })}
          <details className="px-5 md:px-6 py-4">
            <summary className="cursor-pointer text-[14px] font-semibold">新增訂閱</summary>
            <ActionForm action={saveSubscription} hidden={{ slug }} submit="新增" inline resetOnSuccess className="mt-3">
              <L label="名稱" className="w-40"><Input name="name" required maxLength={60} placeholder="ChatGPT 訂閱" /></L>
              <L label="廠商" className="w-32"><Input name="vendor" maxLength={60} placeholder="OpenAI" /></L>
              <L label="金額（元）" className="w-28"><Input name="amount" inputMode="decimal" /></L>
              <L label="扣款日" className="w-20"><Input name="chargeDay" inputMode="numeric" placeholder="13" /></L>
              <L label="週期" className="w-24"><Select name="cycle" defaultValue="monthly"><option value="monthly">每月</option><option value="yearly">每年</option></Select></L>
            </ActionForm>
          </details>
        </Panel>
      </Section>
    </>
  );
}
