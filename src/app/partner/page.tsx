import Link from "next/link";
import { requireUser } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, Panel, Section, StatStrip, Status, formatDate } from "@/components/ui/misc";
import { UserAvatar } from "@/components/ui/identity";
import { ThemeToggle } from "@/components/theme-toggle";
import { formatMoney, formatPercent } from "@/lib/pricing";
import { ORDER_STATUS } from "@/app/app/[slug]/order/labels";

export const metadata = { title: "合作夥伴" };

type Row = {
  tenant_name: string; partner_id: string; partner_name: string; order_id: string; order_code: string; order_title: string | null;
  order_day: string; order_status: string; product_name: string; amount: number; share_type: string; share_value: number; share_amount: number;
};

/** 合作夥伴後台：只透過資料庫函式 my_partner_shares 取資料，只會拿到分給自己的項目。 */
export default async function PartnerPage() {
  const user = await requireUser("/partner");
  const supabase = await createClient();
  const [{ data: ws }, { data }] = await Promise.all([supabase.rpc("my_partner_workspaces"), supabase.rpc("my_partner_shares", {})]);
  const workspaces = (ws ?? []) as { partner_id: string; partner_name: string; tenant_name: string }[];
  const rows = (data ?? []) as Row[];
  const total = rows.reduce((s, r) => s + r.share_amount, 0);
  const settle = rows.filter((r) => r.order_status === "paid").reduce((s, r) => s + r.share_amount, 0);

  return (
    <main className="min-h-dvh flex flex-col items-center px-0 md:px-5 pt-10 md:pt-[8vh] pb-10">
      <div className="w-full max-w-[860px] flex flex-col gap-6">
        <div className="flex flex-col gap-2 px-5 md:px-0">
          <span className="flex items-center gap-2 text-[13px] text-muted-foreground"><UserAvatar email={user.email ?? ""} size="sm" />{user.email}</span>
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em]">合作夥伴分潤</h1>
          <p className="m-0 text-[14px] text-subtle-foreground">
            {workspaces.length ? workspaces.map((w) => `${w.tenant_name}・${w.partner_name}`).join("、") : "你的帳號目前不是任何商家的合作夥伴。"}
          </p>
        </div>
        {workspaces.length ? (
          <>
            <StatStrip stats={[
              { label: "累計分潤", value: formatMoney(total) },
              { label: "已付清、可結算", value: formatMoney(settle), note: total - settle ? `另有 ${formatMoney(total - settle)} 等客人付清` : undefined },
            ]} />
            <Section title="我的案件" aside="金額依成交當下的分潤比例計算">
              <Panel>
                {rows.length === 0 ? <EmptyState title="還沒有分潤" body="有分給你的案件成交後，會出現在這裡。" /> : (
                  <ul className="m-0 p-0 list-none">
                    {rows.map((r, i) => {
                      const st = ORDER_STATUS[r.order_status] ?? { label: r.order_status, tone: "muted" as const };
                      return (
                        <li key={`${r.order_id}-${i}`} className="flex flex-wrap items-start justify-between gap-2 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                          <span className="flex flex-col gap-0.5">
                            <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{r.order_title || r.product_name}</span><Status kind={st.tone}>{st.label}</Status></span>
                            <span className="text-[13px] text-muted-foreground">{r.order_code}・{formatDate(r.order_day)}・{r.product_name} {formatMoney(r.amount)}・{r.share_type === "percent" ? formatPercent(r.share_value) : `固定 ${formatMoney(r.share_value)}`}</span>
                          </span>
                          <span className="font-semibold tabular-nums">{formatMoney(r.share_amount)}</span>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Panel>
            </Section>
            <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">這裡只顯示分給你的項目；撥款時間與方式請和{workspaces[0].tenant_name}確認。</p>
          </>
        ) : null}
        <div className="flex items-center justify-between px-5 md:px-0">
          <span className="flex gap-4">
            <Link href="/select" className="text-[14px] text-subtle-foreground underline underline-offset-4">切換工作區</Link>
            <form action="/auth/logout" method="post"><button className="text-[14px] text-subtle-foreground underline underline-offset-4">登出</button></form>
          </span>
          <ThemeToggle withLabel />
        </div>
      </div>
    </main>
  );
}
