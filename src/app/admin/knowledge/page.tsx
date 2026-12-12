import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { requirePlatformAdmin } from "@/lib/session";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, Tag, formatDate } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { ORIGIN_LABEL, STATUS_LABEL, VERIFY_LABEL } from "./labels";
import { KnowledgeForm } from "./knowledge-form";
import { KnowledgeImport } from "./knowledge-import";

export const metadata = { title: "企業知識庫" };

const BASE = "/admin/knowledge";

/** 企業知識庫：我們公司自己的知識，放在總平台；商家看不到 */
export default async function KnowledgePage({ searchParams }: { searchParams: Promise<{ s?: string; q?: string; tag?: string }> }) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: isOwner } = await supabase.rpc("is_platform_owner");
  const manage = isOwner === true;
  const s = manage && (sp.s === "draft" || sp.s === "retired") ? sp.s : "active";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const tag = (sp.tag ?? "").trim().slice(0, 40);

  let list = supabase.from("platform_knowledge_items").select("id, code, title, content, tags, origin, verification, owner_only, status, updated_at")
    .eq("status", s).order("updated_at", { ascending: false }).limit(300);
  if (q) {
    const like = `%${q.replace(/[\\%_,()]/g, " ")}%`;
    list = list.or(`title.ilike.${like},content.ilike.${like},applies_when.ilike.${like},code.ilike.${like}`);
  }
  if (tag) list = list.contains("tags", [tag]);
  const count = (st: string) => supabase.from("platform_knowledge_items").select("id", { count: "exact", head: true }).eq("status", st);
  const [{ data: items }, { data: allTags }, active, draft, retired, legacy] = await Promise.all([
    list, supabase.from("platform_knowledge_items").select("tags").eq("status", s).limit(2000), count("active"), count("draft"), count("retired"),
    supabase.from("platform_knowledge_items").select("id", { count: "exact", head: true }).neq("legacy_ref", ""),
  ]);
  const tagCount = new Map<string, number>();
  for (const r of allTags ?? []) for (const x of r.tags as string[]) tagCount.set(x, (tagCount.get(x) ?? 0) + 1);
  const topTags = [...tagCount.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 24);
  const href = (o: { s?: string; q?: string; tag?: string }) => {
    const p = new URLSearchParams(Object.entries({ s, q, tag, ...o }).filter(([k, v]) => v && !(k === "s" && v === "active")) as [string, string][]);
    return `${BASE}${p.size ? `?${p}` : ""}`;
  };

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader eyebrow="平台管理後台" title="企業知識庫"
          description="我們公司自己的決策、經驗、話術和規則。只放在總平台，商家看不到；標「機密」的只有平台負責人看得到。" />
      </div>
      {manage ? (
        <StatStrip stats={[
          { label: "生效中", value: active.count ?? 0 },
          { label: "待確認", value: draft.count ?? 0, tone: draft.count ? "warn" : undefined },
          { label: "已停用", value: retired.count ?? 0 },
        ]} />
      ) : null}

      <Section title="知識">
        <form className="flex gap-2 px-5 md:px-0 mb-3" action={BASE}>
          {s !== "active" ? <input type="hidden" name="s" value={s} /> : null}
          {tag ? <input type="hidden" name="tag" value={tag} /> : null}
          <Input name="q" defaultValue={q} placeholder="搜尋標題、內容、編號" aria-label="搜尋" className="max-w-sm" />
          <button className="h-11 px-4 shrink-0 whitespace-nowrap rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">搜尋</button>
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
          {!(items ?? []).length ? <EmptyState title={q || tag ? "沒有符合的知識" : s === "active" ? "還沒有知識" : `沒有${STATUS_LABEL[s]}的知識`} body={q || tag ? "換個關鍵字或標籤試試看。" : manage ? "在下方新增，或從均祐企業匯入。" : "平台負責人確認過的知識會出現在這裡。"} /> : (
            <ul className="m-0 p-0 list-none">
              {(items ?? []).map((k) => (
                <li key={k.id} className="border-b border-border last:border-b-0">
                  <Link href={`${BASE}/${k.id}`} className="grid gap-1 px-5 md:px-6 py-3.5 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <span className="flex flex-col gap-1 min-w-0">
                      <span className="font-medium">{k.title}</span>
                      <span className="text-[13px] text-muted-foreground line-clamp-2">{k.content}</span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {(k.tags as string[]).slice(0, 6).map((x) => <Tag key={x}>{x}</Tag>)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end text-[13px]">
                      {k.owner_only ? <Status kind="warn">機密</Status> : null}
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
        <>
          <Section title="新增知識">
            <Panel className="px-5 md:px-6 py-4">
              <details>
                <summary className="cursor-pointer font-semibold text-[14px]">寫一條新的知識</summary>
                <div className="mt-4"><KnowledgeForm /></div>
              </details>
            </Panel>
          </Section>
          <Section title="從均祐企業匯入" aside={(legacy.count ?? 0) > 0 ? `已搬 ${legacy.count} 條` : "還沒搬"}>
            <Panel className="px-5 md:px-6 py-4 grid gap-3 text-[14px] text-muted-foreground">
              <p className="m-0">在你的電腦用備份資料夾裡的複本執行 <code>scripts/migrate/export_knowledge.py</code>，把產生的檔案選進來。先預覽，確認後才寫入；已經搬過的不會重複，在這裡改過的也不會被蓋掉。</p>
              <KnowledgeImport />
            </Panel>
          </Section>
        </>
      ) : null}
    </>
  );
}
