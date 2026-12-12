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
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={`商家編號 ${ctx.tenant.id}`} title="商家設定" /></div>
      <SettingsForm slug={slug} tenant={ctx.tenant} />
      {migrationTenantSlug() === ctx.tenant.slug ? (
        <div className="px-5 md:px-0"><Link href={`/app/${slug}/migrate`} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">均祐企業搬遷</Link></div>
      ) : null}
    </>
  );
}
