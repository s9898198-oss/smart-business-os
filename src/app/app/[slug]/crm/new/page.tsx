import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { createCustomer } from "../actions";

export const metadata = { title: "新增客戶" };

/** 新增客戶：從客戶名單拆出來的獨立頁面（左側「客戶」子選單 → 新增客戶）。存好後會直接進到這位客戶的頁面。 */
export default async function NewCustomerPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "crm");
  const header = (
    <div className="px-5 md:px-0">
      <PageHeader back={{ href: `/app/${slug}/crm`, label: "客戶" }} title="新增客戶" description="在 LINE 或 IG 問過價的人都可以先建進來；同一個管道帳號只能屬於一位客人。" />
    </div>
  );
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const supabase = await createClient();
  await supabase.rpc("ensure_default_stages", { p_tenant: ctx.tenant.id });
  const { data: stages } = await supabase.from("sales_stages").select("id, name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order");

  return (
    <>
      {header}
      <Section title="客戶資料">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={createCustomer} hidden={{ slug }} submit="新增客戶" kind="primary">
            <div className="grid gap-3 md:grid-cols-3">
              <L label="姓名"><Input name="name" required maxLength={80} placeholder="王小明" /></L>
              <L label="公司／店名"><Input name="company" maxLength={80} /></L>
              <L label="銷售階段">
                <Select name="stageId" defaultValue={(stages ?? [])[0]?.id ?? ""}>
                  <option value="">未設定</option>
                  {(stages ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </L>
              <L label="電話"><Input name="phone" maxLength={30} inputMode="tel" /></L>
              <L label="Email"><Input name="email" type="email" maxLength={120} autoCapitalize="off" /></L>
              <L label="來源"><Input name="source" maxLength={40} placeholder="IG 廣告、朋友介紹" /></L>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <L label="從哪個管道來">
                <Select name="channel" defaultValue="">
                  <option value="">不填</option>
                  <option value="line">LINE</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="threads">Threads</option>
                </Select>
              </L>
              <L label="管道帳號" hint="例：IG 帳號 ming.wang；同一帳號只能屬於一位客人"><Input name="externalId" maxLength={200} autoCapitalize="off" /></L>
              <L label="暱稱" hint="只用來顯示，不會用來合併客人"><Input name="displayName" maxLength={80} /></L>
            </div>
            <L label="備註"><Textarea name="note" maxLength={2000} placeholder="想做短影音，預算 4 萬左右" /></L>
          </ActionForm>
        </Panel>
      </Section>
    </>
  );
}
