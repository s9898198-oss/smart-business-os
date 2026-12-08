import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, Panel, EmptyState } from "@/components/ui/misc";
import { AuditTable } from "@/components/audit/audit-table";

export const metadata = { title: "操作紀錄" };

export default async function TenantAudit({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={`${ctx.tenant.name}・最近 200 筆`} title="操作紀錄" /></div>;
  if (!ctx.permissions.has("audit.read")) return (<>{header}<Panel><EmptyState title="沒有權限" body="只有老闆和店長可以查看操作紀錄。" /></Panel></>);
  const supabase = await createClient();
  // RLS 只會回傳這家商家的紀錄
  const { data } = await supabase
    .from("audit_logs")
    .select("id, created_at, actor_email, action, result, summary, before, after")
    .eq("tenant_id", ctx.tenant.id)
    .order("created_at", { ascending: false })
    .limit(200);
  return (<>{header}<AuditTable rows={data ?? []} /></>);
}
