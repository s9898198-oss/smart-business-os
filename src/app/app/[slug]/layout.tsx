import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { buildTenantNav } from "@/lib/tenant-nav";
import { Shell } from "@/components/shell";

export default async function TenantLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const { nav, manage, locked, mobileTabs } = buildTenantNav(ctx);
  return (
    <Shell
      workspace={ctx.tenant.name}
      roleLabel={ctx.role.name}
      logoUrl={ctx.tenant.logoUrl}
      primaryColor={ctx.tenant.primaryColor}
      nav={nav}
      locked={locked}
      secondary={manage}
      mobileTabs={mobileTabs}
      canSwitch={ctx.user.isPlatformStaff}
      footerNote={ctx.user.email}
    >
      {children}
    </Shell>
  );
}
