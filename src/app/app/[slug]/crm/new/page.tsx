import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { bestPromotion, formatMoney, moneyInputValue, type Promotion } from "@/lib/pricing";
import { PlanFields } from "./plan-fields";
import { createCustomer } from "../actions";
import { customerWord } from "@/lib/industry/layout";

/** 台灣縣市（北到南、再到離島），最後是海外 */
const REGIONS = ["台北市", "新北市", "基隆市", "桃園市", "新竹市", "新竹縣", "苗栗縣", "台中市", "彰化縣", "南投縣", "雲林縣", "嘉義市", "嘉義縣", "台南市", "高雄市", "屏東縣", "宜蘭縣", "花蓮縣", "台東縣", "澎湖縣", "金門縣", "連江縣", "海外"];

export const metadata = { title: "新增客戶" };

/**
 * 新增客戶：唯一的建客戶入口（左側「客戶」子選單 → 新增客戶）。
 * 每一格都是選填；有選服務方案或填金額，就同時建立一筆案件（不用再到「新增案件」重填客戶）。
 * 存好後直接進到這位客戶的頁面。
 */
export default async function NewCustomerPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "crm");
  const w = customerWord(gate.ctx); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const header = (
    <div className="px-5 md:px-0">
      <PageHeader back={{ href: `/app/${slug}/crm`, label: w }} title={`新增${w}`} description="每一格都可以不填，先建起來之後再補。選了服務內容，就會同時建立案件。" />
    </div>
  );
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const canOrder = ctx.activeModules.has("order") && ctx.permissions.has("module.order");
  const supabase = await createClient();
  await supabase.rpc("ensure_default_stages", { p_tenant: ctx.tenant.id });
  const today = todayTaipei();
  const [{ data: stages }, { data: plans }, { data: promos }] = await Promise.all([
    supabase.from("sales_stages").select("id, name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order"),
    canOrder
      ? supabase.from("price_plans").select("id, name, amount, billing, sort_order, product_id, products!inner(name, status, sort_order)")
          .eq("tenant_id", ctx.tenant.id).eq("status", "active").eq("products.status", "active").order("sort_order")
      : Promise.resolve({ data: [] as never[] }),
    canOrder
      ? supabase.from("promotions").select("id, name, kind, value, product_id, starts_on, ends_on, status").eq("tenant_id", ctx.tenant.id).eq("status", "active")
      : Promise.resolve({ data: [] as never[] }),
  ]);
  // 售價跟報價一樣：有進行中的優惠就用優惠價（例：方案三原價 49,800 → 優惠價 39,990）
  const planList = (plans ?? []).map((p) => {
    const prod = (Array.isArray(p.products) ? p.products[0] : p.products) as { name: string; sort_order: number } | null;
    const best = bestPromotion(p.amount as number, p.product_id as string, (promos ?? []) as Promotion[], today);
    const price = best ? best.amount : (p.amount as number);
    const text = best ? `${formatMoney(price)}，原價 ${formatMoney(p.amount as number)}` : formatMoney(price);
    return { id: p.id, label: `${prod?.name ?? ""}${p.name !== "原價" ? `｜${p.name}` : ""}`, amount: price, text, sort: prod?.sort_order ?? 0 };
  }).sort((a, b) => a.sort - b.sort);

  return (
    <>
      {header}
      <ActionForm action={createCustomer} hidden={{ slug }} submit={`新增${w}`} kind="primary">
        <Section title={`${w}資料`} aside="全部選填">
          <Panel className="px-5 md:px-6 py-5 grid gap-3">
            <div className="grid gap-3 md:grid-cols-3">
              <L label="姓名" hint="沒填會用暱稱、電話或管道帳號當名字"><Input name="name" maxLength={80} placeholder="王小明" /></L>
              <L label="暱稱" hint="只用來顯示，不會用來合併客人"><Input name="displayName" maxLength={80} /></L>
              <L label="電話"><Input name="phone" maxLength={30} inputMode="tel" /></L>
              <L label="從哪個管道來">
                <Select name="channel" defaultValue="">
                  <option value="">不填</option>
                  <option value="line">LINE</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="threads">Threads</option>
                </Select>
              </L>
              <L label="管道帳號" hint="例：IG 帳號 ming.wang；同一帳號只能屬於一位客人"><Input name="externalId" maxLength={200} autoCapitalize="off" /></L>
              <L label="地區">
                {/* 業主 12/13：地區用選的，不用打字 */}
                <Select name="region" defaultValue="">
                  <option value="">不填</option>
                  {REGIONS.map((r) => <option key={r} value={r}>{r}</option>)}
                </Select>
              </L>
              <L label="公司／店名"><Input name="company" maxLength={80} /></L>
              <L label="Email"><Input name="email" type="email" maxLength={120} autoCapitalize="off" /></L>
              <L label="來源"><Input name="source" maxLength={40} placeholder="IG 廣告、朋友介紹" /></L>
              <L label="銷售階段">
                <Select name="stageId" defaultValue={(stages ?? [])[0]?.id ?? ""}>
                  <option value="">未設定</option>
                  {(stages ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </L>
            </div>
            <L label="備註"><Textarea name="note" maxLength={1900} placeholder="想做短影音，預算 4 萬左右" /></L>
          </Panel>
        </Section>

        {canOrder ? (
          <Section title="成交" aside="選填；選了服務內容就會同時建立案件">
            <Panel className="px-5 md:px-6 py-5">
              <div className="grid gap-3 md:grid-cols-3">
                <PlanFields plans={planList.map((p) => ({ id: p.id, label: p.label, amountText: p.text, amountValue: moneyInputValue(p.amount) }))} />
                <L label="簽約日"><Input name="signedOn" type="date" defaultValue={today} /></L>
              </div>
            </Panel>
          </Section>
        ) : null}
      </ActionForm>
    </>
  );
}
