import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import Link from "next/link";
import { PageHeader, Panel, EmptyState } from "@/components/ui/misc";
import { migrationTenantSlug } from "@/lib/legacy/config";
import { SettingsForm } from "./form";

export const metadata = { title: "商家設定" };

export default async function SettingsPage({ params }: { params: Promise<{ slug: string; tenantId: string }> }) {
  const { slug, tenantId } = await params;
  const ctx = await getTenantContext(slug);
  // 網址中的商家編號必須和登入者所屬商家一致，否則一律當作不存在
  if (!ctx || ctx.tenant.id !== tenantId) notFound();
  if (!ctx.permissions.has("settings.manage")) {
    return (<><div className="px-5 md:px-0"><PageHeader title="商家設定" /></div><Panel><EmptyState title="沒有權限" body="只有商家老闆可以修改商家設定。" /></Panel></>);
  }
  const hasCrm = ctx.activeModules.has("crm") && ctx.permissions.has("module.crm");
  const isMigration = migrationTenantSlug() === ctx.tenant.slug;
  const btn = "inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover";
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={`商家編號 ${ctx.tenant.id}`} title="商家設定" /></div>
      <SettingsForm slug={slug} tenant={ctx.tenant} showBranding={ctx.tenant.isPlatform} />
      {/* 其他設定：銷售階段（客戶頁不再放按鈕，改從這裡進）、均祐企業搬遷 */}
      {hasCrm || isMigration ? (
        <div className="px-5 md:px-0 flex flex-wrap gap-2">
          {hasCrm ? <Link href={`/app/${slug}/crm/stages`} className={btn}>銷售階段設定</Link> : null}
          {isMigration ? <Link href={`/app/${slug}/migrate`} className={btn}>均祐企業搬遷</Link> : null}
        </div>
      ) : null}
    </>
  );
}
