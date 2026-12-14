import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { buildTenantNav } from "@/lib/tenant-nav";
import { Shell } from "@/components/shell";
import { resolveRoleLayout } from "@/lib/industry/layout";
import { isSoloShop } from "./booking/data";

export default async function TenantLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  // 有角色版面的商家（美業）：只有一位服務人員的工作室，老闆首頁叫「今天的工作」
  const solo = resolveRoleLayout(ctx) ? await isSoloShop(ctx.tenant.id) : false;
  const { nav, manage, locked, mobileTabs } = buildTenantNav(ctx, { solo });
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
