import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { ActionForm } from "@/components/ui/action-form";
import { LinkPending } from "@/components/ui/link-pending";
import { cn } from "@/lib/cn";
import { setTaskStatus } from "./actions";
import { dueLabel } from "../order/labels";
import { translator } from "@/lib/i18n";
import { getLang } from "@/lib/i18n/server";
import { customerWord } from "@/lib/industry/layout";

export default async function CrmPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; stage?: string; archived?: string; todo?: string; from?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "crm");
  const tr = translator(await getLang());
  const w = tr(customerWord(gate.ctx)); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/crm`;
  // 業主 12/13：點待處理「今天要追蹤」→ 只列出要追蹤的客人，返回回到原本那頁（報價與案件或今日總覽）
  const todo = sp.todo === "followup";
  const header = todo ? (
    <div className="px-5 md:px-0">
      <PageHeader back={sp.from === "order" ? { href: `/app/${slug}/order`, label: "報價與案件" } : { href: `/app/${slug}`, label: "今日總覽" }} title="今天要追蹤" description="今天到期和已經逾期的追蹤。點客人名字看他的資料，處理完按「完成」或返回接著下一位。" />
    </div>
  ) : (
    <div className="px-5 md:px-0">
      <PageHeader eyebrow={gate.ctx.tenant.name} title={w} description={tr("一位客人可以綁多個管道；暱稱一樣也不會被自動合併。")}
        actions={gate.ok ? (
          <span className="flex flex-wrap gap-2">
            <Link href={`${base}/new`} className="md:hidden inline-flex items-center h-11 px-4 rounded-[12px] bg-foreground text-on-foreground text-[14px] font-semibold">{tr("新增{w}", { w })}<LinkPending /></Link>
            <Link href={`${base}/inbox`} className="md:hidden inline-flex items-center h-11 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">{tr("粉專訊息")}<LinkPending /></Link>
          </span>
        ) : undefined} />
    </div>
  );
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={tr(gate.title)} body={tr(gate.body)} /></Panel></>);
  const { ctx } = gate;
  const supabase = await createClient();
  await supabase.rpc("ensure_default_stages", { p_tenant: ctx.tenant.id });

  const today = todayTaipei();
  const q = (sp.q ?? "").trim().slice(0, 60);
  let query = supabase.from("customers").select("id, name, company, phone, source, stage_id, status, updated_at").eq("tenant_id", ctx.tenant.id)
    .eq("status", sp.archived === "1" ? "archived" : "active").order("updated_at", { ascending: false }).limit(200);
  if (sp.stage) query = query.eq("stage_id", sp.stage);
  if (q) {
    const like = `%${q.replace(/[\\%_,()]/g, " ")}%`;
    query = query.or(`name.ilike.${like},company.ilike.${like},phone.ilike.${like},email.ilike.${like}`);
  }
  const [{ data: customers }, { data: stages }, { data: allActive }, { data: tasks }] = await Promise.all([
    query,
    supabase.from("sales_stages").select("id, name, outcome, sort_order").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order"),
    supabase.from("customers").select("stage_id").eq("tenant_id", ctx.tenant.id).eq("status", "active"),
    supabase.from("follow_up_tasks").select("id, title, due_on, channel, customer_id, customers!follow_up_tasks_tenant_id_customer_id_fkey(name)")
      .eq("tenant_id", ctx.tenant.id).eq("status", "open").lte("due_on", today).order("due_on").limit(30),
  ]);
  // 每位客戶的案件狀態：最新一個進行中的案件 → 準備期／已開始營運；都結案 → 已結案；沒案件但有報價 → 報價中；都沒有才顯示銷售階段
  const ids = (customers ?? []).map((c) => c.id);
  const [{ data: custOrders }, { data: custQuotes }] = ids.length ? await Promise.all([
    supabase.from("orders").select("id, customer_id, status, due_on, signed_on, created_at, delivered_at, day_mode, holidays, prep_r7_on, prep_r3_on, started_on")
      .eq("tenant_id", ctx.tenant.id).in("customer_id", ids).order("created_at", { ascending: false }).limit(1000),
    supabase.from("quotes").select("customer_id, status, created_at").eq("tenant_id", ctx.tenant.id).in("customer_id", ids)
      .in("status", ["draft", "sent"]).order("created_at", { ascending: false }).limit(1000),
  ]) : [{ data: [] }, { data: [] }];
  type O = NonNullable<typeof custOrders>[number];
  const latestOpen = new Map<string, O>();
  const hasClosed = new Set<string>();
  for (const o of custOrders ?? []) {
    if (!o.customer_id) continue;
    if (o.status === "cancelled" || o.delivered_at) { hasClosed.add(o.customer_id); continue; }
    if (!latestOpen.has(o.customer_id)) latestOpen.set(o.customer_id, o);
  }
  const latestQuote = new Map<string, string>();
  for (const qt of custQuotes ?? []) if (qt.customer_id && !latestQuote.has(qt.customer_id)) latestQuote.set(qt.customer_id, qt.created_at);
  const leftDays = new Map<string, number | null>();
  await Promise.all([...latestOpen.values()].filter((o) => o.due_on && !o.started_on).map(async (o) => {
    const { data } = await supabase.rpc("prep_days_left", { p_due: o.due_on, p_mode: o.day_mode, p_holidays: o.holidays ?? [] });
    leftDays.set(o.id, data as number | null);
  }));
  const caseStatus = (customerId: string): { text: string; tone: "ok" | "warn" | "danger" | "muted" | "ink" } | null => {
    const o = latestOpen.get(customerId);
    if (o) { const d = dueLabel(leftDays.get(o.id), o.due_on, o, today); return { text: d.text, tone: d.tone }; }
    if (hasClosed.has(customerId)) return { text: "已結案", tone: "muted" };
    const qAt = latestQuote.get(customerId);
    if (qAt) return { text: `報價中（${formatDate(new Date(new Date(qAt).getTime() + 8 * 3600_000).toISOString().slice(0, 10))}）`, tone: "ink" };
    return null;
  };
  const counts = new Map<string, number>();
  for (const c of allActive ?? []) counts.set(c.stage_id ?? "", (counts.get(c.stage_id ?? "") ?? 0) + 1);
  const stageName = new Map((stages ?? []).map((s) => [s.id, s.name]));
  const chip = (href: string, label: string, n: number | undefined, on: boolean) => (
    <Link key={href} href={href} className={cn("inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border text-[13px] whitespace-nowrap", on ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>
      {label}<span className={cn("tabular-nums", on ? "opacity-70" : "text-muted-foreground")}>{n ?? 0}</span><LinkPending />
    </Link>
  );

  const followups = (
    <>
      {(tasks ?? []).length || todo ? (
        <Section title="今天要追蹤" aside={`${(tasks ?? []).length} 件（含逾期）`}>
          <Panel>
            {!(tasks ?? []).length ? <p className="m-0 px-5 md:px-6 py-4 text-[14px] text-muted-foreground">今天沒有要追蹤的客人。</p> : null}
            <ul className="m-0 p-0 list-none">
              {(tasks ?? []).map((t) => {
                const c = (Array.isArray(t.customers) ? t.customers[0] : t.customers) as { name: string } | null;
                return (
                  <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                    <Link href={`${base}/${t.customer_id}`} className="flex flex-col min-w-0 hover:underline underline-offset-4">
                      <span className="font-medium">{t.title}</span>
                      <span className="text-[13px] text-muted-foreground">{c?.name}・{t.due_on < today ? <span className="text-warn">逾期 {formatDate(t.due_on)}</span> : "今天"}</span>
                    </Link>
                    <ActionForm action={setTaskStatus} hidden={{ slug, id: t.id, status: "done" }} submit="完成" kind="secondary" />
                  </li>
                );
              })}
            </ul>
          </Panel>
        </Section>
      ) : null}
    </>
  );
  if (todo) return (<>{header}{followups}<p className="m-0 px-5 md:px-0 text-[14px]"><Link href={base} className="underline underline-offset-4">看全部{w}</Link></p></>);

  return (
    <>
      {header}

      {followups}

      <Section title={tr("{w}名單", { w })}>
        <div className="flex gap-2 overflow-x-auto px-5 md:px-0 pb-1">
          {chip(base, tr("全部"), allActive?.length, !sp.stage && sp.archived !== "1")}
          {(stages ?? []).map((s) => chip(`${base}?stage=${s.id}`, tr(s.name), counts.get(s.id), sp.stage === s.id))}
          {chip(`${base}?archived=1`, tr("已封存"), undefined, sp.archived === "1")}
        </div>
        <form className="flex gap-2 px-5 md:px-0" action={base}>
          {sp.stage ? <input type="hidden" name="stage" value={sp.stage} /> : null}
          <Input name="q" defaultValue={q} placeholder={tr("搜尋姓名、公司、電話、Email")} aria-label={tr("搜尋{w}", { w })} />
        </form>
        <Panel>
          {(customers ?? []).length === 0 ? (
            <EmptyState title={q || sp.stage ? tr("找不到符合的{w}", { w }) : tr("還沒有{w}", { w })} body={q || sp.stage ? tr("換個關鍵字或階段試試看。") : tr("按「新增{w}」建立第一位{w}。在 LINE 或 IG 問過價的人都可以先建進來。", { w })} />
          ) : (
            <ul className="m-0 p-0 list-none">
              {(customers ?? []).map((c) => (
                <li key={c.id} className="border-b border-border last:border-b-0">
                  <Link href={`${base}/${c.id}`} className="grid gap-1 px-5 md:px-6 py-3.5 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                    <span className="flex flex-col min-w-0">
                      <span className="font-medium">{c.name}{c.company ? <span className="text-muted-foreground font-normal">・{c.company}</span> : null}</span>
                      <span className="text-[13px] text-muted-foreground">{[c.phone, c.source].filter(Boolean).join("・") || "—"}</span>
                    </span>
                    <span>{(() => {
                      const cs = caseStatus(c.id);
                      if (cs) return <Status kind={cs.tone}>{cs.text}</Status>;
                      return c.stage_id ? <Status kind="ink">{tr(stageName.get(c.stage_id) ?? "—")}</Status> : <Status kind="muted">{tr("未設定階段")}</Status>;
                    })()}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>

    </>
  );
}
