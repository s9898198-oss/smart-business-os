import Link from "next/link";
import { Plus } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/pricing";
import { LinkPending } from "@/components/ui/link-pending";
import { cn } from "@/lib/cn";
import { createQuote } from "./actions";
import { ORDER_STATUS, QUOTE_STATUS, dueLabel, type Deliverable } from "./labels";
import { loadCaseSocial } from "@/lib/social/case-posts";
import { syncSocialOnOpen } from "@/lib/social/sync-on-open";
import { taipeiDay } from "@/lib/finance/month-detail";
import { InboxVolumeSection } from "@/components/inbox-volume";
import { loadInboxVolume } from "@/lib/inbox/volume";
import { customerWord } from "@/lib/industry/layout";

export default async function OrderPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ tab?: string; month?: string; todo?: string; period?: string | string[] }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "order");
  const w = customerWord(gate.ctx); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/order`;
  // 業主 12/13：點這頁上方「待收款案件」→ 標題就是待收款案件、下面直接列出來；處理完一筆按返回接著下一筆
  const todo = sp.todo === "unpaid" ? "unpaid" : null;
  const header = todo
    ? <div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "報價與案件" }} title="待收款案件" description="還沒收齊款的進行中案件（未收款、部分收款）。點一筆記收款，處理完按返回接著下一筆。" /></div>
    : <div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="報價與案件" description="談成了就按「新增成交案件」。準備期從簽約隔天起算，剩 7 天、剩 3 天、到期當天會提醒。"
        actions={gate.ok ? <Link href={`${base}/new`} className="inline-flex items-center gap-1 h-11 md:h-10 px-4 rounded-full bg-foreground text-on-foreground text-[14px] font-semibold whitespace-nowrap hover:bg-primary-hover state-transition focus-ring"><Plus size={16} strokeWidth={2.5} aria-hidden="true" />新增成交案件</Link> : undefined} /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const canMoney = ctx.permissions.has("revenue.manage");
  const today = todayTaipei();
  const thisMonth = today.slice(0, 7);
  // 業主 12/13：這頁不放經營數字（今日總覽有）；點今日總覽「每月案件」的某個月 → 這頁只看那個月簽的案件
  const pick = /^\d{4}-(0[1-9]|1[0-2])$/.test(sp.month ?? "") ? sp.month! : null;
  const supabase = await createClient();

  const [{ data: orders }, { data: quotes }, { data: customers }] = await Promise.all([
    supabase.from("orders").select("id, code, title, status, total, paid_total, due_on, signed_on, created_at, service_end_on, delivered_at, day_mode, holidays, prep_r7_on, prep_r3_on, started_on, customer_id, customers!orders_tenant_id_customer_id_fkey(name), order_deliverables(label, target_qty, scheduled_qty, done_qty)")
      .eq("tenant_id", ctx.tenant.id).order("due_on", { ascending: true, nullsFirst: false }).limit(300),
    supabase.from("quotes").select("id, code, title, status, total, created_at, customers!quotes_tenant_id_customer_id_fkey(name)").eq("tenant_id", ctx.tenant.id).order("created_at", { ascending: false }).limit(100),
    supabase.from("customers").select("id, name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("name").limit(500),
  ]);
  const open = (orders ?? []).filter((o) => o.status !== "cancelled" && !o.delivered_at);
  const closed = (orders ?? []).filter((o) => o.status === "cancelled" || o.delivered_at);
  // 進行中＝已開始營運；未進行＝還在準備期、還沒開始營運
  const running = open.filter((o) => o.started_on);
  const notStarted = open.filter((o) => !o.started_on);
  // 沒指定分頁時看進行中；一件都沒有、但有準備中的案件（例：剛新增的），就直接看未進行，不讓人以為案件不見了
  const tab = ["quotes", "closed", "prep", "cases"].find((k) => k === sp.tab) ?? (!running.length && notStarted.length ? "prep" : "cases");
  const left = new Map<string, number | null>();
  await Promise.all(open.filter((o) => o.due_on).map(async (o) => {
    const { data } = await supabase.rpc("prep_days_left", { p_due: o.due_on, p_mode: o.day_mode, p_holidays: o.holidays ?? [] });
    left.set(o.id, data as number | null);
  }));
  // 社群發布狀況（綁了社群帳號的案件才有；沒有社群權限時讀不到，自然不顯示）
  const signedMonth = (o: { signed_on: string | null; created_at: string }) => (o.signed_on ?? taipeiDay(o.created_at)).slice(0, 7);
  // 業主 12/13：「待處理」跟「每月案件」互換到這頁；待處理後來換成「訊息統計」（FB／IG／總數，下面有待收款、待回覆、待追蹤連結）
  const volume = todo ? null : await loadInboxVolume(supabase, ctx, sp.period);
  // 切換統計期間時保留目前的分頁和月份
  const orderQuery = Object.fromEntries(Object.entries({ tab: sp.tab, month: sp.month }).filter(([, v]) => typeof v === "string" && v)) as Record<string, string>;
  const picked = pick ? (orders ?? []).filter((o) => o.status !== "cancelled" && signedMonth(o) === pick).sort((a, b) => (a.signed_on ?? "").localeCompare(b.signed_on ?? "")) : [];
  const monthName = (m: string) => (m.slice(0, 4) === thisMonth.slice(0, 4) ? `${Number(m.slice(5))} 月` : `${m.slice(0, 4)} 年 ${Number(m.slice(5))} 月`);
  const unpaid = open.filter((o) => o.status === "pending" || o.status === "partial");
  const listed = todo ? unpaid : pick ? picked : tab === "quotes" ? [] : tab === "closed" ? closed : tab === "prep" ? notStarted : running;
  const social = await loadCaseSocial(supabase, ctx.tenant.id, listed.map((o) => ({ id: o.id, service_end_on: o.service_end_on, due_on: o.due_on, deliverables: (o.order_deliverables ?? []) as Deliverable[] })));
  // 有社群行銷的話，開這頁也在背景更新發布結果（距離上次超過 10 分鐘才跑）
  const canSocial = ctx.activeModules.has("social") && ctx.permissions.has("module.social");
  if (canSocial) syncSocialOnOpen(ctx.tenant);
  // 有圖文／影音要交付、還沒對應社群帳號的進行中案件：發布了也不會算進來，要提醒
  const unlinked = (o: (typeof listed)[number]) => canSocial && o.status !== "cancelled" && !o.delivered_at && !social.has(o.id)
    && ((o.order_deliverables ?? []) as Deliverable[]).some((d) => /影音|影片|video|reel|圖文|貼文|post/i.test(d.label));
  const stages = open.map((o) => dueLabel(left.get(o.id), o.due_on, o, today).stage);
  const count = (k: string) => stages.filter((x) => x === k).length;
  const overdue = count("overdue"), dueToday = count("today"), r3 = count("r3"), r7 = count("r7");
  const tabLink = (key: string, label: string, n: number) => (
    <Link href={`${base}?tab=${key}`} className={cn("inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border text-[13px]", !pick && tab === key ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>
      {label}<span className="tabular-nums opacity-70">{n}</span><LinkPending />
    </Link>
  );

  const listPanel = (
        <Panel>
          {listed.length === 0 ? (
            todo ? <EmptyState title="沒有待收款的案件" body="進行中的案件都收齊款了。" />
              : pick ? <EmptyState title={`${monthName(pick)}沒有新簽的案件`} body="這裡看的是簽約日；取消的案件不算。" />
              : <EmptyState title={tab === "cases" ? "目前沒有進行中的案件" : tab === "prep" ? "目前沒有準備中的案件" : "還沒有結案的案件"} body={"談成的案件按上方「新增成交案件」，或報價成交後會自動出現在這裡。"} />
          ) : (
            <ul className="m-0 p-0 list-none">
              {listed.map((o) => {
                const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null;
                const st = ORDER_STATUS[o.status];
                const due = dueLabel(left.get(o.id), o.due_on, o, today);
                return (
                  <li key={o.id} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/${o.id}`} className="grid gap-1.5 px-5 md:px-6 py-3.5 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                      <span className="flex flex-col gap-0.5 min-w-0">
                        <span className="font-medium">{o.title || o.code}<span className="text-muted-foreground font-normal">・{c?.name}</span></span>
                        {/* 業主 12/13：這一行只放短影音發了幾篇、圖文發了幾篇、幾號合作截止 */}
                        <span className="text-[13px] text-muted-foreground">
                          {[...((o.order_deliverables ?? []) as Deliverable[]).map((d) => `${d.label} 已發 ${d.done_qty}／${d.target_qty}`), o.service_end_on ? `${formatDate(o.service_end_on)} 合作截止` : ""].filter(Boolean).join("・") || o.code}
                        </span>
                        {unlinked(o) ? <span><Status kind="warn">還沒對應社群帳號，發布了也不會算進來</Status></span> : null}
                        {social.get(o.id)?.alert.beyond || social.get(o.id)?.alert.failed || social.get(o.id)?.alert.missing ? (
                          <span className="flex flex-wrap gap-x-3 gap-y-0.5">
                            {social.get(o.id)!.alert.beyond ? <Status kind="danger">{social.get(o.id)!.alert.beyond} 篇排到合作截止之後</Status> : null}
                            {social.get(o.id)!.alert.missing ? <Status kind="warn">{social.get(o.id)!.alert.missing} 篇貼文待核對{social.get(o.id)!.alert.shortfall ? `，還差 ${social.get(o.id)!.alert.shortfall} 篇` : ""}</Status> : null}
                            {social.get(o.id)!.alert.failed ? <Status kind="danger">{social.get(o.id)!.alert.failed} 篇發布失敗</Status> : null}
                          </span>
                        ) : null}
                      </span>
                      <span className="flex flex-wrap items-center gap-x-4 gap-y-1 md:justify-end">
                        {o.delivered_at ? <Status kind="ok">已結案</Status> : o.status === "cancelled" ? null : <Status kind={due.tone}>{due.text}</Status>}
                        <Status kind={st.tone}>{st.label}</Status>
                        <span className="tabular-nums font-semibold">{formatMoney(o.total)}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
  );
  if (todo) {
    return (
      <>
        {header}
        <div className="px-5 md:px-0 flex items-baseline justify-between gap-3">
          <h2 className="m-0 text-[14px] font-semibold">{unpaid.length} 件・還差 {formatMoney(unpaid.reduce((x, o) => x + Number(o.total) - Number(o.paid_total), 0))}</h2>
          <Link href={base} className="text-[12px] text-muted-foreground underline underline-offset-4">看全部案件</Link>
        </div>
        {listPanel}
      </>
    );
  }

  return (
    <>
      {header}
      {/* 業主 12/13：「待處理」跟「每月案件」互換位置 → 這頁放待處理（現在是訊息統計），每月案件移到今日總覽 */}
      {volume ? (
        <InboxVolumeSection volume={volume} slug={slug} canOrders orderQuery={orderQuery} />
      ) : (
        // 沒有客戶權限、只有案件權限的人看不到訊息統計，仍保留待收款提醒
        <Section title="待處理">
          <StatStrip stats={[{ label: "待收款案件", value: `${unpaid.length} 件`, note: unpaid.length ? "還沒收齊款" : "都收齊了", href: `${base}?todo=unpaid`, tone: unpaid.length ? "warn" : undefined }]} />
        </Section>
      )}
      {overdue || dueToday || r3 || r7 ? (
        <div className="px-5 md:px-0 flex flex-wrap gap-3 text-[14px]">
          {overdue ? <Status kind="danger">{overdue} 件準備期逾期</Status> : null}
          {dueToday ? <Status kind="danger">{dueToday} 件今天到期</Status> : null}
          {r3 ? <Status kind="danger">{r3} 件剩 3 天內</Status> : null}
          {r7 ? <Status kind="warn">{r7} 件剩 7 天內</Status> : null}
        </div>
      ) : null}

      <div className="flex flex-wrap gap-2 px-5 md:px-0">
        {tabLink("cases", "進行中案件", running.length)}
        {tabLink("prep", "未進行案件", notStarted.length)}
        {tabLink("quotes", "報價", (quotes ?? []).filter((q) => q.status === "draft" || q.status === "sent").length)}
        {tabLink("closed", "已結案／取消", closed.length)}
      </div>

      {pick ? (
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-5 md:px-0">
          <h2 className="m-0 text-[14px] font-semibold">{monthName(pick)}簽約的案件・{picked.length} 件{picked.length ? `・合計 ${formatMoney(picked.reduce((a, o) => a + Number(o.total), 0))}` : ""}</h2>
          <span className="flex gap-3 text-[12px] text-muted-foreground">
            {canMoney ? <Link href={`${base}/numbers?month=${pick}`} className="underline underline-offset-4">看 {monthName(pick)}經營數字</Link> : null}
            <Link href={base} className="underline underline-offset-4">回到全部案件</Link>
          </span>
        </div>
      ) : null}

      {pick || tab !== "quotes" ? (
        listPanel
      ) : (
        <Panel>
          {(quotes ?? []).length === 0 ? <EmptyState title="還沒有報價" body={`從下方選${w}建立第一張報價。`} /> : (
            <ul className="m-0 p-0 list-none">
              {(quotes ?? []).map((q) => {
                const c = (Array.isArray(q.customers) ? q.customers[0] : q.customers) as { name: string } | null;
                const st = QUOTE_STATUS[q.status];
                return (
                  <li key={q.id} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/quotes/${q.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 md:px-6 py-3.5 hover:bg-hover">
                      <span className="flex flex-col min-w-0"><span className="font-medium">{q.title || q.code}<span className="text-muted-foreground font-normal">・{c?.name}</span></span><span className="text-[13px] text-muted-foreground font-mono">{q.code}</span></span>
                      <span className="flex items-center gap-4"><Status kind={st.tone}>{st.label}</Status><span className="tabular-nums font-semibold">{formatMoney(q.total)}</span></span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}

      <Section title="新增報價">
        <Panel className="px-5 md:px-6 py-5">
          {(customers ?? []).length ? (
            <ActionForm action={createQuote} hidden={{ slug }} submit="建立報價" inline>
              <L label={w} className="md:w-56"><Select name="customerId" required defaultValue="">{[<option key="" value="" disabled>選擇{w}</option>, ...(customers ?? []).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)]}</Select></L>
              <L label="報價名稱" className="md:w-64"><Input name="title" maxLength={80} placeholder="品牌短影音方案" /></L>
              <L label="來源" className="md:w-36">
                <Select name="source" defaultValue="manual"><option value="manual">一般</option><option value="line">LINE</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="website">網站</option><option value="referral">介紹</option></Select>
              </L>
            </ActionForm>
          ) : <p className="m-0 text-[14px] text-subtle-foreground">要先有{w}才能報價。<Link href={`/app/${slug}/crm`} className="underline underline-offset-4">到「{w}」新增</Link></p>}
        </Panel>
      </Section>
    </>
  );
}
