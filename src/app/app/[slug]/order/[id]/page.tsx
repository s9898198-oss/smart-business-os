import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, StatStrip, Status, formatDate, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { describePlan, formatMoney, moneyInputValue, type Billing } from "@/lib/pricing";
import { allocateShared } from "@/lib/finance/allocate";
import { addCost, addDeliveryItem, addPayment, cancelOrder, saveDeliverable, setBuyer, setDelivered, setDeliveryItem, setPaymentStatus, updateOrder, voidCost } from "../actions";
import { DAY_MODE, ORDER_STATUS, PAYMENT_KIND, PAYMENT_METHOD, PAYMENT_STATUS, dueLabel } from "../labels";
import { loadCaseSocial } from "@/lib/social/case-posts";
import { PostRow } from "../../social/post-row";
import { socialConfig } from "@/lib/social/sync";
import { syncSocialOnOpen } from "@/lib/social/sync-on-open";
import { linkAccount } from "../../social/actions";
import { customerWord } from "@/lib/industry/layout";

const DELIVERY_KIND_LABEL: Record<string, string> = { video: "短影音", post: "圖文", other: "其他" };

export default async function CasePage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ created?: string }> }) {
  const { slug, id } = await params;
  const { created } = await searchParams;
  const gate = await moduleGate(slug, "order");
  const w = customerWord(gate.ctx); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/order`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="案件" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const supabase = await createClient();
  const { data: o } = await supabase.from("orders").select("id, code, title, status, total, list_total, discount_total, paid_total, signed_on, work_days, day_mode, holidays, prep_r7_on, prep_r3_on, service_months, service_start_on, service_end_on, started_on, started_note, due_on, delivered_at, note, quote_id, customer_id, buyer_tenant_id, customers!orders_tenant_id_customer_id_fkey(name)")
    .eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
  if (!o) notFound();
  const canConfirm = ctx.permissions.has("payment.confirm");
  const canMoney = ctx.permissions.has("revenue.manage");
  const [{ data: items }, { data: deliverables }, { data: payments }, { data: costs }, { data: left }, { data: dItems }, { data: socialAccs }, { data: works }] = await Promise.all([
    supabase.from("order_items").select("id, modules, name, billing, service_months, gift_days, trial_days, quantity, unit_amount, discount_amount, promotion_name, line_total").eq("order_id", id).order("sort_order"),
    supabase.from("order_deliverables").select("id, label, target_qty, scheduled_qty, done_qty, auto_source").eq("order_id", id).order("sort_order").order("created_at"),
    supabase.from("payments").select("id, kind, method, amount, status, account_last5, paid_on, note, created_at, confirmed_at").eq("order_id", id).order("created_at"),
    canMoney ? supabase.from("order_costs").select("id, spent_on, category, amount, note, status").eq("order_id", id).order("spent_on") : Promise.resolve({ data: [] }),
    o.due_on ? supabase.rpc("prep_days_left", { p_due: o.due_on, p_mode: o.day_mode, p_holidays: o.holidays ?? [] }) : Promise.resolve({ data: null }),
    supabase.from("delivery_items").select("id, kind, title, made_on, delivered_on, how, note, legacy_ref").eq("order_id", id).order("delivered_on", { ascending: true, nullsFirst: false }).order("title"),
    // 社群行銷沒開通或沒權限時，RLS 讀不到，自然是空的
    supabase.from("social_accounts").select("id, username, platform, provider").eq("order_id", id).order("username"),
    supabase.from("work_batches").select("id, brand, account, made_at").eq("tenant_id", ctx.tenant.id).eq("order_id", id).order("made_at", { ascending: false, nullsFirst: false }),
  ]);
  // 社群發布狀況：這個案件綁定帳號的貼文（社群排程同步回來的，只讀）
  const social = (await loadCaseSocial(supabase, ctx.tenant.id, [{ id, service_end_on: o.service_end_on, due_on: o.due_on, deliverables: deliverables ?? [] }])).get(id) ?? null;
  const canSocial = ctx.activeModules.has("social") && ctx.permissions.has("module.social");
  if (canSocial) syncSocialOnOpen(ctx.tenant);
  // 案件有圖文／影音要交付、卻還沒綁社群帳號：已發布的貼文不會算進來，直接在這裡讓人綁
  const needsAccount = canSocial && o.status !== "cancelled" && !o.delivered_at && !(socialAccs ?? []).length
    && (deliverables ?? []).some((d) => /影音|影片|video|reel|圖文|貼文|post/i.test(d.label));
  const { data: freeAccs } = needsAccount
    ? await supabase.from("social_accounts").select("id, username, platform, provider").eq("tenant_id", ctx.tenant.id).is("order_id", null).is("missing_since", null).order("username")
    : { data: [] as { id: string; username: string; platform: string; provider: string }[] };
  const cfg = socialConfig();
  const { data: retrySettings } = social && canSocial && ctx.permissions.has("settings.manage") && cfg.tenantSlug === slug && cfg.keys.postforme
    ? await supabase.from("social_provider_settings").select("sync_enabled").eq("tenant_id", ctx.tenant.id).eq("provider", "postforme").maybeSingle()
    : { data: null };
  const { data: lastSync } = social
    ? await supabase.from("social_sync_runs").select("finished_at, started_at").eq("tenant_id", ctx.tenant.id).eq("ok", true).order("started_at", { ascending: false }).limit(1).maybeSingle()
    : { data: null };
  const socialName = new Map((social?.accounts ?? []).map((a) => [a.id, a.username || "（未命名）"]));
  const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null;
  const st = ORDER_STATUS[o.status];
  const today = todayTaipei();
  const due = dueLabel(left as number | null, o.due_on, o, today);
  // 公司費用：直接歸這個案件的，加上多案共用按服務天數攤到這案的（跟公司費用頁同一套算法）
  const [{ data: direct }, { data: sharedExp }, { data: allOrders }] = canMoney
    ? await Promise.all([
        supabase.from("company_expenses").select("id, vendor, kind, paid_on, amount").eq("tenant_id", ctx.tenant.id).eq("order_id", id).eq("status", "paid").neq("kind", "topup").order("paid_on"),
        supabase.from("company_expenses").select("id, vendor, kind, paid_on, amount").eq("tenant_id", ctx.tenant.id).eq("allocation", "shared").eq("status", "paid").eq("assumed", false).neq("kind", "topup"),
        supabase.from("orders").select("id, signed_on, due_on, service_start_on, service_end_on").eq("tenant_id", ctx.tenant.id).neq("status", "cancelled"),
      ])
    : [{ data: [] as { id: string; vendor: string; kind: string; paid_on: string; amount: number }[] }, { data: [] as { id: string; vendor: string; kind: string; paid_on: string; amount: number }[] }, { data: [] as { id: string; signed_on: string | null; due_on: string | null; service_start_on: string | null; service_end_on: string | null }[] }];
  const sharedRows = allocateShared((sharedExp ?? []).map((e) => ({ id: e.id, amount: e.amount, paid_on: e.paid_on })), allOrders ?? []).rows.filter((r) => r.orderId === id);
  const expName = new Map((sharedExp ?? []).map((e) => [e.id, e.vendor || e.kind]));
  const companyShare = (direct ?? []).reduce((s, x) => s + x.amount, 0) + sharedRows.reduce((s, r) => s + r.amount, 0);
  const costTotal = (costs ?? []).filter((x) => x.status === "active").reduce((s, x) => s + x.amount, 0) + companyShare;
  const holidays = (o.holidays ?? []) as string[];
  const active = o.status !== "cancelled";
  // 我們公司賣系統給商家：付清後自動開通
  const grantModules = [...new Set((items ?? []).flatMap((it) => (it.modules ?? []) as string[]))];
  const showGrant = ctx.tenant.isPlatform && grantModules.length > 0;
  const [{ data: tenants }, { data: grants }, { data: moduleNames }] = showGrant
    ? await Promise.all([
        ctx.user.isPlatformAdmin ? supabase.from("tenants").select("id, name").neq("id", ctx.tenant.id).order("name") : Promise.resolve({ data: [] as { id: string; name: string }[] }),
        supabase.from("entitlement_sources").select("id, module_key, source_type, starts_on, expires_on, status").eq("order_id", id).order("module_key"),
        supabase.from("modules").select("key, name"),
      ])
    : [{ data: [] as { id: string; name: string }[] }, { data: [] as { id: string; module_key: string; source_type: string; starts_on: string; expires_on: string | null; status: string }[] }, { data: [] as { key: string; name: string }[] }];
  const modName = new Map((moduleNames ?? []).map((m) => [m.key, m.name]));

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader back={{ href: base, label: "報價與案件" }} title={o.title || o.code}
          description={<span><Link href={`/app/${slug}/crm/${o.customer_id}`} className="underline underline-offset-4">{c?.name}</Link>・<span className="font-mono">{o.code}</span>{o.signed_on ? `・${formatDate(o.signed_on)} 簽約` : ""}</span>}
          actions={<span className="flex items-center gap-3">{o.delivered_at ? <Status kind="ok">已結案</Status> : active ? <Status kind={due.tone}>{due.text}</Status> : null}<Status kind={st.tone}>{st.label}</Status></span>} />
      </div>

      {/* 從「新增成交案件」存好後進來：告訴他建好了，收款沒記成功要說清楚 */}
      {created ? (
        <div className="px-5 md:px-0">
          {created === "payfailed"
            ? <Notice kind="warn">案件已建立，但這筆收款沒有記錄成功。請到下方「收款」再登記一次。</Notice>
            : <Notice kind="ok">案件已建立。</Notice>}
        </div>
      ) : null}

      <StatStrip stats={[
        { label: "案件金額", value: formatMoney(o.total) },
        { label: "已收", value: formatMoney(o.paid_total), note: o.total - o.paid_total > 0 ? `還差 ${formatMoney(o.total - o.paid_total)}` : "已付清", tone: o.paid_total >= o.total ? "ok" : undefined },
        ...(canMoney ? [{ label: "成本", value: formatMoney(costTotal) }, { label: "這案毛利", value: formatMoney(o.total - costTotal), tone: (o.total - costTotal < 0 ? "danger" : undefined) as "danger" | undefined }] : []),
      ]} />

      {o.due_on ? (
        <Section title="準備期與服務期" aside={o.day_mode === "calendar" ? `日曆天・${o.work_days ?? "?"} 天` : `工作天・${o.work_days ?? "?"} 天${holidays.length ? `・扣 ${holidays.length} 天休假` : ""}`}>
          <Panel className="px-5 md:px-6 py-4">
            <ol className="m-0 p-0 list-none grid gap-2 md:grid-cols-5 text-[14px]">
              {[
                { k: "簽約", d: o.signed_on, on: true },
                { k: "剩 7 天提醒", d: o.prep_r7_on, on: !!o.prep_r7_on && today >= o.prep_r7_on },
                { k: "剩 3 天提醒", d: o.prep_r3_on, on: !!o.prep_r3_on && today >= o.prep_r3_on },
                { k: "準備到期", d: o.due_on, on: today >= o.due_on },
                { k: o.service_end_on ? `服務到（${o.service_months} 個月）` : "服務期", d: o.service_end_on, on: !!o.service_end_on && today >= o.service_end_on },
              ].map((x) => (
                <li key={x.k} className="flex md:flex-col justify-between gap-1 border-b md:border-b-0 border-border pb-2 md:pb-0">
                  <span className={x.on ? "text-foreground" : "text-muted-foreground"}>{x.k}</span>
                  <span className="tabular-nums font-medium">{x.d ? formatDate(x.d) : "—"}</span>
                </li>
              ))}
            </ol>
            {o.service_start_on ? <p className="m-0 mt-3 text-[13px] text-muted-foreground">服務期從 {formatDate(o.service_start_on)} 開始算（手動設定）。</p> : null}
            {o.started_on ? <p className="m-0 mt-3 text-[13px] text-muted-foreground">{formatDate(o.started_on)} 已開始營運{o.started_note ? `：${o.started_note}` : ""}，不再提醒準備期。</p> : null}
            {!o.service_end_on ? <p className="m-0 mt-3 text-[13px] text-muted-foreground">填上「服務月數」就會算出服務期到哪一天。</p> : null}
          </Panel>
        </Section>
      ) : null}

      <Section title="交付進度" aside="已排程／已完成（發布或交付）">
        <Panel>
          {(socialAccs ?? []).length ? (
            <p className="m-0 px-5 md:px-6 pt-4 text-[13px] text-muted-foreground">
              圖文從<Link href={`/app/${slug}/social`} className="underline underline-offset-4">社群排程</Link>自動算：{(socialAccs ?? []).map((a) => a.username).join("、")}。服務期內的貼文才算，一篇投多個帳號只算一篇；平台回報發布成功才算完成，之後被刪除也照算；還沒發布就在平台上找不到的不算，列為待核對。
            </p>
          ) : null}
          {needsAccount ? (
            <div className="px-5 md:px-6 pt-4 grid gap-3">
              <Notice kind="warn">這個案件還沒對應社群帳號，在 Post for Me／Buffer 已發布、已排程的貼文不會算進交付進度，也不會自動改成「已開始營運」。選一個帳號對應後就會立刻重算。</Notice>
              {(freeAccs ?? []).length ? (
                <ActionForm action={linkAccount} hidden={{ slug, orderId: id }} submit="對應到這個案件" inline>
                  <L label="社群帳號" className="md:w-80">
                    <Select name="id" required defaultValue="">
                      <option value="" disabled>選帳號</option>
                      {(freeAccs ?? []).map((a) => <option key={a.id} value={a.id}>{a.username || "（未命名）"}・{a.platform || "?"}・{a.provider === "postforme" ? "Post for Me" : "Buffer"}</option>)}
                    </Select>
                  </L>
                </ActionForm>
              ) : <p className="m-0 text-[13px] text-muted-foreground">目前沒有還沒對應的帳號。到<Link href={`/app/${slug}/social`} className="underline underline-offset-4">社群排程</Link>按「立即同步」把新帳號讀進來，或把帳號改對應到這個案件。</p>}
            </div>
          ) : null}
          {(works ?? []).length ? (
            <p className="m-0 px-5 md:px-6 pt-3 text-[13px] text-muted-foreground">
              作品檔案：{(works ?? []).map((w, i) => <span key={w.id}>{i ? "、" : ""}<Link href={`/app/${slug}/social/works/${w.id}`} className="underline underline-offset-4">{w.brand || w.account}{w.made_at ? ` ${formatDate(w.made_at.slice(0, 10))}` : ""}</Link></span>)}
            </p>
          ) : null}
          {(deliverables ?? []).map((d) => {
            const pct = d.target_qty ? Math.min(100, Math.round((d.done_qty / d.target_qty) * 100)) : 0;
            return (
              <div key={d.id} className="px-5 md:px-6 py-4 border-b border-border">
                <div className="flex items-baseline justify-between gap-3 mb-2">
                  <span className="font-medium">{d.label}{d.auto_source ? <span className="ml-2 text-[12px] font-normal text-muted-foreground">自動計算</span> : null}</span>
                  <span className="tabular-nums text-[14px]"><strong>{d.done_qty}</strong> / {d.target_qty}<span className="text-muted-foreground">（排程 {d.scheduled_qty}）</span></span>
                </div>
                <div className="h-1.5 rounded-full bg-muted overflow-hidden mb-3" aria-hidden="true"><div className="h-full bg-foreground" style={{ width: `${pct}%` }} /></div>
                {d.auto_source ? (
                  <ActionForm action={saveDeliverable} hidden={{ slug, id: d.id, orderId: id, label: d.label }} submit="改目標" inline>
                    <L label="目標數量" className="w-28"><Input name="target" inputMode="numeric" defaultValue={d.target_qty} /></L>
                  </ActionForm>
                ) : (
                  <ActionForm action={saveDeliverable} hidden={{ slug, id: d.id, orderId: id, label: d.label, target: String(d.target_qty) }} submit="更新" inline>
                    <L label="已排程" className="w-24"><Input name="scheduled" inputMode="numeric" defaultValue={d.scheduled_qty} /></L>
                    <L label="已完成" className="w-24"><Input name="done" inputMode="numeric" defaultValue={d.done_qty} /></L>
                  </ActionForm>
                )}
              </div>
            );
          })}
          <div className="px-5 md:px-6 py-4">
            <ActionForm action={saveDeliverable} hidden={{ slug, orderId: id }} submit="新增項目" inline resetOnSuccess>
              <L label="項目" className="md:w-40"><Input name="label" required maxLength={30} placeholder="短影音" /></L>
              <L label="目標數量" className="md:w-28"><Input name="target" inputMode="numeric" placeholder="30" /></L>
              <input type="hidden" name="scheduled" value="0" /><input type="hidden" name="done" value="0" />
            </ActionForm>
          </div>
        </Panel>
      </Section>

      {social ? (
        <Section title="社群發布" aside={lastSync ? `跟社群排程同步・最新 ${formatDateTime((lastSync.finished_at ?? lastSync.started_at) as string)}` : "跟社群排程同步"}>
          <Panel>
            <div className="px-5 md:px-6 py-4 grid gap-2 border-b border-border">
              <span className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <Status kind="ok">已發布 {social.alert.published}</Status>
                <Status kind="ink">服務期內已排 {social.alert.planned}{social.target ? `／${social.target}` : ""}</Status>
                {social.upcoming.length ? <Status kind="muted">待發 {social.upcoming.length}</Status> : null}
                {social.alert.beyond ? <Status kind="danger">{social.alert.beyond} 篇排到服務期之後</Status> : null}
                {social.alert.shortfall ? <Status kind="danger">還差 {social.alert.shortfall} 篇</Status> : null}
                {social.alert.missing ? <Status kind="warn">{social.alert.missing} 篇待核對（平台上找不到，沒算進已排）</Status> : null}
                {social.alert.failed ? <Status kind="danger">{social.alert.failed} 篇發布失敗</Status> : null}
              </span>
              <span className="text-[13px] text-muted-foreground">
                帳號：{social.accounts.map((a) => a.username || "（未命名）").join("、")}
                {social.next?.scheduled_at ? `・下一篇 ${formatDateTime(social.next.scheduled_at)}` : "・目前沒有排定要發的貼文"}
                {social.alert.lastAt ? `・最後一篇排到 ${formatDate(social.alert.lastAt)}` : ""}
                {o.service_end_on ? `・服務到 ${formatDate(o.service_end_on)}` : "・案件還沒填服務月數"}
              </span>
            </div>
            {!social.posts.length ? <EmptyState title="這些帳號還沒有貼文" body="在 Post for Me 或 Buffer 排好貼文，下次同步就會出現在這裡。" /> : null}
            {social.upcoming.length ? (
              <>
                <h3 className="m-0 px-5 md:px-6 pt-4 pb-1 text-[13px] font-semibold text-muted-foreground">接下來要發{social.upcoming.length > 10 ? `（先列 10 篇，共 ${social.upcoming.length} 篇）` : ""}</h3>
                <ul className="m-0 p-0 list-none border-b border-border">{social.upcoming.slice(0, 10).map((p) => <PostRow key={p.id} p={p} targets={p.targets} accName={socialName} serviceEnd={o.service_end_on} />)}</ul>
              </>
            ) : null}
            {social.past.length ? (
              <>
                <h3 className="m-0 px-5 md:px-6 pt-4 pb-1 text-[13px] font-semibold text-muted-foreground">已發布與之前的{social.past.length > 20 ? `（最新 20 篇，共 ${social.past.length} 篇）` : ""}</h3>
                <ul className="m-0 p-0 list-none">{social.past.slice(0, 20).map((p) => <PostRow key={p.id} p={p} targets={p.targets} accName={socialName} serviceEnd={o.service_end_on} retrySlug={retrySettings?.sync_enabled ? slug : undefined} />)}</ul>
              </>
            ) : null}
          </Panel>
          <p className="m-0 mt-2 px-5 md:px-0 text-[13px] text-muted-foreground">發布結果隨平台同步更新。<Link href={`/app/${slug}/social`} className="underline underline-offset-4">到社群排程</Link></p>
        </Section>
      ) : canSocial ? (
        <Section title="社群發布">
          <Panel><EmptyState title="這個案件還沒綁社群帳號" body={`到「社群行銷 → 帳號」把這個${w}的帳號選到這個案件，這裡就會顯示每篇貼文的發布狀況。`} /></Panel>
        </Section>
      ) : null}

      <Section title="交付紀錄" aside={`用其他方式交給${w}的，逐件記下來（例：LINE 傳短影音）`}>
        <Panel>
          {(dItems ?? []).length ? (
            <ul className="m-0 p-0 list-none">
              {(dItems ?? []).map((x) => (
                <li key={x.id} className="grid gap-2 px-5 md:px-6 py-3 border-b border-border md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <span className="flex flex-col min-w-0">
                    <span className="font-medium break-words">{x.title}</span>
                    <span className="text-[13px] text-muted-foreground">{DELIVERY_KIND_LABEL[x.kind]}{x.made_on ? `・${formatDate(x.made_on)} 做好` : ""}{x.note ? `・${x.note}` : ""}{x.legacy_ref ? "・從均祐企業搬過來" : ""}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-2">
                    {x.delivered_on ? <Status kind="ok">{formatDate(x.delivered_on)} 已交付</Status> : <Status kind="warn">還沒交</Status>}
                    <ActionForm action={setDeliveryItem} hidden={{ slug, id: x.id, op: x.delivered_on ? "undo" : "deliver" }} submit={x.delivered_on ? "改回還沒交" : "今天交了"} kind="ghost" />
                    <ActionForm action={setDeliveryItem} hidden={{ slug, id: x.id, op: "delete" }} submit="刪除" kind="ghost" />
                  </span>
                </li>
              ))}
            </ul>
          ) : null}
          <div className="px-5 md:px-6 py-4">
            <ActionForm action={addDeliveryItem} hidden={{ slug, orderId: id }} submit="記一件" inline resetOnSuccess>
              <L label="類型" className="md:w-28"><Select name="kind" defaultValue="video">{Object.entries(DELIVERY_KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
              <L label="標題" className="md:w-64"><Input name="title" required maxLength={200} placeholder="第 1 支｜開箱" /></L>
              <L label="交付日" className="md:w-40" hint="空白＝還沒交"><Input name="deliveredOn" type="date" /></L>
              <L label="備註" className="md:w-48"><Input name="note" maxLength={500} placeholder={`LINE 傳給${w}`} /></L>
            </ActionForm>
            <p className="m-0 mt-2 text-[12px] text-muted-foreground">同一類、同一個標題只算一件，重做或改版不會變兩件。排在社群排程裡的圖文不用另外記。</p>
          </div>
        </Panel>
      </Section>

      <Section title="收款">
        <Panel>
          {(payments ?? []).map((p) => {
            const ps = PAYMENT_STATUS[p.status];
            return (
              <div key={p.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
                <span className="flex flex-col">
                  <span className="font-medium tabular-nums">{formatMoney(p.amount)}<span className="text-muted-foreground font-normal">・{PAYMENT_KIND[p.kind]}・{PAYMENT_METHOD[p.method]}{p.account_last5 ? `・後五碼 ${p.account_last5}` : ""}</span></span>
                  <span className="text-[13px] text-muted-foreground">{p.paid_on ? `付款日 ${formatDate(p.paid_on)}・` : ""}{p.confirmed_at ? `確認 ${formatDateTime(p.confirmed_at)}` : `登記 ${formatDateTime(p.created_at)}`}{p.note ? `・${p.note}` : ""}</span>
                </span>
                <span className="flex items-center gap-2">
                  <Status kind={ps.tone}>{ps.label}</Status>
                  {canConfirm && p.status === "pending" ? (
                    <>
                      <ActionForm action={setPaymentStatus} hidden={{ slug, id: p.id, status: "confirmed" }} submit="確認入帳" kind="primary" />
                      <ActionForm action={setPaymentStatus} hidden={{ slug, id: p.id, status: "rejected" }} submit="退回" kind="ghost" />
                    </>
                  ) : null}
                </span>
              </div>
            );
          })}
          {active ? (
            <div className="px-5 md:px-6 py-4">
              <ActionForm action={addPayment} hidden={{ slug, orderId: id }} submit="登記收款" inline resetOnSuccess>
                <L label="金額（元）" className="md:w-32"><Input name="amount" required inputMode="decimal" defaultValue={o.total - o.paid_total > 0 ? moneyInputValue(o.total - o.paid_total) : ""} /></L>
                <L label="類型" className="md:w-28"><Select name="kind" defaultValue="full">{Object.entries(PAYMENT_KIND).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
                <L label="方式" className="md:w-28"><Select name="method" defaultValue="transfer">{Object.entries(PAYMENT_METHOD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
                <L label="後五碼" className="md:w-28"><Input name="last5" inputMode="numeric" maxLength={5} /></L>
                <L label="付款日" className="md:w-40"><Input name="paidOn" type="date" defaultValue={today} /></L>
              </ActionForm>
              {!canConfirm ? <p className="m-0 mt-2 text-[12px] text-muted-foreground">登記後由老闆或店長確認入帳。</p> : null}
            </div>
          ) : null}
        </Panel>
      </Section>

      {canMoney ? (
        <Section title="成本" aside="記錯了按「作廢」，不會刪除">
          <Panel>
            {(costs ?? []).map((x) => (
              <div key={x.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
                <span className="flex flex-col">
                  <span className={x.status === "void" ? "line-through text-muted-foreground" : "font-medium"}>{x.category}　<span className="tabular-nums">{formatMoney(x.amount)}</span></span>
                  <span className="text-[13px] text-muted-foreground">{formatDate(x.spent_on)}{x.note ? `・${x.note}` : ""}</span>
                </span>
                {x.status === "active" ? <ActionForm action={voidCost} hidden={{ slug, id: x.id }} submit="作廢" kind="ghost" /> : <Status kind="muted">已作廢</Status>}
              </div>
            ))}
            {(direct ?? []).map((x) => (
              <div key={x.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
                <span className="flex flex-col"><span className="font-medium">{x.vendor || "公司費用"}　<span className="tabular-nums">{formatMoney(x.amount)}</span></span><span className="text-[13px] text-muted-foreground">{formatDate(x.paid_on)}・公司費用直接歸這案</span></span>
                <Link href={`${base}/expenses?month=${x.paid_on.slice(0, 7)}`} className="text-[13px] underline underline-offset-4">公司費用</Link>
              </div>
            ))}
            {sharedRows.map((r) => (
              <div key={`${r.expenseId}-${r.month}`} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
                <span className="flex flex-col"><span className="font-medium">{expName.get(r.expenseId)}（分攤）　<span className="tabular-nums">{formatMoney(r.amount)}</span></span><span className="text-[13px] text-muted-foreground">{r.month} 服務 {r.days} 天／當月全部 {r.totalDays} 天{r.provisional ? "・暫定" : ""}</span></span>
                <Link href={`${base}/expenses?month=${r.month}`} className="text-[13px] underline underline-offset-4">公司費用</Link>
              </div>
            ))}
            <div className="px-5 md:px-6 py-4">
              <ActionForm action={addCost} hidden={{ slug, orderId: id }} submit="記錄成本" inline resetOnSuccess>
                <L label="類別" className="md:w-32">
                  <Input name="category" list="cost-categories" maxLength={20} placeholder="外包剪輯" />
                </L>
                <L label="金額（元）" className="md:w-32"><Input name="amount" required inputMode="decimal" /></L>
                <L label="日期" className="md:w-40"><Input name="spentOn" type="date" required defaultValue={today} /></L>
                <L label="備註" className="md:w-48"><Input name="note" maxLength={200} /></L>
              </ActionForm>
              <datalist id="cost-categories"><option value="外包剪輯" /><option value="拍攝" /><option value="廣告費" /><option value="設計" /><option value="交通" /><option value="其他" /></datalist>
            </div>
          </Panel>
        </Section>
      ) : null}

      {showGrant ? (
        <Section fold title="付清後開通功能" aside="收款全部確認入帳後，自動開通給指定的商家">
          <Panel className="px-5 md:px-6 py-5 flex flex-col gap-4">
            <p className="m-0 text-[14px]">會開通：{grantModules.map((k) => modName.get(k) ?? k).join("、")}</p>
            {(grants ?? []).length ? (
              <ul className="m-0 p-0 list-none flex flex-col gap-1.5">
                {(grants ?? []).map((g) => (
                  <li key={g.id} className="text-[13px] flex flex-wrap gap-2">
                    <Status kind={g.status === "active" ? "ok" : "muted"}>{g.status === "active" ? "已開通" : "已取消"}</Status>
                    <span>{modName.get(g.module_key) ?? g.module_key}・{({ purchase: "買斷", gift: "贈送", trial: "試用", subscription: "訂閱", bundle: "組合方案", manual: "手動" } as Record<string, string>)[g.source_type]}・{formatDate(g.starts_on)} ～ {g.expires_on ? formatDate(g.expires_on) : "不到期"}</span>
                  </li>
                ))}
              </ul>
            ) : null}
            {o.buyer_tenant_id ? <p className="m-0 text-[14px]">開通給：{(tenants ?? []).find((t) => t.id === o.buyer_tenant_id)?.name ?? "（商家）"}</p> : null}
            {(grants ?? []).length ? (
              <p className="m-0 text-[13px] text-muted-foreground">已經開通，不能改成別的商家。要停用請到平台後台的商家頁。</p>
            ) : ctx.user.isPlatformAdmin ? (
              <ActionForm key={o.buyer_tenant_id ?? "none"} action={setBuyer} hidden={{ slug, id }} submit="儲存" inline>
                <L label="開通給哪家商家" className="md:w-72">
                  <Select name="buyer" defaultValue={o.buyer_tenant_id ?? ""}>{[<option key="" value="" disabled>選擇商家</option>, ...(tenants ?? []).map((t) => <option key={t.id} value={t.id}>{t.name}</option>)]}</Select>
                </L>
              </ActionForm>
            ) : <p className="m-0 text-[13px] text-muted-foreground">只有平台管理員可以指定商家。</p>}
          </Panel>
        </Section>
      ) : null}

      <Section fold title="成交內容" aside="成交當下的價格，之後改價不影響">
        <Panel>
          <ul className="m-0 p-0 list-none">
            {(items ?? []).map((it) => (
              <li key={it.id} className="flex flex-wrap items-start justify-between gap-2 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                <span className="flex flex-col"><span className="font-medium">{it.name}{it.quantity > 1 ? ` × ${it.quantity}` : ""}</span><span className="text-[13px] text-muted-foreground">{describePlan(it as { billing: Billing; service_months: number | null; gift_days: number; trial_days: number })}{it.promotion_name ? `・${it.promotion_name}` : ""}</span></span>
                <span className="tabular-nums font-semibold">{formatMoney(it.line_total)}</span>
              </li>
            ))}
          </ul>
        </Panel>
      </Section>

      <Section fold title="編輯案件資訊、結案或取消">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={updateOrder} hidden={{ slug, id }} submit="儲存">
            <div className="grid gap-3 md:grid-cols-4">
              <L label="案件名稱" className="md:col-span-4"><Input name="title" maxLength={80} defaultValue={o.title} /></L>
              <L label="簽約日"><Input name="signedOn" type="date" defaultValue={o.signed_on ?? ""} /></L>
              <L label="準備天數"><Input name="workDays" inputMode="numeric" defaultValue={o.work_days ?? ""} /></L>
              <L label="怎麼算"><Select name="dayMode" defaultValue={o.day_mode}>{Object.entries(DAY_MODE).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></L>
              <L label="準備到期日" hint="有簽約日＋準備天數會自動計算"><Input name="dueOn" type="date" defaultValue={o.due_on ?? ""} /></L>
              <L label="休假日" className="md:col-span-3" hint="只有「工作天」才扣，用逗號分開"><Input name="holidays" maxLength={1500} defaultValue={holidays.join(", ")} /></L>
              <L label="服務月數" hint="從服務開始日起算"><Input name="serviceMonths" inputMode="numeric" defaultValue={o.service_months ?? ""} /></L>
              <L label="服務開始日" hint="空白＝準備到期日"><Input name="serviceStartOn" type="date" defaultValue={o.service_start_on ?? ""} /></L>
              <L label="實際開始營運日" hint="填了就不再提醒準備期"><Input name="startedOn" type="date" defaultValue={o.started_on ?? ""} /></L>
              <L label="開始營運的依據" className="md:col-span-3" hint="例：12/02 第一篇已發布"><Input name="startedNote" maxLength={200} defaultValue={o.started_note} /></L>
            </div>
            <L label="備註"><Textarea name="note" maxLength={2000} defaultValue={o.note} /></L>
          </ActionForm>
          <div className="flex flex-wrap gap-2 mt-4">
            {active ? <ActionForm action={setDelivered} hidden={{ slug, id, on: o.delivered_at ? "0" : "1" }} submit={o.delivered_at ? "重新開啟案件" : "標記結案"} /> : null}
            {active && o.paid_total === 0 ? <ActionForm action={cancelOrder} hidden={{ slug, id }} submit="取消案件" kind="danger" /> : null}
          </div>
        </Panel>
      </Section>
    </>
  );
}
