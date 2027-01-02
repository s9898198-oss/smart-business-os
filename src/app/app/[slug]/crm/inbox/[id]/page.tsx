import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, dayKey, dayLabel, formatDateTime, formatTime } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { cn } from "@/lib/cn";
import { linkThreadCustomer, updateThread } from "../actions";
import { PLATFORM_LABEL, STAGE_LABEL } from "../labels";
import { translator } from "@/lib/i18n";
import { getLang } from "@/lib/i18n/server";
import { customerWord } from "@/lib/industry/layout";

const PAGE = 300;

export default async function InboxThreadPage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ all?: string }> }) {
  const { slug, id } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "crm");
  const lang = await getLang();
  const tr = translator(lang);
  const w = tr(customerWord(gate.ctx)); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/crm/inbox`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title={tr("粉專訊息")} /></div><Panel><EmptyState title={tr(gate.title)} body={tr(gate.body)} /></Panel></>);
  const { ctx } = gate;
  const supabase = await createClient();
  const t = ctx.tenant.id;
  const { data: th } = await supabase.from("inbox_threads").select("id, platform, contact_name, stage, quoted_at, handoff_at, followed_up, note, last_message_at, last_direction, last_in_at, last_out_at, message_count, customer_id, legacy_ref, created_at, customers!inbox_threads_tenant_id_customer_id_fkey(name)")
    .eq("tenant_id", t).eq("id", id).maybeSingle();
  if (!th) notFound();
  const all = sp.all === "1";
  let mq = supabase.from("inbox_messages").select("id, direction, body, sent_at, by_system, deleted_at").eq("tenant_id", t).eq("thread_id", id).order("sent_at", { ascending: false }).order("created_at", { ascending: false });
  if (!all) mq = mq.limit(PAGE);
  const [{ data: msgsDesc }, { data: customers }] = await Promise.all([
    mq,
    supabase.from("customers").select("id, name, company").eq("tenant_id", t).eq("status", "active").order("updated_at", { ascending: false }).limit(300),
  ]);
  const msgs = [...(msgsDesc ?? [])].reverse();
  const groups: { key: string; items: typeof msgs }[] = [];
  for (const m of msgs) {
    const k = dayKey(m.sent_at);
    if (groups.at(-1)?.key !== k) groups.push({ key: k, items: [] });
    groups.at(-1)!.items.push(m);
  }
  const c = (Array.isArray(th.customers) ? th.customers[0] : th.customers) as { name: string } | null;
  const waiting = th.last_direction === "in" && (th.stage === "open" || th.stage === "later");

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader back={{ href: base, label: tr("粉專訊息") }} title={th.contact_name || tr("（沒有名稱）")}
          description={`${tr("{app} 私訊・{n} 則", { app: PLATFORM_LABEL[th.platform], n: th.message_count })}${th.last_message_at ? tr("・最後一則 {at}", { at: formatDateTime(th.last_message_at) }) : ""}`} />
      </div>
      <div className="px-5 md:px-0"><Notice kind="info">{tr("只讀：BOS 這一版不會回覆或追訪客人。要回覆請照舊在均祐企業或 Meta 收件匣，避免兩邊重複發訊息。")}</Notice></div>

      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_20rem] md:items-start">
        <Section title={tr("對話")} aside={waiting ? <Status kind="warn">{tr("客人在等回覆")}</Status> : undefined}>
          <Panel className="px-4 md:px-6 py-4">
            {!all && (th.message_count ?? 0) > PAGE ? <p className="m-0 mb-3 text-center text-[13px]"><Link href={`${base}/${id}?all=1`} className="underline underline-offset-4">{tr("顯示較早的 {n} 則", { n: (th.message_count - PAGE).toLocaleString() })}</Link></p> : null}
            {!msgs.length ? <EmptyState title={tr("還沒有訊息")} body={tr("同步或匯入後會出現在這裡。")} /> : (
              <ol className="m-0 p-0 list-none flex flex-col gap-4">
                {groups.map((g) => (
                  <li key={g.key} className="flex flex-col gap-2">
                    <span className="self-center text-[12px] text-muted-foreground">{dayLabel(g.key, undefined, lang)}</span>
                    <ol className="m-0 p-0 list-none flex flex-col gap-1.5">
                      {g.items.map((m) => (
                        <li key={m.id} className={cn("flex flex-col max-w-[85%] md:max-w-[75%]", m.direction === "out" ? "self-end items-end" : "self-start items-start")}>
                          <span className={cn("px-3.5 py-2 rounded-[16px] text-[15px] leading-relaxed whitespace-pre-wrap break-words", m.direction === "out" ? "bg-foreground text-on-foreground" : "bg-hover text-foreground")}>
                            {m.deleted_at ? <span className="opacity-70 italic">{tr("這則訊息已收回")}</span> : m.body || <span className="opacity-70">{tr("（圖片、貼圖或附件）")}</span>}
                          </span>
                          <span className="text-[11px] text-muted-foreground tabular-nums mt-0.5">{formatTime(m.sent_at)}{m.by_system ? tr("・系統自動送出") : ""}</span>
                        </li>
                      ))}
                    </ol>
                  </li>
                ))}
              </ol>
            )}
          </Panel>
        </Section>

        <div className="flex flex-col gap-6">
          <Section title={tr("追蹤")}>
            <Panel className="px-5 py-4">
              <ActionForm action={updateThread} hidden={{ slug, id }} submit={tr("儲存")}>
                <L label={tr("狀態")}>
                  <Select name="stage" defaultValue={th.stage}>{Object.entries(STAGE_LABEL).map(([k, v]) => <option key={k} value={k}>{tr(v)}</option>)}</Select>
                </L>
                <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="followedUp" defaultChecked={th.followed_up} className="size-4" />{tr("已經追蹤過")}</label>
                <L label={tr("備註")}><Textarea name="note" defaultValue={th.note} maxLength={2000} /></L>
              </ActionForm>
              <dl className="m-0 mt-4 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[13px]">
                <dt className="text-muted-foreground">{tr("已報價")}</dt><dd className="m-0">{th.quoted_at ? formatDateTime(th.quoted_at) : tr("還沒")}</dd>
                <dt className="text-muted-foreground">{tr("轉真人")}</dt><dd className="m-0">{th.handoff_at ? formatDateTime(th.handoff_at) : tr("沒有")}</dd>
                <dt className="text-muted-foreground">{tr("客人最後傳")}</dt><dd className="m-0">{th.last_in_at ? formatDateTime(th.last_in_at) : "—"}</dd>
                <dt className="text-muted-foreground">{tr("我們最後傳")}</dt><dd className="m-0">{th.last_out_at ? formatDateTime(th.last_out_at) : "—"}</dd>
                {th.legacy_ref ? <><dt className="text-muted-foreground">{tr("來源")}</dt><dd className="m-0">{tr("從均祐企業搬過來")}</dd></> : null}
              </dl>
            </Panel>
          </Section>

          <Section title={tr("對應{w}", { w })}>
            <Panel className="px-5 py-4">
              {c ? <p className="m-0 mb-3 text-[14px]">{tr("目前：")}<Link href={`/app/${slug}/crm/${th.customer_id}`} className="font-medium underline underline-offset-4">{c.name}</Link></p> : <p className="m-0 mb-3 text-[13px] text-muted-foreground">{tr("還沒對應。私訊的人不會自動算成{w}，成交後再在這裡新增或對應；對應後，{w}頁會加上這個 {app} 帳號。", { w, app: PLATFORM_LABEL[th.platform] })}</p>}
              <ActionForm action={linkThreadCustomer} hidden={{ slug, id }} submit={tr(c ? "更改" : "對應")}>
                <L label={w}>
                  <Select name="customerId" defaultValue={th.customer_id ?? "__new"}>
                    <option value="__new">{tr("＋ 新增一位{w}", { w })}</option>
                    {c ? <option value="">{tr("（取消對應）")}</option> : null}
                    {(customers ?? []).map((x) => <option key={x.id} value={x.id}>{x.name}{x.company ? `・${x.company}` : ""}</option>)}
                  </Select>
                </L>
                {!c ? <L label={tr("新{w}名稱", { w })} hint={tr("選「新增一位{w}」時才會用到", { w })}><Input name="newName" defaultValue={th.contact_name} maxLength={80} /></L> : null}
              </ActionForm>
            </Panel>
          </Section>
        </div>
      </div>
    </>
  );
}
