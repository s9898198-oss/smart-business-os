import { requirePlatformAdmin } from "@/lib/session";
import { Shell, type NavItem } from "@/components/shell";

export default async function AdminLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePlatformAdmin();
  const nav: NavItem[] = [
    { href: "/admin", label: "商家清單", icon: "tenants", exact: true },
    { href: "/admin/tenants/new", label: "新增商家", icon: "add" },
    { href: "/admin/modules", label: "功能目錄", icon: "grid" },
    { href: "/admin/knowledge", label: "企業知識庫", icon: "knowledge" },
    { href: "/admin/integrations", label: "串接設定", icon: "settings" },
    { href: "/admin/audit", label: "操作紀錄", icon: "audit" },
  ];
  return (
    <Shell
      workspace="平台管理後台"
      roleLabel="平台管理員"
      nav={nav}
      navLabel="平台"
      secondary={[{ href: "/account?next=%2Fadmin", label: "帳號安全", icon: "test" }]}
      canSwitch
      footerNote={user.email}
      mobileTabs={[...nav.slice(0, 3), { href: "/admin/more", label: "更多", icon: "more" }]}
    >
      {children}
    </Shell>
  );
}
