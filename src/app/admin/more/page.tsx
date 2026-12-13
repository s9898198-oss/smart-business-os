import { MoreList } from "@/components/shell";
import { PageHeader } from "@/components/ui/misc";
import { getSessionUser } from "@/lib/session";

export default async function AdminMore() {
  const user = await getSessionUser();
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={user?.email} title="更多" /></div>
      <MoreList items={[{ href: "/admin/modules", label: "功能目錄", icon: "grid" }, { href: "/admin/knowledge", label: "企業知識庫", icon: "knowledge" }, { href: "/admin/integrations", label: "串接設定診斷", icon: "settings" }, { href: "/account?next=%2Fadmin", label: "帳號安全", icon: "test" }, { href: "/select", label: "切換工作區", icon: "grid" }]} />
      <form action="/auth/logout" method="post" className="px-5 md:px-0"><button className="h-11 text-danger">登出</button></form>
    </>
  );
}
