import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { buildTenantNav } from "@/lib/tenant-nav";
import { Shell } from "@/components/shell";
import { isBeautyMode } from "@/lib/booking";
import { createClient } from "@/lib/supabase/server";

export default async function TenantLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  // 美業：只有一位服務人員的工作室，老闆首頁叫「今天的工作」
  let solo = false;
  if (isBeautyMode(ctx)) {
    const db = await createClient();
    const { count } = await db.from("staff_members").select("id", { count: "exact", head: true }).eq("tenant_id", ctx.tenant.id).eq("status", "active");
    solo = (count ?? 0) <= 1;
  }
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
