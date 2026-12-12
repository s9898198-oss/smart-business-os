import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, Tag, formatDate } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { ORIGIN_LABEL, STATUS_LABEL, VERIFY_LABEL } from "./labels";
import { KnowledgeForm } from "./knowledge-form";

export const metadata = { title: "知識庫" };

export default async function KnowledgePage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ s?: string; q?: string; tag?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "knowledge");
  const base = `/app/${slug}/knowledge`;
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="知識庫" description="公司的決策、經驗、話術和規則。生效中的知識全公司都看得到；標「只有老闆」的只有老闆看得到。" /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const manage = ctx.permissions.has("knowledge.manage");
  const s = manage && (sp.s === "draft" || sp.s === "retired") ? sp.s : "active";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const tag = (sp.tag ?? "").trim().slice(0, 40);
  const supabase = await createClient();
  const t = ctx.tenant.id;

  let list = supabase.from("knowledge_items").select("id, code, title, content, tags, origin, verification, owner_only, status, updated_at")
    .eq("tenant_id", t).eq("status", s).order("updated_at", { ascending: false }).limit(300);
  if (q) {
    const like = `%${q.replace(/[\\%_,()]/g, " ")}%`;
    list = list.or(`title.ilike.${like},content.ilike.${like},applies_when.ilike.${like},code.ilike.${like}`);
  }
  if (tag) list = list.contains("tags", [tag]);
  const count = (st: string) => supabase.from("knowledge_items").select("id", { count: "exact", head: true }).eq("tenant_id", t).eq("status", st);
  const [{ data: items }, { data: allTags }, active, draft, retired] = await Promise.all([
    list, supabase.from("knowledge_items").select("tags").eq("tenant_id", t).eq("status", s).limit(2000), count("active"), count("draft"), count("retired"),
  ]);
  const tagCount = new Map<string, number>();
  for (const r of allTags ?? []) for (const x of r.tags as string[]) tagCount.set(x, (tagCount.get(x) ?? 0) + 1);
  const topTags = [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 24);
  const href = (o: { s?: string; q?: string; tag?: string }) => {
    const p = new URLSearchParams(Object.entries({ s, q, tag, ...o }).filter(([k, v]) => v && !(k === "s" && v === "active")) as [string, string][]);
    return `${base}${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      {header}
      {manage ? (
        <StatStrip stats={[
          { label: "生效中", value: active.count ?? 0 },
          { label: "待確認", value: draft.count ?? 0, tone: draft.count ? "warn" : undefined },
          { label: "已停用", value: retired.count ?? 0 },
        ]} />
      ) : null}

      <Section title="知識">
        <form className="flex gap-2 px-5 md:px-0 mb-3" action={base}>
          {s !== "active" ? <input type="hidden" name="s" value={s} /> : null}
          {tag ? <input type="hidden" name="tag" value={tag} /> : null}
          <Input name="q" defaultValue={q} placeholder="搜尋標題、內容、編號" aria-label="搜尋" className="max-w-sm" />
          <button className="h-11 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">搜尋</button>
        </form>
        {manage ? (
          <div className="flex gap-2 overflow-x-auto px-5 md:px-0 pb-2">
            {(["active", "draft", "retired"] as const).map((k) => (
              <Link key={k} href={href({ s: k, tag: "" })} className={cn("inline-flex items-center h-9 px-3.5 rounded-full border text-[13px] whitespace-nowrap", s === k ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>{STATUS_LABEL[k]}</Link>
            ))}
          </div>
        ) : null}
        {topTags.length ? (
          <div className="flex flex-wrap gap-1.5 px-5 md:px-0 pb-3">
            {topTags.map(([x, n]) => (
              <Link key={x} href={href({ tag: tag === x ? "" : x })} className={cn("inline-flex items-center h-8 px-3 rounded-full border text-[13px]", tag === x ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>
                {x}<span className="ml-1 opacity-60 tabular-nums">{n}</span>
              </Link>
            ))}
          </div>
        ) : null}
        {q || tag ? <p className="m-0 mb-2 px-5 md:px-0 text-[13px] text-muted-foreground">{q ? `「${q}」` : ""}{tag ? `標籤「${tag}」` : ""}：{(items ?? []).length} 條</p> : null}
        <Panel>
          {!(items ?? []).length ? <EmptyState title={q || tag ? "沒有符合的知識" : s === "active" ? "還沒有知識" : `沒有${STATUS_LABEL[s]}的知識`} body={q || tag ? "換個關鍵字或標籤試試看。" : manage ? "在下方新增，或到「均祐企業搬遷」匯入舊系統的知識。" : "老闆確認過的知識會出現在這裡。"} /> : (
            <ul className="m-0 p-0 list-none">
              {(items ?? []).map((k) => (
                <li key={k.id} className="border-b border-border last:border-b-0">
                  <Link href={`${base}/${k.id}`} className="grid gap-1 px-5 md:px-6 py-3.5 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <span className="flex flex-col gap-1 min-w-0">
                      <span className="font-medium">{k.title}</span>
                      <span className="text-[13px] text-muted-foreground line-clamp-2">{k.content}</span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {(k.tags as string[]).slice(0, 6).map((x) => <Tag key={x}>{x}</Tag>)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end text-[13px]">
                      {k.owner_only ? <Status kind="warn">只有老闆</Status> : null}
                      <Status kind={k.verification === "verified" ? "ok" : "muted"}>{VERIFY_LABEL[k.verification]}</Status>
                      <span className="text-muted-foreground">{ORIGIN_LABEL[k.origin]}・{formatDate(k.updated_at.slice(0, 10))}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>

      {manage ? (
        <Section title="新增知識">
          <Panel className="px-5 md:px-6 py-4">
            <details>
              <summary className="cursor-pointer font-semibold text-[14px]">寫一條新的知識</summary>
              <div className="mt-4"><KnowledgeForm slug={slug} /></div>
            </details>
          </Panel>
        </Section>
      ) : null}
    </>
  );
}
