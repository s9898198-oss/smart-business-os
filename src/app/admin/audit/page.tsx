import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/misc";
import { AuditTable, type AuditRow } from "@/components/audit/audit-table";

export const metadata = { title: "操作紀錄" };

export default async function AdminAudit() {
  const supabase = await createClient();
  const { data } = await supabase
    .from("audit_logs")
    .select("id, created_at, actor_email, action, result, summary, before, after, tenants(name)")
    .order("created_at", { ascending: false })
    .limit(200);
  const rows: AuditRow[] = (data ?? []).map((r) => ({ ...r, tenant_name: (Array.isArray(r.tenants) ? r.tenants[0] : r.tenants as { name: string } | null)?.name ?? null }));
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow="最近 200 筆・所有商家" title="操作紀錄" /></div>
      <AuditTable rows={rows} showTenant />
    </>
  );
}
