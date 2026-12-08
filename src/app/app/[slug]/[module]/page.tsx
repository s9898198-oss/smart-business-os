import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, Panel, Section, EmptyState, formatDate, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { TestRecordForm } from "./form";

const STAGE: Record<string, string> = { booking: "第三階段", quote: "第五階段", order: "第二階段", line_confirm: "第四階段", social: "第七階段", ai_chat: "第八階段" };

export default async function ModulePage({ params }: { params: Promise<{ slug: string; module: string }> }) {
  const { slug, module } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const mod = ctx.modules.find((m) => m.key === module);
  if (!mod) notFound();

  const ent = ctx.entitlements.find((e) => e.module_key === module);
  const expired = !!ent && ent.status !== "suspended" && !!ent.expires_on && ent.expires_on < todayTaipei();
  const usable = ctx.activeModules.has(module) && ctx.permissions.has(`module.${module}`);
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.tenant.name} title={mod.name} /></div>;

  if (!usable) {
    const [title, body] = expired
      ? ["已到期，請聯絡我們續約", `「${mod.name}」已在 ${formatDate(ent!.expires_on)} 到期，暫時無法使用。你的資料都還保留著，續約後會原樣恢復。`]
      : !ctx.permissions.has(`module.${module}`)
        ? ["你的角色沒有使用權限", "如果需要使用這個功能，請聯絡商家老闆調整你的角色。"]
        : ["尚未開通", `你的商家還沒有開通「${mod.name}」。如果想使用，請聯絡我們。`];
    return (<>{header}<Panel><EmptyState title={title} body={body} /></Panel></>);
  }

  const supabase = await createClient();
  const { data: records } = await supabase
    .from("module_test_records")
    .select("id, public_code, content, created_at")
    .eq("tenant_id", ctx.tenant.id)
    .eq("module_key", module)
    .order("created_at", { ascending: false });

  return (
    <>
      {header}
      <Panel className="px-5 py-4 md:px-6">
        <p className="m-0 font-medium">這是空殼頁面</p>
        <p className="m-0 mt-1 text-[14px] text-subtle-foreground">真正的「{mod.name}」會在{STAGE[module] ?? "後續階段"}開發。第一階段只用來證明：開通才看得到、到期自動關閉、重新開通資料還在。到期日：{formatDate(ent?.expires_on ?? null)}。</p>
      </Panel>
      <Section title="測試資料" aside="驗收用，不是正式資料">
        <Panel>
          <div className="px-5 md:px-6 py-4 border-b border-border"><TestRecordForm slug={slug} module={module} /></div>
          {(records ?? []).length === 0 ? (
            <EmptyState title="還沒有測試資料" body="新增一筆，例如「到期測試 001」，記下編號和建立時間，用來確認功能到期再開通後資料還在。" />
          ) : (
            <ul className="m-0 p-0 list-none">
              {(records ?? []).map((r) => (
                <li key={r.id} className="flex flex-wrap justify-between gap-2 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                  <span className="flex flex-col"><span className="font-medium">{r.content}</span><span className="text-[13px] text-muted-foreground">建立時間 {formatDateTime(r.created_at)}</span></span>
                  <span className="font-mono text-[14px]">{r.public_code}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>
    </>
  );
}
