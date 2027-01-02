import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { buildTenantNav } from "@/lib/tenant-nav";
import { Shell, type NavItem } from "@/components/shell";
import { resolveRoleLayout } from "@/lib/industry/layout";
import { isSoloShop } from "./booking/data";
import { LangProvider } from "@/components/lang";
import { translator } from "@/lib/i18n";
import { getLang } from "@/lib/i18n/server";

export default async function TenantLayout({ children, params }: { children: React.ReactNode; params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  // 有角色版面的商家（美業）：只有一位服務人員的工作室，老闆首頁叫「今天的工作」
  const solo = resolveRoleLayout(ctx) ? await isSoloShop(ctx.tenant.id) : false;
  const { nav, manage, locked, mobileTabs } = buildTenantNav(ctx, { solo });
  const lang = await getLang();
  const t = translator(lang);
  const tr = (items: NavItem[]): NavItem[] => items.map((i) => ({ ...i, label: t(i.label), hint: i.hint && t(i.hint), children: i.children && tr(i.children) }));
  return (
    <LangProvider lang={lang}>
    <Shell
      workspace={ctx.tenant.name}
      roleLabel={t(ctx.role.name)}
      logoUrl={ctx.tenant.logoUrl}
      primaryColor={ctx.tenant.primaryColor}
      nav={tr(nav)}
      navLabel={t("功能")}
      locked={locked.map((l) => ({ label: t(l.label), note: t(l.note) }))}
      secondary={tr(manage)}
      mobileTabs={tr(mobileTabs)}
      canSwitch={ctx.user.isPlatformStaff}
      footerNote={ctx.user.email}
    >
      {children}
    </Shell>
    </LangProvider>
  );
}
