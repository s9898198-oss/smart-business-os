import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { industryLabel, logoPublicUrl } from "@/lib/tenant";
import { Plus } from "lucide-react";
import { PageHeader, Panel, Section, Status, EmptyState, StatStrip, Tag, formatDate, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { WorkspaceMark } from "@/components/shell";

export const metadata = { title: "商家清單" };

export default async function AdminHome() {
  const supabase = await createClient();
  const [{ data: tenants }, { data: modules }, { data: links }] = await Promise.all([
    supabase
      .from("tenants")
      .select("id, slug, name, status, tenant_branding(primary_color, logo_path), created_at, industry_key, industry_custom, industry_templates(name), tenant_entitlements(module_key, status, expires_on), memberships(status, roles(key))")
      .order("created_at", { ascending: false }),
    supabase.from("modules").select("key, name").order("sort_order"),
    // 串接狀態（不含權杖：權杖在另一張表，平台管理員也讀不到）
    supabase.from("tenant_integrations").select("id, tenant_id, provider, status, account_name, token_last4, token_expires_at, data_access_expires_at, last_event_at, last_error").neq("status", "disconnected"),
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
    const br = (Array.isArray(t.tenant_branding) ? t.tenant_branding[0] : t.tenant_branding) as { primary_color: string; logo_path: string | null } | null;
    return { ...t, primary_color: br?.primary_color ?? null, logo_url: logoPublicUrl(br?.logo_path ?? null), industry: industryLabel(t.industry_key, t.industry_custom, (ind as { name: string } | null)?.name), active, expired, owners };
  });

  const activeCount = rows.filter((t) => t.status === "active").length;
  const expiredCount = rows.filter((t) => t.expired.length).length;
  const noOwner = rows.filter((t) => !t.owners).length;

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader
          eyebrow="平台管理後台"
          title="商家清單"
          description="每一家客戶都在這裡：開通了哪些功能、老闆有沒有加入、授權是否到期。"
          actions={
            <Link href="/admin/tenants/new" className="inline-flex h-11 md:h-10 items-center gap-1.5 rounded-[12px] bg-foreground font-semibold px-4 text-on-foreground font-medium hover:bg-primary-hover state-transition focus-ring">
              <Plus size={16} strokeWidth={2.2} aria-hidden="true" />新增商家
            </Link>
          }
        />
      </div>
      <StatStrip stats={[
        { label: "商家總數", value: rows.length },
        { label: "啟用中", value: activeCount },
        { label: "有功能已到期", value: expiredCount, tone: "warn", note: expiredCount ? "需要續約" : "目前沒有" },
        { label: "老闆尚未加入", value: noOwner, tone: "warn", note: noOwner ? "邀請信可能還沒收" : "全部已加入" },
      ]} />
      <Section title="所有商家" aside={`${rows.length} 家`}>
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
                    <th key={h} className="px-5 h-10 font-medium border-b border-border">{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id} className="group hover:bg-hover align-top">
                    <td className="px-5 py-3.5 border-b border-hairline">
                      <Link href={`/admin/tenants/${t.id}`} className="flex items-center gap-3 min-w-0">
                        <WorkspaceMark name={t.name} logoUrl={t.logo_url} color={t.primary_color ?? undefined} size={32} />
                        <span className="flex flex-col min-w-0">
                          <span className="font-medium underline-offset-4 group-hover:underline truncate">{t.name}</span>
                          <span className="text-[12px] text-muted-foreground font-mono">/app/{t.slug}</span>
                        </span>
                      </Link>
                    </td>
                    <td className="px-5 py-3.5 border-b border-hairline text-subtle-foreground pt-[18px]">{t.industry}</td>
                    <td className="px-5 py-3.5 border-b border-hairline pt-4">
                      <span className="flex flex-wrap gap-1">
                        {t.active.length ? t.active.map((e) => <Tag key={e.module_key}>{modName(e.module_key)}</Tag>) : <span className="text-muted-foreground">無</span>}
                        {t.expired.map((e) => <Tag key={e.module_key} tone="warn">{modName(e.module_key)} 到期 {formatDate(e.expires_on)}</Tag>)}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 border-b border-hairline pt-[18px] whitespace-nowrap">{t.owners ? `${t.owners} 位` : <span className="text-warn">尚未加入</span>}</td>
                    <td className="px-5 py-3.5 border-b border-hairline pt-[18px]">{t.status === "active" ? <Status kind="ok">啟用中</Status> : <Status kind="muted">已停用</Status>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {/* 手機版：清單 */}
            <ul className="md:hidden m-0 p-0 list-none">
              {rows.map((t) => (
                <li key={t.id} className="border-b border-border last:border-b-0">
                  <Link href={`/admin/tenants/${t.id}`} className="flex gap-3 px-5 py-3.5 active:bg-muted">
                    <WorkspaceMark name={t.name} logoUrl={t.logo_url} color={t.primary_color ?? undefined} size={36} />
                    <span className="flex flex-col gap-1 min-w-0 flex-1">
                      <span className="flex justify-between gap-3">
                        <span className="font-medium truncate">{t.name}</span>
                        {t.status === "active" ? <Status kind="ok">啟用中</Status> : <Status kind="muted">已停用</Status>}
                      </span>
                      <span className="text-[13px] text-muted-foreground">{t.industry}・{t.active.length ? `${t.active.length} 項功能` : "未開通功能"}{t.owners ? "" : "・老闆尚未加入"}</span>
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </>
        )}
      </Panel>
      </Section>
      <Section title="串接狀態" aside={<span className="flex items-center gap-3"><span>{(links ?? []).length} 個連結中</span><Link href="/admin/integrations" className="underline">設定診斷</Link></span>}>
        <Panel>
          {!(links ?? []).length ? <EmptyState title="還沒有商家連結第三方帳號" body="商家老闆在自己後台的「串接管理」連結 Instagram 後，狀態會出現在這裡。" /> : (
            <ul className="m-0 p-0 list-none">
              {(links ?? []).map((l) => {
                const t = rows.find((x) => x.id === l.tenant_id);
                return (
                  <li key={l.id} className="grid gap-1 px-5 md:px-6 py-3 border-b border-border last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-center text-[14px]">
                    <span className="flex flex-col gap-0.5 min-w-0">
                      <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{t?.name ?? "（商家）"}</span><Tag>{l.provider === "instagram" ? "IG" : l.provider}</Tag><span className="text-muted-foreground">@{l.account_name}・末 4 碼 {l.token_last4 || "—"}</span></span>
                      <span className="text-[13px] text-muted-foreground">最後收到 {l.last_event_at ? formatDateTime(l.last_event_at) : "—"}{l.data_access_expires_at ? `・資料存取到期 ${formatDate(l.data_access_expires_at.slice(0, 10))}` : ""}{l.token_expires_at ? `・權杖到期 ${formatDate(l.token_expires_at.slice(0, 10))}` : ""}</span>
                      {l.last_error ? <span className="text-[13px] text-danger">{l.last_error}</span> : null}
                    </span>
                    {l.status === "connected" ? <Status kind="ok">已連結</Status> : l.status === "expired" ? <Status kind="danger">已失效</Status> : <Status kind="warn">異常</Status>}
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>
    </>
  );
}
