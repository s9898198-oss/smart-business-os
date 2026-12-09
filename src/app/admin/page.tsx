import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { industryLabel } from "@/lib/tenant";
import { PageHeader, Panel, Status, EmptyState, formatDate, todayTaipei } from "@/components/ui/misc";

export const metadata = { title: "商家清單" };

export default async function AdminHome() {
  const supabase = await createClient();
  const [{ data: tenants }, { data: modules }] = await Promise.all([
    supabase
      .from("tenants")
      .select("id, slug, name, status, created_at, industry_key, industry_custom, industry_templates(name), tenant_entitlements(module_key, status, expires_on), memberships(status, roles(key))")
      .order("created_at", { ascending: false }),
    supabase.from("modules").select("key, name").order("sort_order"),
  ]);
  const today = todayTaipei();
  const modName = (k: string) => modules?.find((m) => m.key === k)?.name ?? k;
  const rows = (tenants ?? []).map((t) => {
    const ents = (t.tenant_entitlements ?? []) as { module_key: string; status: string; expires_on: string | null }[];
    const active = ents.filter((e) => e.status !== "suspended" && (!e.expires_on || e.expires_on >= today));
    const expired = ents.filter((e) => e.status !== "suspended" && e.expires_on && e.expires_on < today);
    const owners = ((t.memberships ?? []) as { status: string; roles: { key: string } | { key: string }[] }[]).filter(
      (m) => m.status === "active" && (Array.isArray(m.roles) ? m.roles[0]?.key : m.roles?.key) === "owner",
    ).length;
    const ind = Array.isArray(t.industry_templates) ? t.industry_templates[0] : t.industry_templates;
    return { ...t, industry: industryLabel(t.industry_key, t.industry_custom, (ind as { name: string } | null)?.name), active, expired, owners };
  });

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader
          eyebrow={`共 ${rows.length} 家商家`}
          title="商家清單"
          actions={<Link href="/admin/tenants/new" className="inline-flex h-11 md:h-9 items-center rounded-md bg-foreground px-4 text-white font-medium">新增商家</Link>}
        />
      </div>
      <Panel>
        {rows.length === 0 ? (
          <EmptyState title="還沒有商家" body="按「新增商家」建立第一家，選擇產業並勾選要開通的功能。不需要改程式。" />
        ) : (
          <>
            {/* 電腦版：表格 */}
            <table className="hidden md:table w-full border-collapse text-[14px]">
              <thead>
                <tr className="text-left text-[12px] text-muted-foreground">
                  {["商家", "產業", "已開通功能", "老闆", "狀態"].map((h) => (
                    <th key={h} className="px-4 py-2.5 font-medium border-b border-border">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} className="hover:bg-muted/60">
                    <td className="px-4 py-3 border-b border-[#f0f0f0]">
                      <Link href={`/admin/tenants/${t.id}`} className="font-medium underline-offset-4 hover:underline">{t.name}</Link>
                      <span className="block text-[12px] text-muted-foreground">/app/{t.slug}</span>
                    </td>
                    <td className="px-4 py-3 border-b border-[#f0f0f0] text-subtle-foreground">{t.industry}</td>
                    <td className="px-4 py-3 border-b border-[#f0f0f0]">
                      {t.active.length ? t.active.map((e) => modName(e.module_key)).join("、") : <span className="text-muted-foreground">無</span>}
                      {t.expired.length ? <span className="block text-[12px] text-warn">已到期：{t.expired.map((e) => `${modName(e.module_key)}（${formatDate(e.expires_on)}）`).join("、")}</span> : null}
                    </td>
                    <td className="px-4 py-3 border-b border-[#f0f0f0]">{t.owners ? `${t.owners} 位` : <span className="text-warn">尚未加入</span>}</td>
                    <td className="px-4 py-3 border-b border-[#f0f0f0]">{t.status === "active" ? <Status kind="ok">啟用中</Status> : <Status kind="muted">已停用</Status>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* 手機版：清單 */}
            <ul className="md:hidden m-0 p-0 list-none">
              {rows.map((t) => (
                <li key={t.id} className="border-b border-border last:border-b-0">
                  <Link href={`/admin/tenants/${t.id}`} className="flex flex-col gap-1 px-5 py-3.5">
                    <span className="flex justify-between gap-3">
                      <span className="font-medium">{t.name}</span>
                      {t.status === "active" ? <Status kind="ok">啟用中</Status> : <Status kind="muted">已停用</Status>}
                    </span>
                    <span className="text-[13px] text-muted-foreground">{t.industry}・{t.active.length ? t.active.map((e) => modName(e.module_key)).join("、") : "未開通功能"}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
    </>
  );
}
