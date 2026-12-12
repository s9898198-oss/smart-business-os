import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, Status, formatDate, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { cn } from "@/lib/cn";
import { createCustomer, setTaskStatus } from "./actions";
import { dueLabel } from "../order/labels";

export default async function CrmPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ q?: string; stage?: string; archived?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "crm");
  const base = `/app/${slug}/crm`;
  const header = (
    <div className="px-5 md:px-0">
      <PageHeader eyebrow={gate.ctx.tenant.name} title="客戶" description="一位客人可以綁多個管道；暱稱一樣也不會被自動合併。"
        actions={gate.ok ? (
          <span className="flex flex-wrap gap-2">
            <Link href={`${base}/inbox`} className="md:hidden inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">粉專訊息</Link>
          </span>
        ) : undefined} />
    </div>
  );
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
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
      {label}<span className={cn("tabular-nums", on ? "opacity-70" : "text-muted-foreground")}>{n ?? 0}</span>
    </Link>
  );

  return (
    <>
      {header}

      {(tasks ?? []).length ? (
        <Section title="今天要追蹤" aside={`${(tasks ?? []).length} 件（含逾期）`}>
          <Panel>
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

      <Section title="新增客戶">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={createCustomer} hidden={{ slug }} submit="新增客戶" kind="primary">
            <div className="grid gap-3 md:grid-cols-3">
              <L label="姓名"><Input name="name" required maxLength={80} placeholder="王小明" /></L>
              <L label="公司／店名"><Input name="company" maxLength={80} /></L>
              <L label="銷售階段">
                <Select name="stageId" defaultValue={(stages ?? [])[0]?.id ?? ""}>
                  <option value="">未設定</option>
                  {(stages ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                </Select>
              </L>
              <L label="電話"><Input name="phone" maxLength={30} inputMode="tel" /></L>
              <L label="Email"><Input name="email" type="email" maxLength={120} autoCapitalize="off" /></L>
              <L label="來源"><Input name="source" maxLength={40} placeholder="IG 廣告、朋友介紹" /></L>
            </div>
            <div className="grid gap-3 md:grid-cols-3">
              <L label="從哪個管道來">
                <Select name="channel" defaultValue="">
                  <option value="">不填</option>
                  <option value="line">LINE</option><option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="threads">Threads</option>
                </Select>
              </L>
              <L label="管道帳號" hint="例：IG 帳號 ming.wang；同一帳號只能屬於一位客人"><Input name="externalId" maxLength={200} autoCapitalize="off" /></L>
              <L label="暱稱" hint="只用來顯示，不會用來合併客人"><Input name="displayName" maxLength={80} /></L>
            </div>
            <L label="備註"><Textarea name="note" maxLength={2000} placeholder="想做短影音，預算 4 萬左右" /></L>
          </ActionForm>
        </Panel>
      </Section>
      <Section title="客戶名單">
        <div className="flex gap-2 overflow-x-auto px-5 md:px-0 pb-1">
          {chip(base, "全部", allActive?.length, !sp.stage && sp.archived !== "1")}
          {(stages ?? []).map((s) => chip(`${base}?stage=${s.id}`, s.name, counts.get(s.id), sp.stage === s.id))}
          {chip(`${base}?archived=1`, "已封存", undefined, sp.archived === "1")}
        </div>
        <form className="flex gap-2 px-5 md:px-0" action={base}>
          {sp.stage ? <input type="hidden" name="stage" value={sp.stage} /> : null}
          <Input name="q" defaultValue={q} placeholder="搜尋姓名、公司、電話、Email" aria-label="搜尋客戶" />
        </form>
        <Panel>
          {(customers ?? []).length === 0 ? (
            <EmptyState title={q || sp.stage ? "找不到符合的客戶" : "還沒有客戶"} body={q || sp.stage ? "換個關鍵字或階段試試看。" : "從上面新增第一位客戶。在 LINE 或 IG 問過價的人都可以先建進來。"} />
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
                      return c.stage_id ? <Status kind="ink">{stageName.get(c.stage_id) ?? "—"}</Status> : <Status kind="muted">未設定階段</Status>;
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
