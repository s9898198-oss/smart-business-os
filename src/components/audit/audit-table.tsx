import { ACTION_LABELS } from "@/lib/audit";
import { Panel, Status, EmptyState, formatDateTime } from "@/components/ui/misc";

export type AuditRow = {
  id: number;
  created_at: string;
  actor_email: string | null;
  action: string;
  result: string;
  summary: string | null;
  before: unknown;
  after: unknown;
  tenant_name?: string | null;
};

function Diff({ before, after }: { before: unknown; after: unknown }) {
  if (!before && !after) return null;
  return (
    <details className="mt-1 text-[12px] text-muted-foreground">
      <summary className="cursor-pointer">改了什麼</summary>
      <div className="mt-1 grid gap-1">
        {before ? <code className="block break-all">修改前：{JSON.stringify(before)}</code> : null}
        {after ? <code className="block break-all">修改後：{JSON.stringify(after)}</code> : null}
      </div>
    </details>
  );
}

export function AuditTable({ rows, showTenant }: { rows: AuditRow[]; showTenant?: boolean }) {
  if (!rows.length) return <Panel><EmptyState title="還沒有紀錄" body="新增商家、修改授權、邀請成員、變更權限等操作都會記錄在這裡。" /></Panel>;
  const result = (r: string) => (r === "success" ? <Status kind="ok">成功</Status> : r === "denied" ? <Status kind="danger">被拒絕</Status> : <Status kind="warn">失敗</Status>);
  return (
    <Panel>
      <table className="hidden md:table w-full border-collapse text-[14px]">
        <thead>
          <tr className="text-left text-[12px] text-muted-foreground">
            {["時間", "誰", ...(showTenant ? ["商家"] : []), "做了什麼", "結果"].map((h) => <th key={h} className="px-4 py-2.5 font-medium border-b border-border">{h}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.id} className="align-top">
              <td className="px-4 py-3 border-b border-[#f0f0f0] whitespace-nowrap text-subtle-foreground">{formatDateTime(r.created_at)}</td>
              <td className="px-4 py-3 border-b border-[#f0f0f0] break-all max-w-[220px]">{r.actor_email ?? "系統"}</td>
              {showTenant ? <td className="px-4 py-3 border-b border-[#f0f0f0]">{r.tenant_name ?? <span className="text-muted-foreground">平台</span>}</td> : null}
              <td className="px-4 py-3 border-b border-[#f0f0f0]">
                <span className="font-medium">{ACTION_LABELS[r.action] ?? r.action}</span>
                <span className="block text-subtle-foreground">{r.summary}</span>
                <Diff before={r.before} after={r.after} />
              </td>
              <td className="px-4 py-3 border-b border-[#f0f0f0]">{result(r.result)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <ul className="md:hidden m-0 p-0 list-none">
        {rows.map((r) => (
          <li key={r.id} className="px-5 py-3 border-b border-border last:border-b-0 flex flex-col gap-0.5">
            <span className="flex justify-between gap-2"><span className="font-medium">{ACTION_LABELS[r.action] ?? r.action}</span>{result(r.result)}</span>
            <span className="text-[14px] text-subtle-foreground">{r.summary}</span>
            <span className="text-[12px] text-muted-foreground break-all">{formatDateTime(r.created_at)}・{r.actor_email ?? "系統"}{showTenant ? `・${r.tenant_name ?? "平台"}` : ""}</span>
            <Diff before={r.before} after={r.after} />
          </li>
        ))}
      </ul>
    </Panel>
  );
}
