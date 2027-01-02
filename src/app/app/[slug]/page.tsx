import Link from "next/link";
import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { ArrowUpRight, Plus } from "lucide-react";
import { PageHeader, Panel, Section, Status, StatStrip, formatDate, todayTaipei } from "@/components/ui/misc";
import { NavIcon } from "@/components/shell";
import { cn } from "@/lib/cn";
import { createClient } from "@/lib/supabase/server";
import { InboxVolumeSection } from "@/components/inbox-volume";
import { loadInboxVolume } from "@/lib/inbox/volume";
import { MonthlyNumbers, type Pnl } from "./order/monthly-numbers";
import { casesByMonth, shiftMonth } from "@/lib/finance/month-detail";
import { formatMoney } from "@/lib/pricing";
import { bookingRole, homeLabel } from "@/lib/booking";
import { resolveRoleLayout } from "@/lib/industry/layout";
import { getPreference } from "@/lib/preferences";
import { BeautyHome } from "./beauty-home";
import { isSoloShop, myStaffIds } from "./booking/data";
import { switchHomeView } from "./preferences";
import { translator } from "@/lib/i18n";
import { getLang } from "@/lib/i18n/server";

export const metadata = { title: "今日總覽" };

export default async function TenantHome({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ period?: string | string[]; expense?: string; expected?: string }>;
}) {
  const [{ slug }, { period, expense, expected }] = await Promise.all([params, searchParams]);
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const lang = await getLang();
  const t = translator(lang);
  const today = todayTaipei();
  const dateLabel = new Intl.DateTimeFormat(lang === "en" ? "en-US" : "zh-TW", { timeZone: "Asia/Taipei", month: "long", day: "numeric", weekday: "short" }).format(new Date());
  const rows = ctx.modules
    .map((m) => ({ m, e: ctx.entitlements.find((x) => x.module_key === m.key) }))
    .filter(({ e }) => e && e.status !== "suspended");

  // 本月經營數字（業主 12/13：要出現在今日總覽）：有開「報價與案件」、而且有看營收權限的人才看得到
  const month = today.slice(0, 7);
  const prevMonth = shiftMonth(month, -1);
  const canMoney = ctx.activeModules.has("order") && ctx.permissions.has("module.order") && ctx.permissions.has("revenue.manage");
  const db = await createClient();
  const canOrders = ctx.activeModules.has("order") && ctx.permissions.has("module.order");
  // 業主 12/13：「每月案件」跟「待處理」互換位置 → 今日總覽放每月案件；
  // 待處理後來換成「訊息統計」，跟著待處理放在「報價與案件」頁。沒開報價與案件的人看不到那頁，訊息統計就留在這裡。
  const [pnlResult, signedRes, volume] = await Promise.all([
    canMoney ? db.rpc("monthly_pnl", { p_tenant: ctx.tenant.id, p_month: `${month}-01` }) : null,
    canOrders ? db.from("orders").select("status, signed_on, created_at, total").eq("tenant_id", ctx.tenant.id).limit(5000) : null,
    canOrders ? null : loadInboxVolume(db, ctx, period),
  ]);
  const pnl = (pnlResult?.data as Pnl[] | null)?.[0] ?? null;
  const allMonths = canOrders ? casesByMonth(signedRes?.data ?? [], month, 36) : [];
  const months = allMonths.slice(0, 6), older = allMonths.slice(6).filter((m) => m.count > 0);
  const monthName = (m: string) => (m.slice(0, 4) === month.slice(0, 4) ? `${Number(m.slice(5))} 月` : `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`);
  const orderBase = `/app/${slug}/order`;
  const addExpenseHref = `${orderBase}/expenses/new`;
  const addCaseHref = `${orderBase}/new`;
  const pill = "items-center justify-center gap-1 rounded-full font-semibold whitespace-nowrap state-transition focus-ring";
  const addCaseClass = cn(pill, "bg-foreground text-on-foreground hover:bg-primary-hover");
  const addExpenseClass = cn(pill, "border border-border bg-surface text-foreground hover:bg-hover");
  // 從「＋新增支出」記錄完回來：告訴他記好了；記到別的月份（補記上個月）就說這筆不算在本月數字裡
  const savedMonth = typeof expense === "string" && /^\d{4}-\d{2}$/.test(expense) ? expense : null;
  const savedNote = !savedMonth ? null : expected ? "已記成預計扣款。預計扣款不算進當月費用，扣款後到公司費用按「已扣款」才會算進來。" : savedMonth === month ? "已記錄這筆支出，下面是更新後的本月數字。" : `已記錄，這筆記在 ${monthName(savedMonth)}，不算在本月數字裡。`;

  // 有角色版面的商家（產業設定檔 home，目前是美業，而且這個人能用預約）：首頁換成角色預設畫面，其他產業完全不變
  const layout = resolveRoleLayout(ctx);
  const beauty = !!layout;
  const solo = layout ? await isSoloShop(ctx.tenant.id) : false;
  const beautyRole = layout ? bookingRole(ctx) : null;
  // 「切換成我的工作」：老闆、店長自己也接客（帳號綁定服務人員）、而且不是一人工作室時才有；選擇記在帳號上
  const canSwitch = !!layout && beautyRole !== "staff" && !solo && (await myStaffIds(ctx.tenant.id)).length > 0;
  const mine = canSwitch && (await getPreference(ctx, "home_view")) === "mine";

  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={`${dateLabel}・${t(ctx.tenant.industryName)}`} title={mine ? "我的今日" : beautyRole ? homeLabel(beautyRole, solo) : t("今日總覽")} /></div>
      {canSwitch ? <HomeViewSwitch slug={slug} mine={mine} shopLabel={homeLabel(beautyRole!, solo)} /> : null}
      {layout ? <BeautyHome ctx={ctx} slug={slug} solo={solo} layout={layout} mine={mine} /> : null}

      {pnl ? (
        <Section title={`${Number(month.slice(5))} 月經營數字`} aside={
          <span className="flex items-center gap-3 whitespace-nowrap">
            <Link href={`/app/${slug}/order/numbers`} className="underline underline-offset-4">看明細與算法</Link>
            <Link href={`/app/${slug}/order/numbers?month=${prevMonth}`} className="underline underline-offset-4">上個月</Link>
            <Link href={addExpenseHref} className={cn(addExpenseClass, "hidden md:inline-flex h-8 px-3 text-[13px]")}>
              <Plus size={14} strokeWidth={2.5} aria-hidden="true" />新增支出
            </Link>
            <Link href={addCaseHref} className={cn(addCaseClass, "hidden md:inline-flex h-8 px-3 text-[13px]")}>
              <Plus size={14} strokeWidth={2.5} aria-hidden="true" />新增成交案件
            </Link>
          </span>
        }>
          {/* 業主 12/13：記一筆廣告費不用再繞到公司費用往下滑，點這裡直接填表，記錄後回到這裡。手機上單獨一整行，好按也不會擠到標題。
              業主 12/24：找不到哪裡新增成交的案件 → 跟新增支出並排，成交案件是主要按鈕 */}
          <div className="px-5 md:hidden grid grid-cols-2 gap-2">
            <Link href={addCaseHref} className={cn(addCaseClass, "flex h-11 text-[15px]")}>
              <Plus size={16} strokeWidth={2.5} aria-hidden="true" />新增成交案件
            </Link>
            <Link href={addExpenseHref} className={cn(addExpenseClass, "flex h-11 text-[15px]")}>
              <Plus size={16} strokeWidth={2.5} aria-hidden="true" />新增支出
            </Link>
          </div>
          {savedNote ? <p role="status" className="m-0 px-5 md:px-0 text-[13px] text-ok">{savedNote}</p> : null}
          {/* 業主 12/13：每一格都能點進去看細項、看怎麼算的 */}
          <MonthlyNumbers p={pnl} href={`/app/${slug}/order/numbers`} />
        </Section>
      ) : null}

      {/* 業主 12/13：先看本月經營數字，每月案件放在數字正下方（跟待處理互換位置）；點某個月 → 報價與案件只看那個月簽的案件 */}
      {canOrders ? (
        <Section title="每月案件" aside={canMoney ? <span className="flex gap-3"><Link href={`${orderBase}/expenses`} className="underline underline-offset-4">公司費用</Link><Link href={`${orderBase}/shares`} className="underline underline-offset-4">分潤報表</Link></span> : "依簽約日"}>
          {/* 看不到經營數字的人（沒有營收權限）上面沒有按鈕，入口放這裡 */}
          {pnl ? null : (
            <div className="px-5 md:px-0">
              <Link href={addCaseHref} className={cn(addCaseClass, "flex md:inline-flex h-11 md:h-10 px-4 text-[15px] md:text-[14px]")}>
                <Plus size={16} strokeWidth={2.5} aria-hidden="true" />新增成交案件
              </Link>
            </div>
          )}
          <StatStrip stats={months.map((m) => ({
            label: monthName(m.month), value: `${m.count} 件`, note: m.count ? `簽約 ${formatMoney(m.total)}` : "沒有新簽",
            href: `${orderBase}?month=${m.month}`,
          }))} />
          {older.length ? (
            <p className="m-0 px-5 md:px-0 text-[13px] text-muted-foreground">更早：{older.map((m, i) => (
              <span key={m.month}>{i ? "・" : ""}<Link href={`${orderBase}?month=${m.month}`} className="underline underline-offset-4">{monthName(m.month)}（{m.count} 件）</Link></span>
            ))}</p>
          ) : null}
        </Section>
      ) : volume ? (
        <InboxVolumeSection volume={volume} slug={slug} canOrders={false} lang={lang} />
      ) : null}

      {/* 業主 12/13：「已開通功能／30 天內到期／已到期」那排數字目前不需要，拿掉；每個功能卡片上仍看得到到期日 */}

      {!pnl && !beauty ? (
        <Panel className="px-5 py-4 md:px-6 flex gap-3">
          <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-muted-foreground" aria-hidden="true" />
          <div>
            <p className="m-0 font-medium">{t("營運數字會在對應功能上線後出現在這裡")}</p>
            <p className="m-0 mt-1 text-[14px] text-subtle-foreground">
              {t("目前是第一階段，只完成帳號、權限和功能開通的基礎。今日預約、待確認收款、本月營收這些數字，會在預約（第三階段）、訂單與收款（第二、四階段）完成後顯示真實資料。這裡不會先放假的數字。")}
            </p>
          </div>
        </Panel>
      ) : null}

      <Section title={t("已開通的功能")} aside={rows.length ? t("{n} 項", { n: rows.length }) : undefined}>
        {rows.length === 0 ? (
          <Panel><p className="m-0 px-5 py-4 text-subtle-foreground">{t("目前沒有開通任何功能。")}</p></Panel>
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
                      <span className="font-medium">{t(m.name)}</span>
                      <span className="text-[13px] text-muted-foreground">{t(canUse ? "點進去使用" : "你的角色沒有使用權限")}</span>
                      <span className="mt-1">{expired ? <Status kind="warn">{t("已到期")} {t(formatDate(e!.expires_on))}</Status> : <Status kind="muted">{t("到期")} {t(formatDate(e!.expires_on))}</Status>}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      <Section title={t("你的帳號")}>
        <Panel className="grid grid-cols-2">
          <div className="px-5 py-3.5 flex flex-col gap-1"><span className="text-[12px] text-muted-foreground">{t("角色")}</span><span className="font-medium">{t(ctx.role.name)}</span></div>
          <div className="px-5 py-3.5 flex flex-col gap-1 border-l border-border"><span className="text-[12px] text-muted-foreground">{t("兩步驟驗證")}</span>{ctx.user.hasVerifiedFactor ? <Status kind="ok">{t("已啟用")}</Status> : <Status kind="muted">{t("未啟用")}</Status>}</div>
        </Panel>
      </Section>
    </>
  );
}

/** 首頁「全店／我的工作」切換：送出表單存到帳號上，換裝置也記得 */
function HomeViewSwitch({ slug, mine, shopLabel }: { slug: string; mine: boolean; shopLabel: string }) {
  const item = (v: "shop" | "mine", label: string) => {
    const on = mine === (v === "mine");
    return (
      <button name="view" value={v} aria-pressed={on}
        className={cn("inline-flex items-center h-9 md:h-8 px-3.5 rounded-full text-[13px] font-medium state-transition focus-ring",
          on ? "bg-foreground text-on-foreground" : "text-subtle-foreground hover:bg-hover")}>{label}</button>
    );
  };
  return (
    <form action={switchHomeView} className="px-5 md:px-0 flex items-center gap-2">
      <input type="hidden" name="slug" value={slug} />
      <div role="group" aria-label="首頁顯示" className="inline-flex gap-1 p-1 rounded-full border border-border bg-surface">
        {item("shop", shopLabel)}{item("mine", "我的工作")}
      </div>
    </form>
  );
}
