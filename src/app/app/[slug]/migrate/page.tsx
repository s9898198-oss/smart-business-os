import Link from "next/link";
import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, PageHeader, Panel, Section, Status, formatDateTime } from "@/components/ui/misc";
import { migrationTenantSlug } from "@/lib/legacy/config";
import { CasesImport } from "./cases-import";
import { ExpensesImport } from "./expenses-import";
import { KnowledgeImport } from "./knowledge-import";

export const metadata = { title: "均祐企業搬遷" };

export default async function MigratePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.tenant.name} title="均祐企業搬遷" description="把均祐企業的資料一步一步搬進 BOS。每一步都可以重做，已經搬過的不會重複；均祐企業本身不會被改動。" /></div>;
  if (!ctx.permissions.has("settings.manage") || migrationTenantSlug() !== ctx.tenant.slug) {
    return (<>{header}<Panel><EmptyState title="這家商家沒有搬遷工作" body="只有設定好的那一家，由老闆操作。" /></Panel></>);
  }
  const supabase = await createClient();
  const t = ctx.tenant.id;
  const canMoney = ctx.permissions.has("revenue.manage");
  const canKnow = ctx.activeModules.has("knowledge") && ctx.permissions.has("knowledge.manage");
  const [social, legacyOrders, inbox, legacyExp, legacyKnow] = await Promise.all([
    ctx.activeModules.has("social") ? supabase.from("social_sync_runs").select("provider, finished_at, ok").eq("tenant_id", t).eq("ok", true).order("started_at", { ascending: false }).limit(1).maybeSingle() : Promise.resolve({ data: null }),
    supabase.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", t).neq("legacy_ref", ""),
    supabase.from("inbox_sync_runs").select("started_at, note").eq("tenant_id", t).eq("source", "legacy").order("started_at", { ascending: false }).limit(1).maybeSingle(),
    canMoney ? supabase.from("company_expenses").select("id", { count: "exact", head: true }).eq("tenant_id", t).neq("legacy_ref", "") : Promise.resolve({ count: 0 }),
    canKnow ? supabase.from("knowledge_items").select("id", { count: "exact", head: true }).eq("tenant_id", t).neq("legacy_ref", "") : Promise.resolve({ count: 0 }),
  ]);
  const need = (k: string) => ctx.activeModules.has(k);
  const step = (n: number, title: string, status: React.ReactNode, body: React.ReactNode) => (
    <li className="grid gap-2 px-5 md:px-6 py-4 border-b border-border last:border-b-0">
      <span className="flex flex-wrap items-center justify-between gap-2"><span className="font-medium">{n}. {title}</span>{status}</span>
      <div className="text-[14px] text-muted-foreground">{body}</div>
    </li>
  );

  return (
    <>
      {header}
      <Section title="步驟">
        <Panel>
          <ol className="m-0 p-0 list-none">
            {step(1, "社群排程", social.data ? <Status kind="ok">最新同步 {formatDateTime(social.data.finished_at as string)}</Status> : <Status kind="muted">{need("social") ? "還沒同步" : "還沒開通社群行銷"}</Status>,
              <>先讓 BOS 讀到 Post for Me、Buffer 上的帳號和貼文，第 2 步才能把帳號自動對應到案件。<Link href={`/app/${slug}/social`} className="underline underline-offset-4 ml-1">到社群行銷</Link></>)}
            {step(2, "案件與交付紀錄", (legacyOrders.count ?? 0) > 0 ? <Status kind="ok">已搬 {legacyOrders.count} 個案件</Status> : <Status kind="muted">還沒搬</Status>,
              need("order") && need("crm") ? <CasesImport slug={slug} /> : "需要先開通「客戶」和「報價與案件」。")}
            {step(3, "粉專訊息", inbox.data ? <Status kind="ok">{formatDateTime(inbox.data.started_at as string)} 已匯入</Status> : <Status kind="muted">還沒搬</Status>,
              <>{inbox.data?.note ? `${inbox.data.note}。` : ""}在<Link href={`/app/${slug}/crm/inbox`} className="underline underline-offset-4 mx-1">粉專訊息</Link>頁下方匯入。</>)}
            {step(4, "公司費用與訂閱", (legacyExp.count ?? 0) > 0 ? <Status kind="ok">已搬 {legacyExp.count} 筆支出</Status> : <Status kind="muted">還沒搬</Status>,
              !need("order") ? "需要先開通「報價與案件」。" : !canMoney ? "需要「合作夥伴與分潤設定」權限。" :
                <>先做第 2 步，歸某一案的支出才找得到案件。搬完到<Link href={`/app/${slug}/order/expenses`} className="underline underline-offset-4 mx-1">公司費用</Link>頁核對。<div className="mt-3"><ExpensesImport slug={slug} /></div></>)}
            {step(5, "知識庫", (legacyKnow.count ?? 0) > 0 ? <Status kind="ok">已搬 {legacyKnow.count} 條</Status> : <Status kind="muted">還沒搬</Status>,
              !need("knowledge") ? "需要先請平台管理員開通「知識庫」。" : !canKnow ? "需要「管理知識庫」權限。" :
                <>搬完到<Link href={`/app/${slug}/knowledge`} className="underline underline-offset-4 mx-1">知識庫</Link>核對。<div className="mt-3"><KnowledgeImport slug={slug} /></div></>)}
            {step(6, "作品檔案", <Status kind="muted">製作中</Status>, "接下來會加進來。")}
          </ol>
        </Panel>
      </Section>
    </>
  );
}
