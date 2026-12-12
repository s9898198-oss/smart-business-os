import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, Tag, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import {
  bestPromotion, bundleAllocationGap, describePlan, describePromotion, formatMoney, formatPercent, moneyInputValue,
  type Billing, type Promotion,
} from "@/lib/pricing";
import { catalogGate } from "../data";
import { formatDeliverables, type DeliverableSpec } from "@/lib/deliverables";
import {
  removeBundleItem, saveBundleItem, savePlan, savePromotion, saveProductModules, saveShareRule, setPlanStatus, setPromotionStatus, updateProduct,
} from "../actions";
import { ActionForm, BillingFields, L, PromotionValueFields, ShareValueFields, Textarea } from "../forms";

type Plan = { id: string; name: string; billing: Billing; amount: number; currency: string; service_months: number | null; gift_days: number; trial_days: number; is_default: boolean; status: string };

export default async function ProductPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const gate = await catalogGate(slug);
  if (!gate.ok) {
    return (<><div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="商品與價格" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  }
  const { ctx } = gate;
  const supabase = await createClient();
  const { data: product } = await supabase.from("products").select("id, name, description, kind, status, requires_modules, deliverables").eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
  if (!product) notFound();

  const canRevenue = ctx.permissions.has("revenue.manage");
  const [{ data: plans }, { data: promos }, { data: items }, { data: allProducts }, { data: pm }, { data: rules }, { data: partners }] = await Promise.all([
    supabase.from("price_plans").select("id, name, billing, amount, currency, service_months, gift_days, trial_days, is_default, status").eq("tenant_id", ctx.tenant.id).eq("product_id", id).order("sort_order").order("created_at"),
    supabase.from("promotions").select("id, name, kind, value, product_id, starts_on, ends_on, status").eq("tenant_id", ctx.tenant.id).or(`product_id.eq.${id},product_id.is.null`).order("created_at", { ascending: false }),
    supabase.from("bundle_items").select("id, product_id, allocated_amount, products!bundle_items_tenant_id_product_id_fkey(name)").eq("tenant_id", ctx.tenant.id).eq("bundle_id", id).order("sort_order").order("created_at"),
    supabase.from("products").select("id, name, kind").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order"),
    supabase.from("product_modules").select("module_key").eq("tenant_id", ctx.tenant.id).eq("product_id", id),
    canRevenue
      ? supabase.from("revenue_share_rules").select("id, partner_id, share_type, value, effective_from, effective_to, note, partners(name)").eq("tenant_id", ctx.tenant.id).eq("product_id", id).order("effective_from", { ascending: false })
      : Promise.resolve({ data: [] }),
    canRevenue ? supabase.from("partners").select("id, name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("name") : Promise.resolve({ data: [] }),
  ]);

  const today = todayTaipei();
  const planList = (plans ?? []) as Plan[];
  const activePlans = planList.filter((p) => p.status === "active");
  const defaultPlan = activePlans.find((p) => p.is_default) ?? activePlans[0];
  const promoList = (promos ?? []) as Promotion[];
  const ownPromos = promoList.filter((p) => p.product_id === id);
  const best = defaultPlan ? bestPromotion(defaultPlan.amount, id, promoList, today) : null;
  const bundleRows = (items ?? []).map((x) => ({ ...x, name: (Array.isArray(x.products) ? x.products[0] : x.products as { name: string } | null)?.name ?? "（已封存商品）" }));
  const gap = product.kind === "bundle" && defaultPlan ? bundleAllocationGap(defaultPlan.amount, bundleRows.map((x) => x.allocated_amount)) : 0;
  const candidates = (allProducts ?? []).filter((p) => p.id !== id && p.kind !== "bundle" && !bundleRows.some((b) => b.product_id === p.id));
  const moduleKeys = new Set((pm ?? []).map((x) => x.module_key));
  const base = `/app/${slug}/catalog`;

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader
          eyebrow={<Link href={base} className="hover:underline underline-offset-4">商品與價格</Link>}
          title={product.name}
          description={defaultPlan ? (
            <span className="tabular-nums">
              {best ? <><span className="line-through text-muted-foreground">{formatMoney(defaultPlan.amount, defaultPlan.currency)}</span>　<strong className="text-foreground">{formatMoney(best.amount, defaultPlan.currency)}</strong>（{best.promotion.name}）</> : <strong className="text-foreground">{formatMoney(defaultPlan.amount, defaultPlan.currency)}</strong>}
              　{describePlan(defaultPlan)}
            </span>
          ) : "還沒有價格"}
          actions={<span className="flex gap-2">{product.kind === "bundle" ? <Tag>組合</Tag> : null}{product.status === "archived" ? <Status kind="muted">已封存</Status> : null}</span>}
        />
      </div>

      <Section title="基本資料">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={updateProduct} hidden={{ slug, id }} submit="儲存">
            <L label="商品名稱"><Input name="name" required maxLength={80} defaultValue={product.name} /></L>
            <L label="內容說明" hint="客人會在報價單上看到"><Textarea name="description" maxLength={1000} defaultValue={product.description} /></L>
            <L label="交付內容" hint="成交後自動變成案件的交付進度，例：短影音 30、圖文 30"><Input name="deliverables" maxLength={300} defaultValue={formatDeliverables(product.deliverables as DeliverableSpec[])} placeholder="短影音 30、圖文 30" /></L>
            <L label="狀態" className="md:w-48" hint="封存後不能再加入新報價，舊報價與案件不受影響">
              <Select name="status" defaultValue={product.status}><option value="active">販售中</option><option value="archived">封存</option></Select>
            </L>
            {ctx.tenant.isPlatform ? (
              <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
                <legend className="text-[13px] font-medium mb-1.5">購買前需要先具備的功能</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2">
                  {ctx.modules.map((m) => (
                    <label key={m.key} className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="requires" value={m.key} defaultChecked={(product.requires_modules ?? []).includes(m.key)} className="size-4 accent-[var(--foreground)]" />{m.name}</label>
                  ))}
                </div>
              </fieldset>
            ) : null}
          </ActionForm>
        </Panel>
      </Section>

      <Section title="價格方案" aside="同一商品可以有多個價格，例如一次付清、月繳">
        <Panel>
          {planList.map((p) => (
            <div key={p.id} className="px-5 md:px-6 py-4 border-b border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="flex items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  {p.is_default && p.status === "active" ? <Tag>預設</Tag> : null}
                  {p.status === "archived" ? <Status kind="muted">已封存</Status> : null}
                </span>
                <ActionForm action={setPlanStatus} hidden={{ slug, id: p.id, status: p.status === "archived" ? "active" : "archived" }} submit={p.status === "archived" ? "恢復" : "封存"} kind="ghost" />
              </div>
              {p.status === "active" ? (
                <ActionForm action={savePlan} hidden={{ slug, id: p.id, productId: id }} submit="儲存" inline>
                  <PlanFields plan={p} />
                </ActionForm>
              ) : <p className="m-0 text-[13px] text-muted-foreground">{formatMoney(p.amount, p.currency)}・{describePlan(p)}</p>}
            </div>
          ))}
          <div className="px-5 md:px-6 py-4">
            <p className="m-0 mb-3 text-[13px] font-medium">新增價格方案</p>
            <ActionForm action={savePlan} hidden={{ slug, productId: id }} submit="新增" inline resetOnSuccess>
              <PlanFields />
            </ActionForm>
          </div>
        </Panel>
      </Section>

      <Section title="這個商品的優惠" aside="只取對客人最划算的一個，不會疊加">
        <Panel>
          {ownPromos.map((p) => (
            <div key={p.id} className="px-5 md:px-6 py-4 border-b border-border">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
                <span className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{p.name}</span>
                  <span className="text-[13px] text-muted-foreground">{describePromotion(p)}</span>
                  {p.status === "archived" ? <Status kind="muted">已停止</Status> : best?.promotion.id === p.id ? <Status kind="ok">目前套用</Status> : null}
                </span>
                <ActionForm action={setPromotionStatus} hidden={{ slug, id: p.id, status: p.status === "archived" ? "active" : "archived" }} submit={p.status === "archived" ? "恢復" : "停止"} kind="ghost" />
              </div>
              <ActionForm action={savePromotion} hidden={{ slug, id: p.id, productId: id }} submit="儲存" inline>
                <L label="優惠名稱" className="md:w-48"><Input name="name" required maxLength={60} defaultValue={p.name} /></L>
                <PromotionValueFields kind={p.kind} value={p.kind === "percent" ? String(p.value / 100) : moneyInputValue(p.value)} />
                <L label="開始日" className="md:w-40"><Input name="startsOn" type="date" defaultValue={p.starts_on ?? ""} /></L>
                <L label="結束日" className="md:w-40"><Input name="endsOn" type="date" defaultValue={p.ends_on ?? ""} /></L>
              </ActionForm>
            </div>
          ))}
          <div className="px-5 md:px-6 py-4">
            <p className="m-0 mb-3 text-[13px] font-medium">新增優惠</p>
            <ActionForm action={savePromotion} hidden={{ slug, productId: id }} submit="新增" inline resetOnSuccess>
              <L label="優惠名稱" className="md:w-48"><Input name="name" required maxLength={60} placeholder="限時優惠" /></L>
              <PromotionValueFields />
              <L label="開始日" className="md:w-40"><Input name="startsOn" type="date" /></L>
              <L label="結束日" className="md:w-40"><Input name="endsOn" type="date" /></L>
            </ActionForm>
          </div>
        </Panel>
      </Section>

      {product.kind === "bundle" ? (
        <Section title="組合內容與拆帳" aside="拆帳金額用來計算分潤，例：69,800 ＝ 網站 39,800 ＋ 系統 30,000">
          <Panel>
            {gap !== 0 && defaultPlan ? (
              <div className="px-5 md:px-6 pt-4"><Notice kind="warn">拆帳金額加總和組合售價 {formatMoney(defaultPlan.amount)} 差了 {formatMoney(Math.abs(gap))}（{gap > 0 ? "少" : "多"}），分潤報表會對不起來。</Notice></div>
            ) : null}
            {bundleRows.map((b) => (
              <div key={b.id} className="flex flex-wrap items-end justify-between gap-3 px-5 md:px-6 py-4 border-b border-border">
                <span className="font-medium self-center">{b.name}</span>
                <span className="flex flex-wrap items-end gap-2">
                  <ActionForm action={saveBundleItem} hidden={{ slug, id: b.id, bundleId: id }} submit="儲存" inline>
                    <L label="拆帳金額（元）" className="w-36"><Input name="allocated" required inputMode="decimal" defaultValue={moneyInputValue(b.allocated_amount)} /></L>
                  </ActionForm>
                  <ActionForm action={removeBundleItem} hidden={{ slug, id: b.id }} submit="移除" kind="ghost" />
                </span>
              </div>
            ))}
            <div className="px-5 md:px-6 py-4">
              {candidates.length ? (
                <ActionForm action={saveBundleItem} hidden={{ slug, bundleId: id }} submit="加入組合" inline resetOnSuccess>
                  <L label="商品" className="md:w-64">
                    <Select name="productId" required defaultValue="">
                      <option value="" disabled>選擇商品</option>
                      {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                    </Select>
                  </L>
                  <L label="拆帳金額（元）" className="md:w-36"><Input name="allocated" required inputMode="decimal" placeholder="39800" /></L>
                </ActionForm>
              ) : <p className="m-0 text-[13px] text-muted-foreground">先在商品清單新增單一商品，才能放進組合。</p>}
            </div>
          </Panel>
        </Section>
      ) : null}

      {ctx.tenant.isPlatform ? (
        <Section title="成交後開通功能" aside="收款確認後，買方商家會自動開通這些功能（第 2-4 步上線）">
          <Panel className="px-5 md:px-6 py-5">
            <ActionForm action={saveProductModules} hidden={{ slug, productId: id }} submit="儲存">
              <div className="flex flex-wrap gap-x-5 gap-y-2">
                {ctx.modules.map((m) => (
                  <label key={m.key} className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="modules" value={m.key} defaultChecked={moduleKeys.has(m.key)} className="size-4 accent-[var(--foreground)]" />{m.name}</label>
                ))}
              </div>
              <p className="m-0 text-[12px] text-muted-foreground">開通多久依價格方案：一次付清不限期＝永久；有服務期間＝該期間；月費＝一個月；年費＝一年；再加上贈送與試用天數。廣告行銷這類服務型商品不用勾。</p>
            </ActionForm>
          </Panel>
        </Section>
      ) : null}

      {canRevenue ? (
        <Section title="分潤" aside={<Link href={`${base}/partners`} className="underline underline-offset-4">管理合作夥伴</Link>}>
          <Panel>
            {(rules ?? []).map((r) => {
              const partner = (Array.isArray(r.partners) ? r.partners[0] : r.partners) as { name: string } | null;
              const ended = !!r.effective_to && r.effective_to < today;
              return (
                <div key={r.id} className="px-5 md:px-6 py-4 border-b border-border">
                  <div className="flex flex-wrap items-center gap-2 mb-3">
                    <span className="font-medium">{partner?.name ?? "合作夥伴"}</span>
                    <span className="text-[13px] text-muted-foreground">{r.share_type === "percent" ? formatPercent(r.value) : formatMoney(r.value)}</span>
                    {ended ? <Status kind="muted">已結束</Status> : null}
                  </div>
                  <ActionForm action={saveShareRule} hidden={{ slug, id: r.id }} submit="儲存" inline>
                    <ShareValueFields shareType={r.share_type} value={r.share_type === "percent" ? String(r.value / 100) : moneyInputValue(r.value)} />
                    <L label="開始日" className="md:w-40"><Input name="effectiveFrom" type="date" required defaultValue={r.effective_from} /></L>
                    <L label="結束日" className="md:w-40"><Input name="effectiveTo" type="date" defaultValue={r.effective_to ?? ""} /></L>
                    <L label="備註" className="md:w-48"><Input name="note" maxLength={200} defaultValue={r.note} /></L>
                  </ActionForm>
                </div>
              );
            })}
            <div className="px-5 md:px-6 py-4">
              {(partners ?? []).length ? (
                <ActionForm action={saveShareRule} hidden={{ slug, productId: id }} submit="新增分潤" inline resetOnSuccess>
                  <L label="合作夥伴" className="md:w-48">
                    <Select name="partnerId" required defaultValue="">
                      <option value="" disabled>選擇</option>
                      {(partners ?? []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                    </Select>
                  </L>
                  <ShareValueFields />
                  <L label="開始日" className="md:w-40"><Input name="effectiveFrom" type="date" required defaultValue={today} /></L>
                  <L label="結束日" className="md:w-40"><Input name="effectiveTo" type="date" /></L>
                  <L label="備註" className="md:w-48"><Input name="note" maxLength={200} /></L>
                </ActionForm>
              ) : <p className="m-0 text-[13px] text-muted-foreground">還沒有合作夥伴。<Link href={`${base}/partners`} className="underline underline-offset-4">先新增合作夥伴</Link>，再回來設定分潤。</p>}
              <p className="m-0 mt-3 text-[12px] text-muted-foreground">組合商品賣出時，分潤依「組合內容與拆帳」的金額計算。這階段只計算與出報表，不會自動撥款。</p>
            </div>
          </Panel>
        </Section>
      ) : null}
    </>
  );
}

function PlanFields({ plan }: { plan?: Plan }) {
  return (
    <>
      <L label="方案名稱" className="md:w-40"><Input name="name" required maxLength={60} defaultValue={plan?.name ?? ""} placeholder="原價" /></L>
      <L label="金額（元）" className="md:w-36"><Input name="amount" required inputMode="decimal" defaultValue={plan ? moneyInputValue(plan.amount) : ""} placeholder="49800" /></L>
      <BillingFields billing={plan?.billing} serviceMonths={plan?.service_months} />
      <L label="加送（天）" className="md:w-28"><Input name="giftDays" inputMode="numeric" defaultValue={plan?.gift_days ?? 0} /></L>
      <L label="試用（天）" className="md:w-28"><Input name="trialDays" inputMode="numeric" defaultValue={plan?.trial_days ?? 0} /></L>
      <label className="flex items-center gap-2 h-12 md:h-11 text-[14px]"><input type="checkbox" name="isDefault" defaultChecked={plan?.is_default ?? false} className="size-4 accent-[var(--foreground)]" />預設</label>
    </>
  );
}
