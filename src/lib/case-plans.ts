import type { SupabaseClient } from "@supabase/supabase-js";
import { bestPromotion, formatMoney, moneyInputValue, type Promotion } from "@/lib/pricing";

/** 建立案件時的「服務內容」選項與價格。新增客戶、新增成交案件共用，價格算法跟報價一樣（有進行中的優惠就用優惠價）。 */
export type PlanOption = { id: string; label: string; amountText: string; amountValue: string };
export type CasePlan = { title: string; amount: number; deliverables: unknown; serviceMonths: number | null };

const PROMO_COLUMNS = "id, name, kind, value, product_id, starts_on, ends_on, status";
const planTitle = (product: string | undefined, plan: string) => `${product ?? ""}${plan !== "原價" ? `｜${plan}` : ""}`;

/** 上架中的方案清單（下拉選單用） */
export async function loadPlanOptions(supabase: SupabaseClient, tenantId: string, today: string): Promise<PlanOption[]> {
  const [{ data: plans }, { data: promos }] = await Promise.all([
    supabase.from("price_plans").select("id, name, amount, billing, sort_order, product_id, products!inner(name, status, sort_order)")
      .eq("tenant_id", tenantId).eq("status", "active").eq("products.status", "active").order("sort_order"),
    supabase.from("promotions").select(PROMO_COLUMNS).eq("tenant_id", tenantId).eq("status", "active"),
  ]);
  return (plans ?? []).map((p) => {
    const prod = (Array.isArray(p.products) ? p.products[0] : p.products) as { name: string; sort_order: number } | null;
    const best = bestPromotion(p.amount as number, p.product_id as string, (promos ?? []) as Promotion[], today);
    const price = best ? best.amount : (p.amount as number);
    return {
      id: p.id as string, label: planTitle(prod?.name, p.name as string), amountValue: moneyInputValue(price), sort: prod?.sort_order ?? 0,
      amountText: best ? `${formatMoney(price)}，原價 ${formatMoney(p.amount as number)}` : formatMoney(price),
    };
  }).sort((a, b) => a.sort - b.sort).map(({ id, label, amountText, amountValue }) => ({ id, label, amountText, amountValue }));
}

/** 選了某個方案要建的案件：名稱、交付內容、服務月數由方案帶入；沒填成交金額就用簽約日當天的售價。找不到方案回 null。 */
export async function resolveCasePlan(supabase: SupabaseClient, tenantId: string, planId: string, amountOverride: number | null, signedOn: string): Promise<CasePlan | null> {
  const { data: plan } = await supabase.from("price_plans").select("name, amount, service_months, product_id, products!inner(name, deliverables)")
    .eq("tenant_id", tenantId).eq("id", planId).maybeSingle();
  if (!plan) return null;
  const prod = (Array.isArray(plan.products) ? plan.products[0] : plan.products) as { name: string; deliverables: unknown } | null;
  let price = plan.amount as number;
  if (amountOverride === null) {
    const { data: promos } = await supabase.from("promotions").select(PROMO_COLUMNS).eq("tenant_id", tenantId).eq("status", "active");
    price = bestPromotion(price, plan.product_id as string, (promos ?? []) as Promotion[], signedOn)?.amount ?? price;
  }
  return { title: planTitle(prod?.name, plan.name as string).slice(0, 80), amount: amountOverride ?? price, deliverables: prod?.deliverables ?? [], serviceMonths: plan.service_months as number | null };
}
