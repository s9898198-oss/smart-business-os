import Link from "next/link";
import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { PageHeader, Panel, Section, Status, formatDate, todayTaipei } from "@/components/ui/misc";

export const metadata = { title: "今日總覽" };

export default async function TenantHome({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const today = todayTaipei();
  const dateLabel = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "long", day: "numeric", weekday: "short" }).format(new Date());
  const rows = ctx.modules
    .map((m) => ({ m, e: ctx.entitlements.find((x) => x.module_key === m.key) }))
    .filter(({ e }) => e && e.status !== "suspended");

  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={`${dateLabel}・${ctx.tenant.industryName}`} title="今日總覽" /></div>

      <Panel className="px-5 py-4 md:px-6">
        <p className="m-0 font-medium">營運數字會在對應功能上線後出現在這裡</p>
        <p className="m-0 mt-1 text-[14px] text-subtle-foreground">
          目前是第一階段，只完成帳號、權限和功能開通的基礎。今日預約、待確認收款、本月營收這些數字，會在預約（第三階段）、訂單與收款（第二、四階段）完成後顯示真實資料。這裡不會先放假的數字。
        </p>
      </Panel>

      <Section title="已開通的功能">
        <Panel>
          {rows.length === 0 ? (
            <p className="m-0 px-5 py-4 text-subtle-foreground">目前沒有開通任何功能。</p>
          ) : (
            <ul className="m-0 p-0 list-none">
              {rows.map(({ m, e }) => {
                const expired = !!e!.expires_on && e!.expires_on < today;
                const canUse = ctx.permissions.has(`module.${m.key}`);
                return (
                  <li key={m.key} className="border-b border-border last:border-b-0">
                    <Link href={canUse ? `/app/${slug}/${m.key}` : "#"} className="flex items-center justify-between gap-3 px-5 md:px-6 min-h-14 py-3 hover:bg-muted/60">
                      <span className="flex flex-col">
                        <span className="font-medium">{m.name}</span>
                        <span className="text-[13px] text-muted-foreground">{canUse ? "第一階段為空殼頁面" : "你的角色沒有使用權限"}</span>
                      </span>
                      {expired ? <Status kind="warn">已到期 {formatDate(e!.expires_on)}</Status> : <Status kind="ok">到期 {formatDate(e!.expires_on)}</Status>}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="你的帳號">
        <Panel className="grid grid-cols-2">
          <div className="px-5 py-3.5 flex flex-col gap-1"><span className="text-[12px] text-muted-foreground">角色</span><span>{ctx.role.name}</span></div>
          <div className="px-5 py-3.5 flex flex-col gap-1 border-l border-border"><span className="text-[12px] text-muted-foreground">兩步驟驗證</span><span>{ctx.user.hasVerifiedFactor ? "已啟用" : "未啟用"}</span></div>
        </Panel>
      </Section>
    </>
  );
}
