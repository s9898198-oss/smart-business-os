import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader, Panel, Section, Status, Tag, todayTaipei } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { bestPromotion, describePlan, describePromotion, formatMoney, type Billing, type Promotion } from "@/lib/pricing";
import { catalogGate } from "./data";
import { createProduct, savePromotion, setPromotionStatus } from "./actions";
import { ActionForm, BillingFields, L, PromotionValueFields, Textarea } from "./forms";
import { Select } from "@/components/ui/field";

type Plan = { id: string; product_id: string; name: string; billing: Billing; amount: number; currency: string; service_months: number | null; gift_days: number; trial_days: number; is_default: boolean; status: string };

export default async function CatalogPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ archived?: string }> }) {
  const { slug } = await params;
  const { archived } = await searchParams;
  const gate = await catalogGate(slug);
  const header = (actions?: React.ReactNode) => (
    <div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="商品與價格" description="在這裡設定要賣什麼、賣多少。改價不會影響已成交的訂單。" actions={actions} /></div>
  );
  if (!gate.ok) return (<>{header()}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const showArchived = archived === "1";

  const supabase = await createClient();
  const [{ data: products }, { data: plans }, { data: promos }] = await Promise.all([
    supabase.from("products").select("id, name, description, kind, status, sort_order, created_at").eq("tenant_id", ctx.tenant.id).order("sort_order").order("created_at"),
    supabase.from("price_plans").select("id, product_id, name, billing, amount, currency, service_months, gift_days, trial_days, is_default, status").eq("tenant_id", ctx.tenant.id).eq("status", "active"),
    supabase.from("promotions").select("id, name, kind, value, product_id, starts_on, ends_on, status").eq("tenant_id", ctx.tenant.id).order("created_at", { ascending: false }),
  ]);
  const today = todayTaipei();
  const allPromos = (promos ?? []) as Promotion[];
  const list = (products ?? []).filter((p) => showArchived || p.status === "active");
  const archivedCount = (products ?? []).filter((p) => p.status === "archived").length;
  const storePromos = allPromos.filter((p) => !p.product_id);
  const canRevenue = ctx.permissions.has("revenue.manage");

  return (
    <>
      {header(canRevenue ? <Link href={`/app/${slug}/catalog/partners`} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">合作夥伴與分潤</Link> : null)}

      <Section title="商品" aside={archivedCount ? <Link href={showArchived ? `/app/${slug}/catalog` : `/app/${slug}/catalog?archived=1`} className="underline underline-offset-4">{showArchived ? "隱藏已封存" : `顯示已封存（${archivedCount}）`}</Link> : undefined}>
        <Panel>
          {list.length === 0 ? (
            <EmptyState title="還沒有商品" body="先新增第一個商品，例如「品牌短影音｜方案一」，售價 23,800、服務期間 2 個月。" />
          ) : (
            <ul className="m-0 p-0 list-none">
              {list.map((p) => {
                const plan = ((plans ?? []) as Plan[]).find((x) => x.product_id === p.id && x.is_default) ?? ((plans ?? []) as Plan[]).find((x) => x.product_id === p.id);
                const promo = plan ? bestPromotion(plan.amount, p.id, allPromos, today) : null;
                return (
                  <li key={p.id} className="border-b border-border last:border-b-0">
                    <Link href={`/app/${slug}/catalog/${p.id}`} className="grid gap-1 px-5 md:px-6 py-4 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                      <span className="flex flex-col gap-1 min-w-0">
                        <span className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{p.name}</span>
                          {p.kind === "bundle" ? <Tag>組合</Tag> : null}
                          {p.status === "archived" ? <Status kind="muted">已封存</Status> : null}
                        </span>
                        <span className="text-[13px] text-muted-foreground">{plan ? describePlan(plan) : "還沒有價格"}{promo ? `・${promo.promotion.name}` : ""}</span>
                      </span>
                      <span className="flex items-baseline gap-2 tabular-nums md:justify-end">
                        {plan && promo ? <span className="text-[13px] text-muted-foreground line-through">{formatMoney(plan.amount, plan.currency)}</span> : null}
                        <span className="text-[17px] font-semibold">{plan ? formatMoney(promo ? promo.amount : plan.amount, plan.currency) : "—"}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="新增商品">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={createProduct} hidden={{ slug }} submit="新增商品" kind="primary">
            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_160px]">
              <L label="商品名稱"><Input name="name" required maxLength={80} placeholder="品牌短影音｜方案一" /></L>
              <L label="類型">
                <Select name="kind" defaultValue="single"><option value="single">單一商品</option><option value="bundle">組合商品（例：網站＋系統）</option></Select>
              </L>
            </div>
            <L label="內容說明" hint="客人會在報價單上看到"><Textarea name="description" maxLength={1000} placeholder={"社群操作兩個月\n13 支短影音、13 篇圖文\n經營報告一份"} /></L>
            <div className="flex flex-wrap gap-3">
              <L label="售價（元）" className="md:w-40"><Input name="amount" required inputMode="decimal" placeholder="23800" /></L>
              <BillingFields />
            </div>
          </ActionForm>
        </Panel>
      </Section>

      <Section title="全店優惠" aside="套用到所有商品；只取對客人最划算的一個，不會疊加">
        <Panel>
          {storePromos.length ? (
            <ul className="m-0 p-0 list-none">
              {storePromos.map((p) => (
                <li key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
                  <span className="flex flex-col">
                    <span className="font-medium">{p.name}</span>
                    <span className="text-[13px] text-muted-foreground">{describePromotion(p)}・{p.starts_on ?? "即日起"} ～ {p.ends_on ?? "不限期"}</span>
                  </span>
                  <span className="flex items-center gap-3">
                    {p.status === "archived" ? <Status kind="muted">已停止</Status> : <Status kind="ok">進行中</Status>}
                    <ActionForm action={setPromotionStatus} hidden={{ slug, id: p.id, status: p.status === "archived" ? "active" : "archived" }} submit={p.status === "archived" ? "恢復" : "停止"} kind="ghost" />
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="px-5 md:px-6 py-4">
            <ActionForm action={savePromotion} hidden={{ slug }} submit="新增全店優惠" inline resetOnSuccess>
              <L label="優惠名稱" className="md:w-48"><Input name="name" required maxLength={60} placeholder="開幕九折" /></L>
              <PromotionValueFields kind="percent" />
              <L label="開始日" className="md:w-40"><Input name="startsOn" type="date" /></L>
              <L label="結束日" className="md:w-40"><Input name="endsOn" type="date" /></L>
            </ActionForm>
          </div>
        </Panel>
      </Section>
    </>
  );
}
