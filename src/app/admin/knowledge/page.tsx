import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { requirePlatformAdmin } from "@/lib/session";
import { EmptyState, Notice, PageHeader, Panel, Section, StatStrip, Status, Tag, formatDate } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { cn } from "@/lib/cn";
import { migrationTenantSlug } from "@/lib/legacy/config";
import { LEGACY_COMPANY } from "@/lib/knowledge/categories";
import { ORIGIN_LABEL, STATUS_LABEL, VERIFY_LABEL, kindText } from "./labels";
import { kindNames, loadKindOptions } from "@/lib/knowledge/kinds";
import { KnowledgeForm } from "./knowledge-form";
import { KnowledgeImport } from "./knowledge-import";

export const metadata = { title: "企業知識庫" };

const BASE = "/admin/knowledge";
type Params = { s?: string; q?: string; tag?: string; co?: string; cat?: string; ty?: string };

/** 企業知識庫：我們公司自己的知識，放在總平台；商家看不到 */
export default async function KnowledgePage({ searchParams }: { searchParams: Promise<Params> }) {
  await requirePlatformAdmin();
  const sp = await searchParams;
  const supabase = await createClient();
  const { data: isOwner, error: ownerErr } = await supabase.rpc("is_platform_owner");
  const manage = isOwner === true;
  const s = manage && (sp.s === "draft" || sp.s === "retired") ? sp.s : "active";
  const q = (sp.q ?? "").trim().slice(0, 60);
  const tag = (sp.tag ?? "").trim().slice(0, 40);
  const co = (sp.co ?? "").trim().slice(0, 80);
  const cat = (sp.cat ?? "").trim().slice(0, 40);
  // 類型篩選：own_business:ad_marketing、general、industry:car_detailing
  const ty = /^(own_business|general|industry)(:[a-z0-9_]{1,40})?$/.test(sp.ty ?? "") ? sp.ty! : "";

  let list = supabase.from("platform_knowledge_items").select("id, code, title, content, tags, origin, verification, owner_only, status, updated_at, company, category, kind, business_key, industry_key, ai_usable")
    .eq("status", s).order("updated_at", { ascending: false }).limit(300);
  if (q) {
    const like = `%${q.replace(/[\\%_,()]/g, " ")}%`;
    list = list.or(`title.ilike.${like},content.ilike.${like},applies_when.ilike.${like},code.ilike.${like}`);
  }
  if (tag) list = list.contains("tags", [tag]);
  if (co) list = list.eq("company", co === "（沒填）" ? "" : co);
  if (cat) list = list.eq("category", cat === "未分類" ? "" : cat);
  if (ty) {
    const [tk, sub] = ty.split(":");
    list = list.eq("kind", tk);
    if (sub && tk === "own_business") list = list.eq("business_key", sub);
    if (sub && tk === "industry") list = list.eq("industry_key", sub);
  }
  const count = (st: string) => supabase.from("platform_knowledge_items").select("id", { count: "exact", head: true }).eq("status", st);
  const [{ data: items, error: listErr }, { data: facets }, active, draft, retired, legacy] = await Promise.all([
    list, supabase.from("platform_knowledge_items").select("tags, company, category, kind, business_key, industry_key").eq("status", s).limit(3000), count("active"), count("draft"), count("retired"),
    supabase.from("platform_knowledge_items").select("id", { count: "exact", head: true }).neq("legacy_ref", ""),
  ]);
  // 資料庫還沒建好（例如 deploy 沒跑到）時，直接講清楚，不要只顯示「還沒有知識」
  const notReady = ownerErr || listErr;
  const ids = (items ?? []).map((k) => k.id);
  const { data: files } = ids.length ? await supabase.from("platform_knowledge_files").select("item_id").in("item_id", ids).is("removed_at", null).eq("status", "verified") : { data: [] };
  const fileCount = new Map<string, number>();
  for (const f of files ?? []) fileCount.set(f.item_id, (fileCount.get(f.item_id) ?? 0) + 1);

  type Facet = { tags: string[]; company: string; category: string; kind: string; business_key: string | null; industry_key: string | null };
  const tally = (pick: (r: Facet) => string[]) => {
    const m = new Map<string, number>();
    for (const r of (facets ?? []) as Facet[]) for (const x of pick(r)) m.set(x, (m.get(x) ?? 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  };
  const kindOpts = await loadKindOptions();
  const names = kindNames(kindOpts);
  const kindKey = (r: { kind: string; business_key: string | null; industry_key: string | null }) =>
    r.kind === "own_business" ? `own_business:${r.business_key}` : r.kind === "industry" ? `industry:${r.industry_key}` : "general";
  const KIND_ORDER = ["own_business", "general", "industry"];
  const kinds = tally((r) => [kindKey(r)]).sort((a, b) => KIND_ORDER.indexOf(a[0].split(":")[0]) - KIND_ORDER.indexOf(b[0].split(":")[0]) || a[0].localeCompare(b[0]));
  const kindLabel = (key: string) => { const [kind, sub] = key.split(":"); return kindText({ kind, business_key: kind === "own_business" ? sub : null, industry_key: kind === "industry" ? sub : null }, names); };
  const companies = tally((r) => [r.company || "（沒填）"]);
  const categories = tally((r) => [r.category || "未分類"]);
  const topTags = tally((r) => r.tags).slice(0, 30);
  const href = (o: Partial<Params>) => {
    const p = new URLSearchParams(Object.entries({ s, q, tag, co, cat, ty, ...o }).filter(([k, v]) => v && !(k === "s" && v === "active")) as [string, string][]);
    return `${BASE}${p.size ? `?${p}` : ""}`;
  };
  const chip = (key: string, label: string, n: number, on: boolean, to: string) => (
    <Link key={key} href={to} className={cn("inline-flex items-center h-8 px-3 rounded-full border text-[13px] whitespace-nowrap", on ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>
      {label}<span className="ml-1 opacity-60 tabular-nums">{n}</span>
    </Link>
  );

  // 新增時「哪個企業」的建議：已經用過的、均祐企業、平台上的商家、我們廣告行銷的客戶
  let suggest: string[] = [];
  if (manage) {
    const adm = createAdminClient();
    const slug = migrationTenantSlug();
    const [{ data: tenants }, { data: mt }] = await Promise.all([adm.from("tenants").select("name").order("name").limit(200), slug ? adm.from("tenants").select("id").eq("slug", slug).maybeSingle() : Promise.resolve({ data: null })]);
    const { data: custs } = mt ? await adm.from("customers").select("name").eq("tenant_id", mt.id).eq("status", "active").order("name").limit(300) : { data: [] };
    suggest = [...new Set([LEGACY_COMPANY, ...companies.map(([c]) => c).filter((c) => c !== "（沒填）"), ...(tenants ?? []).map((t) => t.name), ...(custs ?? []).map((c) => c.name)])];
  }

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader eyebrow="平台管理後台" title="企業知識庫"
          description="分三種：自有企業（我們自己的事業，不給其他商家的 AI）、通用商業、產業。只放在總平台，商家看不到原文；標「機密」的只有平台負責人看得到。" />
      </div>
      {notReady ? (
        <div className="px-5 md:px-0"><Notice kind="warn">企業知識庫的資料庫還沒建好（{(ownerErr ?? listErr)?.code || "未知"}），所以這裡是空的。請到 Supabase 的 SQL Editor 依序執行 deploy 資料夾裡的「26_企業知識庫補齊與附件」「30_知識庫類型」（已經跑過的可以跳過），再重新整理這頁。</Notice></div>
      ) : !manage ? (
        <div className="px-5 md:px-0"><Notice kind="info">你目前的平台角色不是「平台負責人」，所以只看得到生效中、不是機密的知識，也不能新增、匯入或放檔案。</Notice></div>
      ) : null}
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
          {co ? <input type="hidden" name="co" value={co} /> : null}
          {cat ? <input type="hidden" name="cat" value={cat} /> : null}
          {ty ? <input type="hidden" name="ty" value={ty} /> : null}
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
        {kinds.length ? (
          <div className="grid gap-1.5 px-5 md:px-0 pb-2">
            <span className="text-[12px] text-muted-foreground">知識類型（自有企業不會給其他商家的 AI 使用）</span>
            <div className="flex flex-wrap gap-1.5">{kinds.map(([x, n]) => chip(`ty-${x}`, kindLabel(x), n, ty === x, href({ ty: ty === x ? "" : x })))}</div>
          </div>
        ) : null}
        {companies.length ? (
          <div className="grid gap-1.5 px-5 md:px-0 pb-2">
            <span className="text-[12px] text-muted-foreground">相關企業或客戶</span>
            <div className="flex flex-wrap gap-1.5">{companies.map(([x, n]) => chip(`co-${x}`, x, n, co === x, href({ co: co === x ? "" : x })))}</div>
          </div>
        ) : null}
        {categories.length ? (
          <div className="grid gap-1.5 px-5 md:px-0 pb-2">
            <span className="text-[12px] text-muted-foreground">分類</span>
            <div className="flex flex-wrap gap-1.5">{categories.map(([x, n]) => chip(`cat-${x}`, x, n, cat === x, href({ cat: cat === x ? "" : x })))}</div>
          </div>
        ) : null}
        {topTags.length ? (
          <details className="px-5 md:px-0 pb-3" open={!!tag}>
            <summary className="cursor-pointer text-[12px] text-muted-foreground">標籤（{topTags.length}）</summary>
            <div className="flex flex-wrap gap-1.5 mt-2">{topTags.map(([x, n]) => chip(`tag-${x}`, x, n, tag === x, href({ tag: tag === x ? "" : x })))}</div>
          </details>
        ) : null}
        {q || tag || co || cat || ty ? <p className="m-0 mb-2 px-5 md:px-0 text-[13px] text-muted-foreground">{[q ? `「${q}」` : "", ty ? kindLabel(ty) : "", co ? `企業「${co}」` : "", cat ? `分類「${cat}」` : "", tag ? `標籤「${tag}」` : ""].filter(Boolean).join("、")}：{(items ?? []).length} 條</p> : null}
        <Panel>
          {!(items ?? []).length ? <EmptyState title={q || tag || co || cat || ty ? "沒有符合的知識" : s === "active" ? "還沒有知識" : `沒有${STATUS_LABEL[s]}的知識`} body={q || tag || co || cat || ty ? "換個關鍵字、企業或分類試試看。" : manage ? "在下方新增，或從均祐企業匯入。" : "平台負責人確認過的知識會出現在這裡。"} /> : (
            <ul className="m-0 p-0 list-none">
              {(items ?? []).map((k) => (
                <li key={k.id} className="border-b border-border last:border-b-0">
                  <Link href={`${BASE}/${k.id}`} className="grid gap-1 px-5 md:px-6 py-3.5 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <span className="flex flex-col gap-1 min-w-0">
                      <span className="text-[12px] text-muted-foreground">{kindText(k, names)}・{k.company || "（沒填企業）"}・{k.category || "未分類"}{fileCount.get(k.id) ? `・附件 ${fileCount.get(k.id)}` : ""}</span>
                      <span className="font-medium">{k.title}</span>
                      <span className="text-[13px] text-muted-foreground line-clamp-2">{k.content}</span>
                      <span className="flex flex-wrap items-center gap-1.5">
                        {(k.tags as string[]).slice(0, 6).map((x) => <Tag key={x}>{x}</Tag>)}
                      </span>
                    </span>
                    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end text-[13px]">
                      {k.owner_only ? <Status kind="warn">機密</Status> : null}
                      {k.ai_usable ? <Status kind="ok">AI 可用</Status> : null}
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
          <Section title="新增知識" aside="存好之後可以在那一條放檔案">
            <Panel className="px-5 md:px-6 py-4">
              <details>
                <summary className="cursor-pointer font-semibold text-[14px]">寫一條新的知識</summary>
                <div className="mt-4"><KnowledgeForm companies={suggest} categories={categories.map(([c]) => c).filter((c) => c !== "未分類")} kinds={kindOpts} /></div>
              </details>
            </Panel>
          </Section>
          <Section title="從均祐企業匯入" aside={(legacy.count ?? 0) > 0 ? `已搬 ${legacy.count} 條` : "還沒搬"}>
            <Panel className="px-5 md:px-6 py-4 grid gap-3 text-[14px] text-muted-foreground">
              <p className="m-0">選均祐企業匯出的知識檔（例：「下載 → BOS匯入檔」裡的 3_企業知識庫.json）。先預覽，確認後才寫入；已經搬過的不會重複，在這裡改過的也不會被蓋掉。搬過來的企業會填「{LEGACY_COMPANY}」，分類從原本的標籤挑。</p>
              <KnowledgeImport />
            </Panel>
          </Section>
        </>
      ) : null}
    </>
  );
}
