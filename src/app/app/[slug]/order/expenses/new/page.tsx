import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, todayTaipei } from "@/components/ui/misc";
import { ExpenseForm } from "../expense-form";

export const metadata = { title: "新增支出" };

/**
 * 從今日總覽「＋新增支出」直接開的頁面（業主 12/13：記一筆廣告費不用再繞到公司費用、往下滑）。
 * 表單跟公司費用頁同一份；記錄後回今日總覽，當月公司成本、利潤已經是新的數字。
 */
export default async function NewExpensePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "order");
  const home = `/app/${slug}`;
  const header = <div className="px-5 md:px-0"><PageHeader back={{ href: home, label: "今日總覽" }} title="新增支出" description="廣告、訂閱、其他營運費用。記錄後回到今日總覽，本月公司成本和利潤會跟著更新。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("revenue.manage")) return (<>{header}<Panel><EmptyState title="沒有權限" body="公司費用只有老闆看得到。" /></Panel></>);
  const supabase = await createClient();
  const { data: orders } = await supabase.from("orders").select("id, title, code, customers!orders_tenant_id_customer_id_fkey(name)")
    .eq("tenant_id", ctx.tenant.id).neq("status", "cancelled").order("signed_on", { ascending: false }).limit(300);
  const list = (orders ?? []).map((o) => {
    const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null;
    return { id: o.id, name: `${c?.name ?? ""}・${o.title || o.code}` };
  });
  return (
    <>
      {header}
      <Panel className="px-5 md:px-6 py-4">
        <ExpenseForm slug={slug} today={todayTaipei()} orders={list} back="home" />
      </Panel>
      <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">
        要看這個月記過哪些、處理訂閱扣款，到<Link href={`/app/${slug}/order/expenses`} className="underline underline-offset-4">公司費用</Link>。
      </p>
    </>
  );
}
