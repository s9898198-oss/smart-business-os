import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, Panel, Section, Status, Notice, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { EntitlementRow, InviteForm } from "./forms";
import { revokeInvitation, setTenantStatus } from "../../actions";
import { industryLabel, logoPublicUrl } from "@/lib/tenant";
import { SCALES } from "@/lib/industry/config";

type IndustryRow = {
  industry_key: string; kind: string; subcategory: string | null; template_version: number;
  industry_template_versions: VersionRow | VersionRow[] | null;
};
type VersionRow = { config: unknown; industry_templates: { name: string; version: number } | { name: string; version: number }[] | null };

export const metadata = { title: "商家詳情" };

export default async function TenantDetail({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ created?: string; logo_error?: string }> }) {
  const { id } = await params;
  const sp = await searchParams;
  if (!/^[0-9a-f-]{36}$/.test(id)) notFound();
  const supabase = await createClient();
  const { data: t } = await supabase
    .from("tenants")
    .select("id, slug, name, status, contact_phone, created_at, industry_key, industry_custom, industry_templates(name), tenant_branding(primary_color, logo_path)")
    .eq("id", id)
    .maybeSingle();
  if (!t) notFound();

  const [{ data: modules }, { data: ents }, { data: records }, { data: members }, { data: invites }, { data: sources }, inds, stores, scale] = await Promise.all([
    supabase.from("modules").select("key, name, depends_on, dev_status").order("sort_order"),
    supabase.from("tenant_entitlements").select("module_key, status, expires_on, note, updated_at").eq("tenant_id", id),
    supabase.from("module_test_records").select("module_key").eq("tenant_id", id),
    supabase.from("memberships").select("id, status, user_id, roles(name), profiles:user_id(email, full_name)").eq("tenant_id", id),
    supabase.from("invitations").select("id, email, expires_at, accepted_at, revoked_at, created_at, roles(name)").eq("tenant_id", id).order("created_at", { ascending: false }).limit(20),
    supabase.from("entitlement_sources").select("id, module_key, source_type, starts_on, expires_on, status, note").eq("tenant_id", id).order("created_at"),
    // F1：產業、模板版本、門店（資料庫還沒部署 F1 時查詢失敗，整區不顯示）
    supabase.from("tenant_industries").select("industry_key, kind, subcategory, template_version, industry_template_versions(config, industry_templates(name, version))").eq("tenant_id", id),
    supabase.from("stores").select("id, name, is_main, status, region").eq("tenant_id", id).order("is_main", { ascending: false }).order("sort_order"),
    supabase.from("tenants").select("business_scale").eq("id", id).maybeSingle(),
  ]);
  const today = todayTaipei();
  const ind = (Array.isArray(t.industry_templates) ? t.industry_templates[0] : t.industry_templates) as { name: string } | null;
  const br = (Array.isArray(t.tenant_branding) ? t.tenant_branding[0] : t.tenant_branding) as { primary_color: string; logo_path: string | null } | null;
  const logo = logoPublicUrl(br?.logo_path ?? null);
  const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x);
  const scaleKey = (scale.data as { business_scale?: string | null } | null)?.business_scale ?? null;
  const scaleLabel = scaleKey && scaleKey in SCALES ? SCALES[scaleKey as keyof typeof SCALES] : "未設定（既有商家）";

  return (
    <>
      <div className="px-5 md:px-0 flex flex-col gap-4">
        {sp.created ? <Notice kind="ok">商家已建立。下一步：在下方「邀請成員」邀請這家商家的老闆。</Notice> : null}
        {sp.logo_error ? <Notice kind="warn">標誌沒有上傳成功（格式或大小不符），其他資料已建立。</Notice> : null}
        <PageHeader
          back={{ href: "/admin", label: "商家清單" }}
          eyebrow={industryLabel(t.industry_key, t.industry_custom, ind?.name)}
          title={t.name}
          actions={
            <form action={setTenantStatus}>
              <input type="hidden" name="tenantId" value={t.id} />
              <input type="hidden" name="status" value={t.status === "active" ? "suspended" : "active"} />
              <button className="h-11 md:h-9 px-4 rounded-md border border-border-strong bg-surface hover:bg-hover">{t.status === "active" ? "停用商家" : "恢復啟用"}</button>
            </form>
          }
        />
      </div>

      <Panel className="grid grid-cols-2 md:grid-cols-4">
        {[
          ["狀態", t.status === "active" ? <Status key="s" kind="ok">啟用中</Status> : <Status key="s" kind="muted">已停用</Status>],
          ["商家後台網址", <span key="u" className="break-all">/app/{t.slug}</span>],
          ["商家編號", <span key="i" className="break-all text-[12px] font-mono">{t.id}</span>],
          ["品牌", <span key="b" className="flex items-center gap-2">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {logo ? <img src={logo} alt="" className="size-6 rounded object-cover border border-border" /> : <span className="size-6 rounded" style={{ background: br?.primary_color ?? "#171717" }} />}
            {br?.primary_color}</span>],
        ].map(([k, v], i) => (
          <div key={i} className={`px-5 py-3.5 flex flex-col gap-1 border-border ${i % 2 ? "border-l" : ""} ${i > 1 ? "border-t md:border-t-0" : ""} ${i === 2 ? "md:border-l" : ""}`}>
            <span className="text-[12px] text-muted-foreground">{k}</span>
            <span className="text-[14px]">{v}</span>
          </div>
        ))}
      </Panel>

      {!inds.error && !stores.error ? (
        <Section title="產業與門店" aside="模板更新不會自動套用到這家商家">
          <Panel>
            <ul className="m-0 p-0 list-none">
              {((inds.data ?? []) as IndustryRow[]).sort((a, b) => (a.kind === "primary" ? -1 : b.kind === "primary" ? 1 : 0)).map((r) => {
                const ver = one(r.industry_template_versions);
                const tpl = one(ver?.industry_templates ?? null);
                const subs = (ver?.config as { subcategories?: { key: string; name: string }[] } | undefined)?.subcategories ?? [];
                const sub = r.subcategory ? subs.find((x) => x.key === r.subcategory)?.name ?? r.subcategory : null;
                const behind = tpl && tpl.version > r.template_version;
                return (
                  <li key={r.industry_key} className="flex flex-wrap items-baseline justify-between gap-2 px-5 py-3 border-b border-border">
                    <span className="flex items-baseline gap-2 min-w-0">
                      <span className="text-[12px] text-muted-foreground shrink-0">{r.kind === "primary" ? "主行業" : "兼營"}</span>
                      <span className="font-medium">{industryLabel(r.industry_key, r.industry_key === t.industry_key ? t.industry_custom : null, tpl?.name)}</span>
                      {sub ? <span className="text-[13px] text-subtle-foreground">・{sub}</span> : null}
                    </span>
                    <span className="text-[13px] tabular-nums">
                      模板第 {r.template_version} 版{behind ? <span className="text-muted-foreground">（最新第 {tpl!.version} 版，尚未套用）</span> : <span className="text-muted-foreground">（最新）</span>}
                    </span>
                  </li>
                );
              })}
              <li className="flex items-baseline justify-between gap-2 px-5 py-3 border-b border-border">
                <span className="text-[12px] text-muted-foreground">經營規模</span>
                <span className="text-[13px]">{scaleLabel}</span>
              </li>
              <li className="flex flex-col gap-1.5 px-5 py-3">
                <span className="text-[12px] text-muted-foreground">門店（{(stores.data ?? []).length} 家）</span>
                <span className="flex flex-wrap gap-2">
                  {(stores.data ?? []).map((st) => (
                    <span key={st.id} className="inline-flex items-center gap-1.5 rounded-full border border-border px-3 py-1 text-[13px]">
                      {st.name}{st.is_main ? <span className="text-muted-foreground">・主店</span> : null}{st.region ? <span className="text-muted-foreground">・{st.region}</span> : null}{st.status !== "active" ? <span className="text-muted-foreground">・已停用</span> : null}
                    </span>
                  ))}
                </span>
              </li>
            </ul>
          </Panel>
        </Section>
      ) : null}

      <Section title="功能授權" aside="同一功能可有多個來源（買斷、訂閱、贈送…），任一有效就能用；這裡的開關只管「手動開通」；資料不會刪除">
        <Panel>
          {(modules ?? []).map((m) => {
            const e = (ents ?? []).find((x) => x.module_key === m.key) ?? null;
            const count = (records ?? []).filter((r) => r.module_key === m.key).length;
            return <EntitlementRow key={m.key} tenantId={t.id} module={m} ent={e} today={today} retained={count} sources={(sources ?? []).filter((x) => x.module_key === m.key)} />;
          })}
        </Panel>
      </Section>

      <Section title="成員">
        <Panel>
          {(members ?? []).length === 0 ? (
            <p className="m-0 px-5 py-4 text-subtle-foreground">還沒有成員。請在下方邀請老闆。</p>
          ) : (
            <ul className="m-0 p-0 list-none">
              {(members ?? []).map((m) => {
                const p = one(m.profiles as { email: string; full_name: string | null } | { email: string; full_name: string | null }[] | null);
                const r = one(m.roles as { name: string } | { name: string }[] | null);
                return (
                  <li key={m.id} className="flex justify-between gap-3 px-5 py-3 border-b border-border last:border-b-0">
                    <span className="flex flex-col min-w-0"><span className="font-medium">{p?.full_name ?? "—"}</span><span className="text-[13px] text-muted-foreground break-all">{p?.email}</span></span>
                    <span className="flex flex-col items-end gap-0.5"><span>{r?.name}</span>{m.status === "active" ? null : <Status kind="muted">已停用</Status>}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="邀請成員" aside="連結 72 小時內有效、只能使用一次">
        <Panel className="p-5 md:p-6 flex flex-col gap-5">
          <InviteForm tenantId={t.id} />
          {(invites ?? []).length ? (
            <ul className="m-0 p-0 list-none border-t border-border">
              {(invites ?? []).map((i) => {
                const r = one(i.roles as { name: string } | { name: string }[] | null);
                const state = i.accepted_at ? "已接受" : i.revoked_at ? "已取消" : new Date(i.expires_at) < new Date() ? "已過期" : "等待接受";
                return (
                  <li key={i.id} className="flex flex-wrap items-center justify-between gap-2 py-3 border-b border-border last:border-b-0">
                    <span className="flex flex-col min-w-0"><span className="break-all">{i.email}</span><span className="text-[12px] text-muted-foreground">{r?.name}・{formatDateTime(i.created_at)} 寄出</span></span>
                    <span className="flex items-center gap-3">
                      <Status kind={state === "已接受" ? "ok" : state === "等待接受" ? "warn" : "muted"}>{state}</Status>
                      {state === "等待接受" ? (
                        <form action={revokeInvitation}><input type="hidden" name="invitationId" value={i.id} /><button className="text-[13px] underline underline-offset-4 text-subtle-foreground">取消</button></form>
                      ) : null}
                    </span>
                  </li>
                );
              })}
            </ul>
          ) : null}
        </Panel>
      </Section>
    </>
  );
}
