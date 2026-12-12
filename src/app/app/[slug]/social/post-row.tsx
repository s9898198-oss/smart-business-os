import { Status, formatDateTime } from "@/components/ui/misc";
import { taipeiDay } from "@/lib/social/alerts";

export const PROVIDER: Record<string, string> = { postforme: "Post for Me", buffer: "Buffer" };
export const POST_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "muted" | "ink" }> = {
  draft: { label: "草稿", tone: "muted" }, scheduled: { label: "已排程", tone: "ink" }, processing: { label: "發布中", tone: "warn" },
  published: { label: "已發布", tone: "ok" }, partial: { label: "部分失敗", tone: "danger" }, failed: { label: "失敗", tone: "danger" }, unknown: { label: "待核對", tone: "warn" },
};

type RowPost = { provider: string; caption: string; scheduled_at: string | null; status: string; missing_since: string | null; overdue?: boolean };
type RowTarget = { account_id: string; result: string; error: string; platform_url: string };

/** 一篇貼文：時間、文案第一行、每個帳號的結果（成功的可以點開看貼文）、整篇狀態 */
export function PostRow({ p, targets, accName, serviceEnd }: { p: RowPost; targets: RowTarget[]; accName: Map<string, string>; serviceEnd?: string | null }) {
  const st = POST_STATUS[p.status] ?? POST_STATUS.unknown;
  const beyond = !!serviceEnd && !!p.scheduled_at && taipeiDay(p.scheduled_at) > serviceEnd;
  return (
    <li className="border-b border-border last:border-b-0 px-5 md:px-6 py-3 grid gap-1 md:grid-cols-[9rem_minmax(0,1fr)_auto] md:items-center">
      <span className="tabular-nums text-[14px]">{p.scheduled_at ? formatDateTime(p.scheduled_at) : "未排時間"}</span>
      <span className="flex flex-col min-w-0">
        <span className="truncate text-[14px]">{p.caption.split("\n")[0] || "（沒有文案）"}</span>
        <span className="text-[13px] text-muted-foreground">
          {targets.map((t, i) => (
            <span key={t.account_id}>
              {i ? "、" : ""}{accName.get(t.account_id) ?? "?"}
              {t.result === "success"
                ? t.platform_url ? <>（<a href={t.platform_url} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">成功・看貼文</a>）</> : "（成功）"
                : t.result === "failed" ? <span className="text-danger">（失敗{t.error ? `：${t.error.slice(0, 60)}` : ""}）</span> : null}
            </span>
          ))}・{PROVIDER[p.provider] ?? p.provider}
        </span>
      </span>
      <span className="flex flex-wrap items-center gap-2 md:justify-end">
        {beyond ? <Status kind="danger">超過服務期</Status> : null}
        {p.missing_since ? <Status kind="warn">平台上找不到</Status> : null}
        {p.overdue ? <Status kind="warn">時間過了還沒回報結果</Status> : null}
        <Status kind={st.tone}>{st.label}</Status>
      </span>
    </li>
  );
}
