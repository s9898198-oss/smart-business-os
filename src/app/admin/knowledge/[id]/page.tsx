import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { downloadLinks } from "@/lib/knowledge/files";
import { formatBytes } from "@/lib/works/roles";
import { requirePlatformAdmin } from "@/lib/session";
import { EmptyState, PageHeader, Panel, Section, Status, Tag, formatDateTime } from "@/components/ui/misc";
import { ActionForm } from "@/components/ui/action-form";
import { removeKnowledgeFile, setKnowledgeStatus } from "../actions";
import { KnowledgeFiles } from "../knowledge-files";
import { KnowledgeForm } from "../knowledge-form";
import { loadKindOptions } from "@/lib/knowledge/kinds";
import { ORIGIN_LABEL, STATUS_LABEL, VERIFY_LABEL } from "../labels";

type Source = { type?: string; ref?: string; date?: string; excerpt?: string };

export const metadata = { title: "企業知識庫" };

export default async function KnowledgeItemPage({ params }: { params: Promise<{ id: string }> }) {
  await requirePlatformAdmin();
  const { id } = await params;
  const base = "/admin/knowledge";
  const supabase = await createClient();
  const { data: isOwner } = await supabase.rpc("is_platform_owner");
  const manage = isOwner === true;
  const { data: k } = await supabase.from("platform_knowledge_items")
    .select("id, code, title, content, applies_when, rationale, outcome, origin, status, verification, owner_only, tags, sources, confidence, version, legacy_ref, approved_at, created_at, updated_at, company, category, kind, business_key, industry_key, ai_usable")
    .eq("id", id).maybeSingle();
  if (!k) notFound();
  const { data: versions } = manage
    ? await supabase.from("platform_knowledge_versions").select("version, snapshot, change_reason, created_at").eq("item_id", id).order("version", { ascending: false })
    : { data: [] };
  // 附件：用登入者的連線讀（RLS：讀得到這條知識才讀得到附件），再發 1 小時的下載連結
  const { data: files } = await supabase.from("platform_knowledge_files").select("id, name, mime, size_bytes, status, storage_path, created_at, verified_at").eq("item_id", id).is("removed_at", null).order("created_at");
  const links = await downloadLinks(createAdminClient(), (files ?? []).filter((f) => f.status === "verified"));
  const sources = (k.sources ?? []) as Source[];
  const block = (label: string, text: string) => text ? (
    <div className="grid gap-1"><span className="text-[13px] text-muted-foreground">{label}</span><p className="m-0 whitespace-pre-wrap text-[15px] leading-relaxed">{text}</p></div>
  ) : null;

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader eyebrow={<Link href={base} className="hover:underline underline-offset-4">企業知識庫</Link>} title={k.title}
          description={`${k.company || "（沒填企業）"}・${k.category || "未分類"}・${k.code ? `${k.code}・` : ""}${ORIGIN_LABEL[k.origin]}・第 ${k.version} 版・更新於 ${formatDateTime(k.updated_at)}${k.legacy_ref ? "・從均祐企業搬過來" : ""}`} />
      </div>

      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_18rem] md:items-start">
        <Section title="內容">
          <Panel className="px-5 md:px-6 py-5 grid gap-4">
            {block("內容", k.content)}
            {block("什麼時候用", k.applies_when)}
            {block("為什麼這樣決定", k.rationale)}
            {block("後來結果", k.outcome)}
            {(k.tags as string[]).length ? <div className="flex flex-wrap gap-1.5">{(k.tags as string[]).map((x) => <Link key={x} href={`${base}?tag=${encodeURIComponent(x)}`}><Tag>{x}</Tag></Link>)}</div> : null}
            {sources.length ? (
              <div className="grid gap-1 text-[13px] text-muted-foreground">
                <span>來源</span>
                {sources.map((s, i) => <span key={i}>{[s.ref, s.date].filter(Boolean).join("・")}{s.excerpt ? `：「${s.excerpt}」` : ""}</span>)}
              </div>
            ) : null}
          </Panel>
        </Section>

        <Section title="狀態">
          <Panel className="px-5 py-4 grid gap-3 text-[14px]">
            <span className="flex flex-wrap items-center gap-2">
              <Status kind={k.status === "active" ? "ok" : k.status === "draft" ? "warn" : "muted"}>{STATUS_LABEL[k.status]}</Status>
              <Status kind={k.verification === "verified" ? "ok" : "muted"}>{VERIFY_LABEL[k.verification]}</Status>
              {k.owner_only ? <Status kind="warn">機密：只有平台負責人看得到</Status> : <Status kind="muted">平台管理員都看得到</Status>}
            </span>
            {k.approved_at ? <span className="text-[13px] text-muted-foreground">確認生效：{formatDateTime(k.approved_at)}</span> : null}
            {manage ? (
              <div className="flex flex-wrap gap-2">
                {k.status !== "active" ? <ActionForm action={setKnowledgeStatus} hidden={{ id, status: "active" }} submit="確認生效" kind="primary" inline /> : null}
                {k.status === "active" ? <ActionForm action={setKnowledgeStatus} hidden={{ id, status: "retired" }} submit="停用" inline /> : null}
                {k.status === "retired" ? <ActionForm action={setKnowledgeStatus} hidden={{ id, status: "draft" }} submit="改回待確認" inline /> : null}
              </div>
            ) : null}
            {manage ? <p className="m-0 text-[13px] text-muted-foreground">停用不會刪除，隨時可以再確認生效。</p> : null}
          </Panel>
        </Section>
      </div>

      <Section title="附件" aside={(files ?? []).length ? `${(files ?? []).length} 個檔案` : undefined}>
        <Panel>
          {!(files ?? []).length ? <EmptyState title="還沒有檔案" body={manage ? "按下面「放檔案」，PDF、Word、圖片、影片都可以。" : "平台負責人放的檔案會出現在這裡。"} /> : (
            <ul className="m-0 p-0 list-none">
              {(files ?? []).map((f) => (
                <li key={f.id} className="border-b border-border last:border-b-0 px-5 md:px-6 py-3 grid gap-1 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <span className="flex flex-col min-w-0">
                    {links.get(f.id) ? <a href={links.get(f.id)} className="font-medium underline underline-offset-4 break-all">{f.name}</a> : <span className="font-medium break-all">{f.name}</span>}
                    <span className="text-[13px] text-muted-foreground">{formatBytes(Number(f.size_bytes))}・{formatDateTime(f.created_at)}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-3 md:justify-end">
                    {f.status === "verified" ? <Status kind="ok">已核對</Status> : f.status === "mismatch" ? <Status kind="danger">跟原檔對不起來，請再傳一次</Status> : <Status kind="warn">還沒傳完</Status>}
                    {manage ? <ActionForm action={removeKnowledgeFile} hidden={{ id: f.id, itemId: id }} submit="拿掉" inline /> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {manage ? <div className="px-5 md:px-6 py-4 border-t border-border"><KnowledgeFiles itemId={id} /></div> : null}
        </Panel>
        {manage ? <p className="m-0 mt-2 px-5 md:px-0 text-[13px] text-muted-foreground">檔案放在有權限保護的雲端，沒有公開網址；點檔名會下載（連結 1 小時內有效）。「拿掉」不會刪檔。</p> : null}
      </Section>

      {manage ? (
        <>
          <Section title="修改">
            <Panel className="px-5 md:px-6 py-4">
              <details>
                <summary className="cursor-pointer font-semibold text-[14px]">修改這條知識（舊內容會自動留一版）</summary>
                <div className="mt-4"><KnowledgeForm k={{ ...k, tags: k.tags as string[] }} companies={[k.company].filter(Boolean)} kinds={await loadKindOptions()} /></div>
              </details>
            </Panel>
          </Section>
          <Section title="歷史版本" aside={`目前是第 ${k.version} 版`}>
            <Panel>
              {!(versions ?? []).length ? <EmptyState title="還沒有改過" body="改了內容之後，舊的內容會留在這裡。" /> : (
                <ul className="m-0 p-0 list-none">
                  {(versions ?? []).map((v) => {
                    const snap = v.snapshot as { title?: string; content?: string };
                    return (
                      <li key={v.version} className="border-b border-border last:border-b-0 px-5 md:px-6 py-3.5">
                        <details>
                          <summary className="cursor-pointer text-[14px]"><span className="font-medium">第 {v.version} 版</span><span className="text-muted-foreground">・{formatDateTime(v.created_at)}{v.change_reason ? `・${v.change_reason}` : ""}</span></summary>
                          <div className="mt-2 grid gap-1 text-[14px]">
                            {snap.title ? <span className="font-medium">{snap.title}</span> : null}
                            {snap.content ? <p className="m-0 whitespace-pre-wrap text-muted-foreground">{snap.content}</p> : null}
                          </div>
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>
          </Section>
        </>
      ) : null}
    </>
  );
}
