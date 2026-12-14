import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, formatDate, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { ORDER_STATUS } from "../../order/labels";
import { formatMoney } from "@/lib/pricing";
import { addIdentity, addNote, addTask, recordConsent, setIdentityStatus, setStage, setTaskStatus, updateCustomer } from "../actions";
import { customerWord } from "@/lib/industry/layout";

const KIND_LABEL: Record<string, string> = { created: "建立", note: "備註", stage: "階段", identity: "管道", consent: "同意", task: "追蹤", quote: "報價", order: "訂單", payment: "收款" };

export default async function CustomerPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ dup?: string; caseFailed?: string }> }) {
  const { slug, id } = await params;
  const { dup, caseFailed } = await searchParams;
  const gate = await moduleGate(slug, "crm");
  const w = customerWord(gate.ctx); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/crm`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title={w} /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const supabase = await createClient();
  const { data: c } = await supabase.from("customers").select("id, name, company, phone, email, source, stage_id, note, status, created_at").eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
  if (!c) notFound();

  const [{ data: stages }, { data: channels }, { data: ids }, { data: consents }, { data: tasks }, { data: events }, { data: inbox }] = await Promise.all([
    supabase.from("sales_stages").select("id, name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order"),
    supabase.from("contact_channels").select("key, name").order("sort_order"),
    supabase.from("customer_identities").select("id, channel, external_id, display_name, status").eq("tenant_id", ctx.tenant.id).eq("customer_id", id).order("created_at"),
    supabase.from("contact_consents").select("channel, status, source, created_at").eq("tenant_id", ctx.tenant.id).eq("customer_id", id).order("id", { ascending: false }),
    supabase.from("follow_up_tasks").select("id, title, due_on, channel, status, cancel_reason").eq("tenant_id", ctx.tenant.id).eq("customer_id", id).order("status").order("due_on"),
    supabase.from("customer_events").select("id, kind, summary, created_at").eq("tenant_id", ctx.tenant.id).eq("customer_id", id).order("id", { ascending: false }).limit(200),
    supabase.from("inbox_threads").select("id, platform, contact_name, last_message_at, last_direction, message_count").eq("tenant_id", ctx.tenant.id).eq("customer_id", id).order("last_message_at", { ascending: false, nullsFirst: false }),
  ]);
  // 這位客人的案件（業主 12/13：點客戶就直接看到他的資料和相關案件；從這裡點進案件，返回會回到這位客人）
  const canOrders = ctx.activeModules.has("order") && ctx.permissions.has("module.order");
  const { data: orders } = canOrders
    ? await supabase.from("orders").select("id, code, title, total, paid_total, status, signed_on").eq("tenant_id", ctx.tenant.id).eq("customer_id", id).order("created_at", { ascending: false }).limit(50)
    : { data: null };
  const chName = new Map((channels ?? []).map((x) => [x.key, x.name]));
  // 每個管道的最新同意狀態（紀錄只新增，最新一筆就是目前狀態）
  const consentNow = new Map<string, { status: string; source: string; created_at: string }>();
  for (const x of consents ?? []) if (!consentNow.has(x.channel)) consentNow.set(x.channel, x);
  const linkedChannels = [...new Set((ids ?? []).filter((x) => x.status === "active").map((x) => x.channel))];
  const consentChannels = [...new Set([...linkedChannels, ...consentNow.keys()])];
  const today = todayTaipei();
  const openTasks = (tasks ?? []).filter((t) => t.status === "open");
  const closedTasks = (tasks ?? []).filter((t) => t.status !== "open");

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader back={{ href: base, label: w }} title={c.name}
          description={[c.company, c.phone, c.email].filter(Boolean).join("・") || undefined}
          actions={c.status === "archived" ? <Status kind="muted">已封存</Status> : undefined} />
      </div>
      {caseFailed ? <div className="px-5 md:px-0"><Notice kind="warn">{w}已建立，但案件沒有建成功（可能是金額或權限問題）。請到「報價與案件」為這位{w}新增案件。</Notice></div> : null}
      {dup ? <div className="px-5 md:px-0"><Notice kind="warn">{w}已建立，但你填的管道帳號已經屬於另一位客人，所以沒有綁定。系統不會自動合併，請確認是不是同一人。</Notice></div> : null}

      <Panel className="px-5 md:px-6 py-4">
        <ActionForm action={setStage} hidden={{ slug, id }} submit="更新階段" inline>
          <L label="銷售階段" className="md:w-64">
            <Select name="stageId" defaultValue={c.stage_id ?? ""}>
              <option value="">未設定</option>
              {(stages ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </L>
        </ActionForm>
      </Panel>

      {canOrders ? (
        <Section title="案件" aside={orders?.length ? `${orders.length} 件` : undefined}>
          <Panel>
            {!orders?.length ? <p className="m-0 px-5 md:px-6 py-4 text-[14px] text-muted-foreground">還沒有案件。</p> : (
              <ul className="m-0 p-0 list-none">
                {orders.map((o) => (
                  <li key={o.id} className="border-b border-border last:border-b-0">
                    <Link href={`/app/${slug}/order/${o.id}`} className="flex items-center justify-between gap-4 px-5 md:px-6 py-3 hover:bg-hover state-transition focus-ring">
                      <span className="flex flex-col gap-0.5 min-w-0">
                        <span className="font-medium [overflow-wrap:anywhere]">{o.title || o.code}</span>
                        <span className="text-[13px] text-muted-foreground flex flex-wrap items-center gap-x-3">{o.signed_on ? `${formatDate(o.signed_on)} 簽約` : o.code}<Status kind={ORDER_STATUS[o.status]?.tone ?? "muted"}>{ORDER_STATUS[o.status]?.label ?? o.status}</Status></span>
                      </span>
                      <span className="shrink-0 tabular-nums font-semibold">{formatMoney(o.total)}</span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </Section>
      ) : null}

      <Section title="追蹤任務" aside="這階段只提醒你自己，不會自動傳訊息給客人">
        <Panel>
          {openTasks.map((t) => (
            <div key={t.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
              <span className="flex flex-col min-w-0">
                <span className="font-medium">{t.title}</span>
                <span className="text-[13px] text-muted-foreground">
                  {t.due_on < today ? <span className="text-warn">逾期 {formatDate(t.due_on)}</span> : formatDate(t.due_on)}{t.channel ? `・${chName.get(t.channel)}` : ""}
                </span>
              </span>
              <span className="flex gap-2">
                <ActionForm action={setTaskStatus} hidden={{ slug, id: t.id, status: "done" }} submit="完成" />
                <ActionForm action={setTaskStatus} hidden={{ slug, id: t.id, status: "cancelled" }} submit="取消" kind="ghost" />
              </span>
            </div>
          ))}
          <div className="px-5 md:px-6 py-4">
            <ActionForm action={addTask} hidden={{ slug, customerId: id }} submit="新增追蹤" inline resetOnSuccess>
              <L label="要做什麼" className="md:w-64"><Input name="title" required maxLength={120} placeholder="問看看要不要方案三" /></L>
              <L label="哪一天" className="md:w-40"><Input name="dueOn" type="date" required defaultValue={today} /></L>
              <L label="用哪個管道" className="md:w-36">
                <Select name="channel" defaultValue=""><option value="">不指定</option>{(channels ?? []).map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</Select>
              </L>
            </ActionForm>
          </div>
          {closedTasks.length ? (
            <details className="px-5 md:px-6 py-3 border-t border-border">
              <summary className="text-[13px] text-muted-foreground cursor-pointer">已完成或取消（{closedTasks.length}）</summary>
              <ul className="m-0 mt-2 p-0 list-none flex flex-col gap-1.5">
                {closedTasks.map((t) => (
                  <li key={t.id} className="text-[13px] flex flex-wrap gap-2">
                    {t.status === "done" ? <Status kind="ok">已完成</Status> : <Status kind="muted">已取消</Status>}
                    <span>{t.title}</span>
                    {t.cancel_reason ? <span className="text-muted-foreground">（{t.cancel_reason}）</span> : null}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </Panel>
      </Section>

      <Section title="聯絡管道" aside="同一帳號只能屬於一位客人；暱稱只用來顯示">
        <Panel>
          {(ids ?? []).map((x) => (
            <div key={x.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
              <span className="flex flex-col min-w-0">
                <span className="font-medium">{chName.get(x.channel)}{x.display_name ? `・${x.display_name}` : ""}</span>
                <span className="text-[13px] text-muted-foreground font-mono">{x.external_id ?? "（沒有帳號，只記暱稱）"}</span>
              </span>
              <span className="flex items-center gap-2">
                {x.status === "unlinked" ? <Status kind="muted">已解除</Status> : null}
                <ActionForm action={setIdentityStatus} hidden={{ slug, id: x.id, status: x.status === "active" ? "unlinked" : "active" }} submit={x.status === "active" ? "解除綁定" : "重新綁定"} kind="ghost" />
              </span>
            </div>
          ))}
          <div className="px-5 md:px-6 py-4">
            <ActionForm action={addIdentity} hidden={{ slug, customerId: id }} submit="綁定" inline resetOnSuccess>
              <L label="管道" className="md:w-36">
                <Select name="channel" required defaultValue="line">{(channels ?? []).map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</Select>
              </L>
              <L label="帳號" className="md:w-56"><Input name="externalId" maxLength={200} autoCapitalize="off" placeholder="IG 帳號、電話、LINE ID" /></L>
              <L label="暱稱" className="md:w-40"><Input name="displayName" maxLength={80} /></L>
            </ActionForm>
          </div>
        </Panel>
      </Section>

      {(inbox ?? []).length ? (
        <Section title="粉專對話" aside="FB、IG 私訊（只讀）">
          <Panel>
            <ul className="m-0 p-0 list-none">
              {(inbox ?? []).map((x) => (
                <li key={x.id} className="border-b border-border last:border-b-0">
                  <Link href={`${base}/inbox/${x.id}`} className="flex flex-wrap items-center justify-between gap-2 px-5 md:px-6 py-3 hover:bg-hover">
                    <span className="font-medium">{x.platform === "instagram" ? "IG" : "FB"}・{x.contact_name || "（沒有名稱）"}</span>
                    <span className="text-[13px] text-muted-foreground tabular-nums">{x.last_direction === "in" ? "客人最後傳・" : ""}{x.last_message_at ? formatDateTime(x.last_message_at) : ""}・{x.message_count} 則</span>
                  </Link>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      ) : null}

      <Section fold title="聯絡同意" aside="撤回後，這個管道的待辦追蹤會自動取消">
        <Panel>
          {consentChannels.length === 0 ? <p className="m-0 px-5 md:px-6 pt-4 text-[13px] text-muted-foreground">還沒有紀錄。</p> : null}
          {consentChannels.map((ch) => {
            const now = consentNow.get(ch);
            return (
              <div key={ch} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border">
                <span className="flex flex-col">
                  <span className="font-medium">{chName.get(ch)}</span>
                  <span className="text-[13px]">
                    {!now ? <Status kind="muted">未記錄</Status> : now.status === "granted" ? <Status kind="ok">同意聯絡</Status> : <Status kind="danger">已撤回</Status>}
                    {now ? <span className="text-muted-foreground">　{formatDateTime(now.created_at)}{now.source ? `・${now.source}` : ""}</span> : null}
                  </span>
                </span>
                <ActionForm action={recordConsent} hidden={{ slug, customerId: id, channel: ch, status: now?.status === "granted" ? "revoked" : "granted" }}
                  submit={now?.status === "granted" ? "記錄撤回" : "記錄同意"} kind={now?.status === "granted" ? "danger" : "secondary"} />
              </div>
            );
          })}
          <div className="px-5 md:px-6 py-4">
            <ActionForm action={recordConsent} hidden={{ slug, customerId: id }} submit="記錄" inline resetOnSuccess>
              <L label="管道" className="md:w-36"><Select name="channel" defaultValue="line">{(channels ?? []).map((x) => <option key={x.key} value={x.key}>{x.name}</option>)}</Select></L>
              <L label="狀態" className="md:w-32"><Select name="status" defaultValue="granted"><option value="granted">同意</option><option value="revoked">撤回</option></Select></L>
              <L label="怎麼知道的" className="md:w-64"><Input name="source" maxLength={120} placeholder="客人在 LINE 說可以傳優惠給他" /></L>
            </ActionForm>
          </div>
        </Panel>
      </Section>

      <Section fold title="時間軸與備註" aside={events?.length ? `${events.length} 筆` : undefined}>
        <Panel>
          <div className="px-5 md:px-6 py-4 border-b border-border">
            <ActionForm action={addNote} hidden={{ slug, customerId: id }} submit="新增備註" resetOnSuccess>
              <Textarea name="summary" required maxLength={2000} placeholder="例：客人想先看作品，下週再約" aria-label="備註" />
            </ActionForm>
          </div>
          <ol className="m-0 p-0 list-none">
            {(events ?? []).map((e) => (
              <li key={e.id} className="grid grid-cols-[52px_minmax(0,1fr)] gap-3 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                <span className="text-[12px] text-muted-foreground pt-0.5">{KIND_LABEL[e.kind] ?? e.kind}</span>
                <span className="flex flex-col min-w-0">
                  <span className="whitespace-pre-wrap break-words">{e.summary}</span>
                  <span className="text-[12px] text-muted-foreground">{formatDateTime(e.created_at)}</span>
                </span>
              </li>
            ))}
          </ol>
        </Panel>
      </Section>

      <Section fold title="編輯基本資料">
        <Panel className="px-5 md:px-6 py-5">
          <ActionForm action={updateCustomer} hidden={{ slug, id }} submit="儲存">
            <div className="grid gap-3 md:grid-cols-3">
              <L label="姓名"><Input name="name" required maxLength={80} defaultValue={c.name} /></L>
              <L label="公司／店名"><Input name="company" maxLength={80} defaultValue={c.company} /></L>
              <L label="來源"><Input name="source" maxLength={40} defaultValue={c.source} /></L>
              <L label="電話"><Input name="phone" maxLength={30} defaultValue={c.phone} /></L>
              <L label="Email"><Input name="email" type="email" maxLength={120} defaultValue={c.email} /></L>
              <L label="狀態"><Select name="status" defaultValue={c.status}><option value="active">往來中</option><option value="archived">封存</option></Select></L>
            </div>
            <L label="備註"><Textarea name="note" maxLength={2000} defaultValue={c.note} /></L>
          </ActionForm>
        </Panel>
      </Section>
    </>
  );
}
