import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { saveStage } from "../actions";
import { customerWord } from "@/lib/industry/layout";

export default async function StagesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "crm");
  const w = customerWord(gate.ctx); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/crm`;
  const header = <div className="px-5 md:px-0"><PageHeader back={{ href: base, label: w }} title="銷售階段設定" description="依你的接單流程命名；數字越小越前面。封存的階段不會出現在選單，已在該階段的客人不受影響。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  if (!gate.ctx.permissions.has("settings.manage")) return (<>{header}<Panel><EmptyState title="你的角色沒有使用權限" body="銷售階段屬於商家設定，請老闆調整。" /></Panel></>);
  const supabase = await createClient();
  await supabase.rpc("ensure_default_stages", { p_tenant: gate.ctx.tenant.id });
  const { data: stages } = await supabase.from("sales_stages").select("id, name, outcome, sort_order, status").eq("tenant_id", gate.ctx.tenant.id).order("status").order("sort_order");

  const fields = (s?: { name: string; outcome: string; sort_order: number; status: string }) => (
    <>
      <L label="名稱" className="md:w-48"><Input name="name" required maxLength={30} defaultValue={s?.name ?? ""} placeholder="已簽約待付款" /></L>
      <L label="排序" className="md:w-24"><Input name="sortOrder" inputMode="numeric" defaultValue={s?.sort_order ?? 100} /></L>
      <L label="代表" className="md:w-32"><Select name="outcome" defaultValue={s?.outcome ?? "open"}><option value="open">進行中</option><option value="won">成交</option><option value="lost">未成交</option></Select></L>
      {s ? <L label="狀態" className="md:w-28"><Select name="status" defaultValue={s.status}><option value="active">使用中</option><option value="archived">封存</option></Select></L> : null}
    </>
  );

  return (
    <>
      {header}
      <Section title="目前的階段">
        <Panel>
          {(stages ?? []).map((s) => (
            <div key={s.id} className="px-5 md:px-6 py-4 border-b border-border">
              <ActionForm action={saveStage} hidden={{ slug, id: s.id }} submit="儲存" inline>{fields(s)}</ActionForm>
            </div>
          ))}
          <div className="px-5 md:px-6 py-4">
            <p className="m-0 mb-3 text-[13px] font-medium">新增階段</p>
            <ActionForm action={saveStage} hidden={{ slug }} submit="新增" inline resetOnSuccess kind="primary">{fields()}</ActionForm>
          </div>
        </Panel>
      </Section>
    </>
  );
}
