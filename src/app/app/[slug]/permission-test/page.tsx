import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { PageHeader, Panel } from "@/components/ui/misc";
import { PermissionTests } from "./tests";

export const metadata = { title: "權限測試" };

export default async function PermissionTestPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  // 開發用頁面（業主 12/13：商家不用）：上線環境只有平台自己的工作區打得開；本機開發時照常開放，給 scripts/e2e/acceptance.mjs 驗收用
  if (!ctx || (!ctx.tenant.isPlatform && process.env.NODE_ENV !== "development")) notFound();
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={`目前身分：${ctx.role.name}`} title="權限測試" /></div>
      <Panel className="px-5 py-4 md:px-6">
        <p className="m-0 text-[14px] text-subtle-foreground">
          這一頁的按鈕對所有角色都會顯示，按下後由伺服器決定能不能做。它們呼叫的是和正式頁面<strong className="text-foreground">同一個伺服器功能</strong>，用來證明擋住的地方在伺服器，不只是把按鈕藏起來。每一次按下（成功或被拒絕）都會寫進操作紀錄。
        </p>
      </Panel>
      <PermissionTests slug={slug} defaultPhone={ctx.role.key === "owner" ? "02-0000-0001" : "02-0000-0002"} currentPhone={ctx.tenant.contactPhone} />
    </>
  );
}
