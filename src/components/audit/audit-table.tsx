import { ACTION_LABELS } from "@/lib/audit";
import { Panel, Status, EmptyState, formatTime, dayKey, dayLabel } from "@/components/ui/misc";
import { UserAvatar } from "@/components/ui/identity";
import { cn } from "@/lib/cn";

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
    <details className="group mt-1.5 text-[12px]">
      <summary className="cursor-pointer w-fit text-muted-foreground hover:text-foreground list-none [&::-webkit-details-marker]:hidden">
        <span className="inline-block transition-transform group-open:rotate-90 mr-1" aria-hidden="true">›</span>改了什麼
      </summary>
      <div className="mt-2 grid gap-px bg-border border border-border rounded-[4px] overflow-hidden md:grid-cols-2 font-mono text-[11.5px] leading-relaxed">
        <div className="bg-muted px-3 py-2"><span className="block text-muted-foreground mb-0.5 font-sans">修改前</span><code className="break-all text-subtle-foreground">{before ? JSON.stringify(before) : "（無）"}</code></div>
        <div className="bg-surface px-3 py-2"><span className="block text-muted-foreground mb-0.5 font-sans">修改後</span><code className="break-all">{after ? JSON.stringify(after) : "（無）"}</code></div>
      </div>
    </details>
  );
}

const result = (r: string) => (r === "success" ? <Status kind="ok">成功</Status> : r === "denied" ? <Status kind="danger">被拒絕</Status> : <Status kind="warn">失敗</Status>);

/** 依日期分組（台北時間），每組有日期標題，比一整串時間好找 */
function groupByDay(rows: AuditRow[]) {
  const groups: { key: string; rows: AuditRow[] }[] = [];
  for (const r of rows) {
    const k = dayKey(r.created_at);
    const last = groups[groups.length - 1];
    if (last?.key === k) last.rows.push(r);
    else groups.push({ key: k, rows: [r] });
  }
  return groups;
}

function Actor({ email }: { email: string | null }) {
  return (
    <span className="flex items-center gap-2 min-w-0">
      <UserAvatar email={email ?? "系統"} size="sm" />
      <span className="truncate" title={email ?? "系統"}>{email ?? "系統"}</span>
    </span>
  );
}

export function AuditTable({ rows, showTenant }: { rows: AuditRow[]; showTenant?: boolean }) {
  if (!rows.length) return <Panel><EmptyState title="還沒有紀錄" body="新增商家、修改授權、邀請成員、變更權限等操作都會記錄在這裡。" /></Panel>;
  const groups = groupByDay(rows);
  const cols = showTenant ? "md:grid-cols-[64px_minmax(0,220px)_minmax(0,140px)_minmax(0,1fr)_88px]" : "md:grid-cols-[64px_minmax(0,240px)_minmax(0,1fr)_88px]";
  return (
    <Panel>
      {/* 電腦版欄位標題 */}
      <div className={cn("hidden md:grid gap-4 px-5 h-10 items-center text-[12px] text-muted-foreground border-b border-border", cols)}>
        <span>時間</span><span>誰</span>{showTenant ? <span>商家</span> : null}<span>做了什麼</span><span>結果</span>
      </div>
      {groups.map((g) => (
        <section key={g.key} aria-label={dayLabel(g.key)}>
          <h3 className="m-0 sticky top-[52px] md:top-0 z-[1] px-5 h-8 flex items-center bg-muted border-b border-border text-[12px] font-medium text-subtle-foreground">
            {dayLabel(g.key)}
            <span className="ml-2 font-normal text-muted-foreground">{g.rows.length} 筆</span>
          </h3>
          <ul className="m-0 p-0 list-none">
            {g.rows.map((r) => (
              <li
                key={r.id}
                className={cn(
                  "relative border-b border-hairline last:border-b-0 px-5 py-3 md:py-3.5 md:grid md:gap-4 md:items-start hover:bg-[#fcfcfc]",
                  cols,
                  r.result === "denied" && "before:absolute before:left-0 before:inset-y-0 before:w-[2px] before:bg-danger",
                )}
              >
                {/* 電腦版：欄位排列 */}
                <span className="hidden md:block text-subtle-foreground tabular-nums pt-0.5">{formatTime(r.created_at)}</span>
                <span className="hidden md:block pt-px"><Actor email={r.actor_email} /></span>
                {showTenant ? <span className="hidden md:block pt-0.5 truncate">{r.tenant_name ?? <span className="text-muted-foreground">平台</span>}</span> : null}
                <span className="hidden md:block min-w-0">
                  <span className="font-medium">{ACTION_LABELS[r.action] ?? r.action}</span>
                  <span className="block text-subtle-foreground text-[13px] mt-0.5 break-words">{r.summary}</span>
                  <Diff before={r.before} after={r.after} />
                </span>
                <span className="hidden md:block pt-0.5">{result(r.result)}</span>

                {/* 手機版：一筆一張 */}
                <div className="md:hidden flex flex-col gap-1">
                  <span className="flex justify-between gap-2"><span className="font-medium">{ACTION_LABELS[r.action] ?? r.action}</span>{result(r.result)}</span>
                  <span className="text-[14px] text-subtle-foreground break-words">{r.summary}</span>
                  <span className="text-[12px] text-muted-foreground break-all">
                    <span className="tabular-nums">{formatTime(r.created_at)}</span>・{r.actor_email ?? "系統"}{showTenant ? `・${r.tenant_name ?? "平台"}` : ""}
                  </span>
                  <Diff before={r.before} after={r.after} />
                </div>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </Panel>
  );
}
