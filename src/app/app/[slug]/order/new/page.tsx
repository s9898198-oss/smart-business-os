import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, todayTaipei } from "@/components/ui/misc";
import { loadPlanOptions } from "@/lib/case-plans";
import { customerWord } from "@/lib/industry/layout";
import { CaseForm } from "./case-form";

export const metadata = { title: "新增成交案件" };

/**
 * 新增成交案件（業主 12/24：總覽只有新增支出，找不到哪裡新增已成交的案件）。
 * 客戶、服務內容、金額、收款一張表填完，存好直接進到案件頁。
 */
export default async function NewCasePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ customer?: string | string[]; failed?: string }> }) {
  const { slug } = await params;
  const { customer, failed } = await searchParams;
  const gate = await moduleGate(slug, "order");
  const w = customerWord(gate.ctx);
  const header = <div className="px-5 md:px-0"><PageHeader back={{ href: `/app/${slug}/order`, label: "報價與案件" }} title="新增成交案件" description={`已經談成的案子記在這裡，${w}會一起建好。`} /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const canCreateCustomer = ctx.activeModules.has("crm") && ctx.permissions.has("module.crm");
  const supabase = await createClient();
  const today = todayTaipei();
  const [{ data: customers }, plans] = await Promise.all([
    supabase.from("customers").select("id, name, company").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("name").limit(500),
    loadPlanOptions(supabase, ctx.tenant.id, today),
  ]);
  const list = (customers ?? []).map((c) => ({ id: c.id as string, label: c.company ? `${c.name}（${c.company}）` : (c.name as string) }));
  if (!canCreateCustomer && !list.length) return (<>{header}<Panel><EmptyState title={`還沒有${w}`} body={`要先有${w}才能新增案件。你的帳號不能新增${w}，請聯絡老闆。`} /></Panel></>);
  const preset = list.find((c) => c.id === customer)?.id;
  return (
    <>
      {header}
      {failed && preset ? <div className="px-5 md:px-0"><Notice kind="warn">{w}已經建好，但案件沒有建成功。已幫你選好這位{w}，請把案件再填一次。</Notice></div> : null}
      <Panel className="px-5 md:px-6 py-5">
        <CaseForm slug={slug} word={w} today={today} customers={list} plans={plans} canCreateCustomer={canCreateCustomer} canConfirm={ctx.permissions.has("payment.confirm")} preset={preset} />
      </Panel>
    </>
  );
}
