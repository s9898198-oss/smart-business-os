import { createClient } from "@/lib/supabase/server";
import { PageHeader, StatStrip, dayKey, todayTaipei } from "@/components/ui/misc";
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
  const today = todayTaipei();
  const todayCount = rows.filter((r) => dayKey(r.created_at) === today).length;
  const denied = rows.filter((r) => r.result !== "success").length;
  const actors = new Set(rows.map((r) => r.actor_email ?? "系統")).size;
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow="所有商家・最近 200 筆" title="操作紀錄" description="誰、在什麼時候、對哪家商家做了什麼。被拒絕的操作左側會標紅線，方便追查。" /></div>
      <StatStrip stats={[
        { label: "今天的操作", value: todayCount },
        { label: "被拒絕／失敗", value: denied, tone: "danger", note: "最近 200 筆內" },
        { label: "操作人數", value: actors, note: "最近 200 筆內" },
      ]} />
      <AuditTable rows={rows} showTenant />
    </>
  );
}
