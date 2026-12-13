import Link from "next/link";
import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { ArrowUpRight } from "lucide-react";
import { PageHeader, Panel, Section, Status, StatStrip, formatDate, todayTaipei } from "@/components/ui/misc";
import { NavIcon } from "@/components/shell";
import { cn } from "@/lib/cn";
import { createClient } from "@/lib/supabase/server";
import { InboxVolumeSection } from "@/components/inbox-volume";
import { loadInboxVolume } from "@/lib/inbox/volume";
import { MonthlyNumbers, type Pnl } from "./order/monthly-numbers";
import { shiftMonth } from "@/lib/finance/month-detail";

/** 台北日期字串加天數（YYYY-MM-DD） */
function addDays(ymd: string, days: number) {
  const d = new Date(ymd + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export const metadata = { title: "今日總覽" };

export default async function TenantHome({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  const [{ slug }, { period }] = await Promise.all([params, searchParams]);
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const today = todayTaipei();
  const dateLabel = new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "long", day: "numeric", weekday: "short" }).format(new Date());
  const rows = ctx.modules
    .map((m) => ({ m, e: ctx.entitlements.find((x) => x.module_key === m.key) }))
    .filter(({ e }) => e && e.status !== "suspended");

  const soon = addDays(today, 30);
  const expiredCount = rows.filter(({ e }) => e!.expires_on && e!.expires_on < today).length;
  const soonCount = rows.filter(({ e }) => e!.expires_on && e!.expires_on >= today && e!.expires_on <= soon).length;

  // 本月經營數字（業主 12/13：要出現在今日總覽）：有開「報價與案件」、而且有看營收權限的人才看得到
  const month = today.slice(0, 7);
  const prevMonth = shiftMonth(month, -1);
  const canMoney = ctx.activeModules.has("order") && ctx.permissions.has("module.order") && ctx.permissions.has("revenue.manage");
  const db = await createClient();
  const canOrders = ctx.activeModules.has("order") && ctx.permissions.has("module.order");
  const [pnlResult, volume] = await Promise.all([
    canMoney ? db.rpc("monthly_pnl", { p_tenant: ctx.tenant.id, p_month: `${month}-01` }) : null,
    loadInboxVolume(db, ctx, period),
  ]);
  const pnl = (pnlResult?.data as Pnl[] | null)?.[0] ?? null;
  // 只有案件權限、沒有客戶權限的使用者仍保留原本的待收款提醒。
  const unpaid = !volume && canOrders
    ? await db.from("orders").select("id", { count: "exact", head: true })
      .eq("tenant_id", ctx.tenant.id).in("status", ["pending", "partial"]).is("delivered_at", null)
    : null;

  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={`${dateLabel}・${ctx.tenant.industryName}`} title="今日總覽" /></div>

      {pnl ? (
        <Section title={`${Number(month.slice(5))} 月經營數字`} aside={<span className="flex gap-3"><Link href={`/app/${slug}/order/numbers`} className="underline underline-offset-4">看明細與算法</Link><Link href={`/app/${slug}/order/numbers?month=${prevMonth}`} className="underline underline-offset-4">上個月</Link></span>}>
          {/* 業主 12/13：每一格都能點進去看細項、看怎麼算的 */}
          <MonthlyNumbers p={pnl} href={`/app/${slug}/order/numbers`} />
        </Section>
      ) : null}

      {volume ? (
        <InboxVolumeSection volume={volume} slug={slug} canOrders={canOrders} />
      ) : unpaid ? (
        <Section title="待處理">
          <StatStrip stats={[{
            label: "待收款案件", value: unpaid.count === null ? "—" : `${unpaid.count} 件`,
            note: unpaid.count === null ? "讀取失敗" : unpaid.count ? "還沒收齊款" : "都收齊了",
            href: `/app/${slug}/order?todo=unpaid`, tone: unpaid.count ? "warn" : undefined,
          }]} />
        </Section>
      ) : null}

      <StatStrip stats={[
        { label: "已開通功能", value: rows.length - expiredCount },
        { label: "30 天內到期", value: soonCount, tone: "warn", note: soonCount ? "記得續約" : "目前沒有" },
        { label: "已到期", value: expiredCount, tone: "danger", note: expiredCount ? "請聯絡我們續約" : "目前沒有" },
      ]} />

      {!pnl ? (
        <Panel className="px-5 py-4 md:px-6 flex gap-3">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
          <div>
            <p className="m-0 font-medium">營運數字會在對應功能上線後出現在這裡</p>
            <p className="m-0 mt-1 text-[14px] text-subtle-foreground">
              目前是第一階段，只完成帳號、權限和功能開通的基礎。今日預約、待確認收款、本月營收這些數字，會在預約（第三階段）、訂單與收款（第二、四階段）完成後顯示真實資料。這裡不會先放假的數字。
            </p>
          </div>
        </Panel>
      ) : null}

      <Section title="已開通的功能" aside={rows.length ? `${rows.length} 項` : undefined}>
        {rows.length === 0 ? (
          <Panel><p className="m-0 px-5 py-4 text-subtle-foreground">目前沒有開通任何功能。</p></Panel>
        ) : (
          <ul className="m-0 p-0 list-none flex flex-col md:grid md:grid-cols-3 md:gap-3 bg-surface md:bg-transparent border-y border-hairline md:border-0">
            {rows.map(({ m, e }) => {
              const expired = !!e!.expires_on && e!.expires_on < today;
              const canUse = ctx.permissions.has(`module.${m.key}`);
              return (
                <li key={m.key} className="bg-surface border-b border-hairline last:border-b-0 md:border md:border-border md:last:border-b md:rounded-[20px] overflow-clip">
                  <Link
                    href={canUse ? `/app/${slug}/${m.key}` : "#"}
                    aria-disabled={!canUse || undefined}
                    className={cn("group flex md:flex-col gap-3 md:gap-6 px-5 py-4 md:p-5 h-full state-transition focus-ring", canUse ? "hover:bg-hover" : "cursor-default")}
                  >
                    <span className="flex items-start justify-between md:w-full">
                      <span className="size-10 rounded-full bg-muted flex items-center justify-center text-foreground bg-surface">
                        <NavIcon name={m.key} size={18} />
                      </span>
                      {canUse ? <ArrowUpRight size={16} className="hidden md:block text-muted-foreground group-hover:text-foreground state-transition" aria-hidden="true" /> : null}
                    </span>
                    <span className="flex flex-col gap-1 min-w-0 flex-1">
                      <span className="font-medium">{m.name}</span>
                      <span className="text-[13px] text-muted-foreground">{canUse ? "點進去使用" : "你的角色沒有使用權限"}</span>
                      <span className="mt-1">{expired ? <Status kind="warn">已到期 {formatDate(e!.expires_on)}</Status> : <Status kind="muted">到期 {formatDate(e!.expires_on)}</Status>}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title="你的帳號">
        <Panel className="grid grid-cols-2">
          <div className="px-5 py-3.5 flex flex-col gap-1"><span className="text-[12px] text-muted-foreground">角色</span><span className="font-medium">{ctx.role.name}</span></div>
          <div className="px-5 py-3.5 flex flex-col gap-1 border-l border-border"><span className="text-[12px] text-muted-foreground">兩步驟驗證</span>{ctx.user.hasVerifiedFactor ? <Status kind="ok">已啟用</Status> : <Status kind="muted">未啟用</Status>}</div>
        </Panel>
      </Section>
    </>
  );
}
