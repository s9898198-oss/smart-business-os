import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader, Panel, Section, Status, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { formatMoney, formatPercent } from "@/lib/pricing";
import { catalogGate } from "../data";
import { invitePartner, savePartner } from "../actions";
import { ActionForm, L } from "../forms";

export default async function PartnersPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await catalogGate(slug);
  const base = `/app/${slug}/catalog`;
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={<Link href={base} className="hover:underline underline-offset-4">商品與價格</Link>} title="合作夥伴與分潤" description="記錄和誰合作、每個商品分多少。這階段只計算與出報表，不會自動撥款。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("revenue.manage")) {
    return (<>{header}<Panel><EmptyState title="你的角色沒有使用權限" body="合作夥伴與分潤預設只有老闆可以查看。" /></Panel></>);
  }

  const supabase = await createClient();
  const [{ data: partners }, { data: rules }] = await Promise.all([
    supabase.from("partners").select("id, name, contact, status, user_id").eq("tenant_id", ctx.tenant.id).order("status").order("name"),
    supabase.from("revenue_share_rules").select("id, partner_id, product_id, share_type, value, effective_from, effective_to, products(name)").eq("tenant_id", ctx.tenant.id),
  ]);
  const today = todayTaipei();

  return (
    <>
      {header}
      <Section title="合作夥伴">
        <Panel>
          {(partners ?? []).length === 0 ? (
            <EmptyState title="還沒有合作夥伴" body="例：一起做網站的設計師。新增後，到商品頁設定分潤比例。" />
          ) : (partners ?? []).map((p) => {
            const mine = (rules ?? []).filter((r) => r.partner_id === p.id && (!r.effective_to || r.effective_to >= today));
            return (
              <div key={p.id} className="px-5 md:px-6 py-4 border-b border-border">
                <div className="flex flex-wrap items-center gap-2 mb-1">
                  <span className="font-medium">{p.name}</span>
                  {p.status === "archived" ? <Status kind="muted">已停用</Status> : null}
                  {p.user_id ? <Status kind="ok">已開通登入</Status> : null}
                </div>
                <p className="m-0 mb-3 text-[13px] text-muted-foreground">
                  {mine.length ? mine.map((r) => {
                    const prod = (Array.isArray(r.products) ? r.products[0] : r.products) as { name: string } | null;
                    return `${prod?.name ?? "商品"} ${r.share_type === "percent" ? formatPercent(r.value) : formatMoney(r.value)}`;
                  }).join("、") : "目前沒有分潤規則"}
                </p>
                <ActionForm action={savePartner} hidden={{ slug, id: p.id }} submit="儲存" inline>
                  <L label="名稱" className="md:w-48"><Input name="name" required maxLength={60} defaultValue={p.name} /></L>
                  <L label="聯絡方式" className="md:w-64"><Input name="contact" maxLength={200} defaultValue={p.contact} /></L>
                  <L label="狀態" className="md:w-32"><Select name="status" defaultValue={p.status}><option value="active">合作中</option><option value="archived">停用</option></Select></L>
                </ActionForm>
                {p.status === "active" ? (
                  <div className="mt-3">
                    <ActionForm action={invitePartner} hidden={{ slug, id: p.id }} submit={p.user_id ? "改用新帳號" : "寄登入邀請"} inline resetOnSuccess>
                      <L label="合作夥伴登入 Email" hint="對方登入後只看得到分給自己的案件與分潤" className="md:w-72"><Input name="email" type="email" required maxLength={200} autoCapitalize="off" /></L>
                    </ActionForm>
                  </div>
                ) : null}
              </div>
            );
          })}
          <div className="px-5 md:px-6 py-4">
            <p className="m-0 mb-3 text-[13px] font-medium">新增合作夥伴</p>
            <ActionForm action={savePartner} hidden={{ slug }} submit="新增" inline resetOnSuccess kind="primary">
              <L label="名稱" className="md:w-48"><Input name="name" required maxLength={60} placeholder="網站設計夥伴" /></L>
              <L label="聯絡方式" className="md:w-64"><Input name="contact" maxLength={200} placeholder="電話或 LINE" /></L>
            </ActionForm>
          </div>
        </Panel>
      </Section>
    </>
  );
}
