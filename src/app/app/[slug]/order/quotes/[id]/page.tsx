import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, Status, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { bestPromotion, describePlan, formatMoney, type Billing, type Promotion } from "@/lib/pricing";
import { addQuoteItem, convertQuote, removeQuoteItem, setQuoteStatus, updateQuote } from "../../actions";
import { QUOTE_STATUS } from "../../labels";

export default async function QuotePage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const gate = await moduleGate(slug, "order");
  const base = `/app/${slug}/order`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="報價" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const supabase = await createClient();
  const { data: q } = await supabase.from("quotes").select("id, code, title, status, valid_until, source, note, list_total, discount_total, total, order_id, customer_id, customers!quotes_tenant_id_customer_id_fkey(name)")
    .eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
  if (!q) notFound();
  const [{ data: items }, { data: plans }, { data: promos }] = await Promise.all([
    supabase.from("quote_items").select("id, name, description, billing, service_months, gift_days, trial_days, quantity, unit_amount, discount_amount, promotion_name, line_total").eq("quote_id", id).order("sort_order"),
    supabase.from("price_plans").select("id, name, billing, amount, service_months, gift_days, trial_days, product_id, products!inner(name, status, sort_order)").eq("tenant_id", ctx.tenant.id).eq("status", "active").eq("products.status", "active"),
    supabase.from("promotions").select("id, name, kind, value, product_id, starts_on, ends_on, status").eq("tenant_id", ctx.tenant.id).eq("status", "active"),
  ]);
  const c = (Array.isArray(q.customers) ? q.customers[0] : q.customers) as { name: string } | null;
  const editable = q.status === "draft" || q.status === "sent";
  const st = QUOTE_STATUS[q.status];
  const today = todayTaipei();
  const planOptions = (plans ?? []).map((pl) => {
    const prod = (Array.isArray(pl.products) ? pl.products[0] : pl.products) as { name: string; sort_order: number };
    const best = bestPromotion(pl.amount, pl.product_id, (promos ?? []) as Promotion[], today);
    return { id: pl.id, sort: prod.sort_order, label: `${prod.name}${pl.name !== "原價" ? `（${pl.name}）` : ""}｜${formatMoney(best ? best.amount : pl.amount)}${best ? `（原價 ${formatMoney(pl.amount)}）` : ""}・${describePlan(pl as { billing: Billing; service_months: number | null; gift_days: number; trial_days: number })}` };
  }).sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label));

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader eyebrow={<Link href={`${base}?tab=quotes`} className="hover:underline underline-offset-4">報價</Link>} title={q.title || q.code}
          description={<span>{c?.name}・<span className="font-mono">{q.code}</span></span>} actions={<Status kind={st.tone}>{st.label}</Status>} />
      </div>

      <Section title="報價內容" aside="加入時就記下當下的價格與優惠，之後改價不影響這張報價">
        <Panel>
          {(items ?? []).length === 0 ? <EmptyState title="還沒有項目" body="從下方選擇商品加入。" /> : (
            <ul className="m-0 p-0 list-none">
              {(items ?? []).map((it) => (
                <li key={it.id} className="grid gap-2 px-5 md:px-6 py-4 border-b border-border md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
                  <span className="flex flex-col gap-1 min-w-0">
                    <span className="font-medium">{it.name}{it.quantity > 1 ? ` × ${it.quantity}` : ""}</span>
                    <span className="text-[13px] text-muted-foreground">{describePlan(it as { billing: Billing; service_months: number | null; gift_days: number; trial_days: number })}</span>
                    {it.description ? <span className="text-[13px] text-subtle-foreground whitespace-pre-line">{it.description}</span> : null}
                  </span>
                  <span className="flex flex-col items-start md:items-end gap-1 tabular-nums">
                    {it.discount_amount ? <span className="text-[13px] text-muted-foreground"><span className="line-through">{formatMoney(it.unit_amount * it.quantity)}</span>　{it.promotion_name}</span> : null}
                    <span className="text-[17px] font-semibold">{formatMoney(it.line_total)}</span>
                    {editable ? <ActionForm action={removeQuoteItem} hidden={{ slug, id: it.id, quoteId: id }} submit="移除" kind="ghost" /> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-col items-end gap-1 px-5 md:px-6 py-4 tabular-nums">
            {q.discount_total ? <span className="text-[13px] text-muted-foreground">原價 {formatMoney(q.list_total)}・優惠 −{formatMoney(q.discount_total)}</span> : null}
            <span className="text-[13px] text-muted-foreground">合計</span>
            <span className="text-[24px] font-semibold tracking-[-0.02em]">{formatMoney(q.total)}</span>
          </div>
          {editable ? (
            <div className="px-5 md:px-6 py-4 border-t border-border">
              {planOptions.length ? (
                <ActionForm action={addQuoteItem} hidden={{ slug, quoteId: id }} submit="加入" inline>
                  <L label="商品" className="md:flex-1 md:min-w-[320px]">
                    <Select name="planId" required defaultValue="">{[<option key="" value="" disabled>選擇商品與價格</option>, ...planOptions.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)]}</Select>
                  </L>
                  <L label="數量" className="md:w-24"><Input name="quantity" inputMode="numeric" defaultValue={1} /></L>
                </ActionForm>
              ) : <p className="m-0 text-[14px] text-subtle-foreground">還沒有商品。請老闆或店長先到「商品與價格」新增。</p>}
            </div>
          ) : null}
        </Panel>
      </Section>

      {editable ? (
        <>
          <Section title="成交">
            <Panel className="px-5 md:px-6 py-5">
              <ActionForm action={convertQuote} hidden={{ slug, id }} submit="成交，建立案件" kind="primary" inline>
                <L label="簽約日" className="md:w-44" hint="期限從隔天起算 25 個工作天"><Input name="signedOn" type="date" required defaultValue={today} /></L>
              </ActionForm>
              <div className="flex flex-wrap gap-2 mt-4">
                {q.status === "draft" ? <ActionForm action={setQuoteStatus} hidden={{ slug, id, status: "sent" }} submit="標記為已送出" /> : null}
                <ActionForm action={setQuoteStatus} hidden={{ slug, id, status: "rejected" }} submit="客人未接受" kind="ghost" />
                <ActionForm action={setQuoteStatus} hidden={{ slug, id, status: "cancelled" }} submit="取消報價" kind="ghost" />
              </div>
            </Panel>
          </Section>
          <Section title="報價資訊">
            <Panel className="px-5 md:px-6 py-5">
              <ActionForm action={updateQuote} hidden={{ slug, id }} submit="儲存">
                <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_200px]">
                  <L label="報價名稱"><Input name="title" maxLength={80} defaultValue={q.title} /></L>
                  <L label="有效期限"><Input name="validUntil" type="date" defaultValue={q.valid_until ?? ""} /></L>
                </div>
                <L label="備註"><Textarea name="note" maxLength={2000} defaultValue={q.note} /></L>
              </ActionForm>
            </Panel>
          </Section>
        </>
      ) : q.order_id ? (
        <Panel className="px-5 md:px-6 py-4"><Link href={`${base}/${q.order_id}`} className="font-medium underline underline-offset-4">查看成交的案件</Link></Panel>
      ) : null}
    </>
  );
}
