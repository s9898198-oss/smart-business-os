import Link from "next/link";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, Tag, formatDateTime } from "@/components/ui/misc";
import { Input } from "@/components/ui/field";
import { ActionForm } from "@/components/ui/action-form";
import { LinkPending } from "@/components/ui/link-pending";
import { cn } from "@/lib/cn";
import { META_PLATFORMS, inboxConfig, metaStale, syncMeta } from "@/lib/inbox/sync";
import { setMetaSync, syncInboxNow } from "./actions";
import { ImportPanel } from "./import-panel";
import { PLATFORM_LABEL, STAGE_LABEL } from "./labels";
import { customerWord } from "@/lib/industry/layout";
import { InboxVolumeSection } from "@/components/inbox-volume";
import { translator } from "@/lib/i18n";
import { getLang } from "@/lib/i18n/server";
import { loadInboxVolume } from "@/lib/inbox/volume";

const FILTERS = [
  ["", "全部"], ["waiting", "客人在等回覆"], ["quoted", "已報價"], ["handoff", "轉真人"],
  ["later", "約好改天"], ["won", "已成交"], ["lost", "已拒絕"], ["stop", "不要再聯絡"],
] as const;

export default async function InboxPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ f?: string; q?: string; period?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "crm");
  const lang = await getLang();
  const tr = translator(lang);
  const w = tr(customerWord(gate.ctx)); // 美業叫「顧客」，其他產業維持「客戶」（產業設定檔 apply_labels）
  const base = `/app/${slug}/crm/inbox`;
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title={tr("粉專訊息")} description={tr("FB、IG 私訊。這一版只讀：不會從 BOS 回覆或追訪客人，回覆請照舊在均祐企業或 Meta 收件匣。")} actions={<Link href={`/app/${slug}/crm`} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">{tr("回客戶")}</Link>} /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={tr(gate.title)} body={tr(gate.body)} /></Panel></>);
  const { ctx } = gate;
  const cfg = inboxConfig();
  const mine = cfg.tenantSlug === ctx.tenant.slug;
  const canImport = mine && ctx.permissions.has("settings.manage");
  // 商家自己用官方授權連結的 IG（串接管理）：只讀狀態，伺服器端查、明確帶商家編號
  const { data: igLink } = await createAdminClient().from("tenant_integrations").select("status, account_name").eq("tenant_id", ctx.tenant.id).eq("provider", "instagram").neq("status", "disconnected").maybeSingle();

  const supabase = await createClient();
  const t = ctx.tenant.id;
  const { data: switches } = await supabase.from("social_provider_settings").select("provider, sync_enabled").eq("tenant_id", t).in("provider", META_PLATFORMS);
  const isOn = (p: string) => !!switches?.find((x) => x.provider === p)?.sync_enabled;
  const canSwitch = ctx.permissions.has("settings.manage");

  // 開頁面時，打開同步的平台距離上次超過 2 分鐘就在背景讀新訊息（不擋畫面）；FB、IG 都暫停就不打 API
  if (mine && cfg.token && META_PLATFORMS.some(isOn)) {
    after(async () => {
      const admin = createAdminClient();
      if (await metaStale(admin, t, 2)) await syncMeta(admin, t);
    });
  }

  const f = FILTERS.some(([k]) => k === sp.f) ? sp.f ?? "" : "";
  const q = (sp.q ?? "").trim().slice(0, 60);
  // 訊息統計的期間：換篩選或搜尋時一起帶著，不會跳回「今天」
  const period = typeof sp.period === "string" && /^(today|week|month|all)$/.test(sp.period) ? sp.period : "";

  let list = supabase.from("inbox_threads").select("id, platform, contact_name, stage, quoted_at, handoff_at, followed_up, last_message_at, last_direction, last_preview, message_count, customer_id, customers!inbox_threads_tenant_id_customer_id_fkey(name)")
    .eq("tenant_id", t).order("last_message_at", { ascending: false, nullsFirst: false }).limit(200);
  if (f === "waiting") list = list.eq("last_direction", "in").in("stage", ["open", "later"]);
  else if (f === "quoted") list = list.not("quoted_at", "is", null);
  else if (f === "handoff") list = list.not("handoff_at", "is", null);
  else if (f) list = list.eq("stage", f);
  let hits: number | null = null;
  if (q) {
    const like = `%${q.replace(/[\\%_,()]/g, " ")}%`;
    const { data: m } = await supabase.from("inbox_messages").select("thread_id").eq("tenant_id", t).ilike("body", like).order("sent_at", { ascending: false }).limit(1000);
    const ids = [...new Set((m ?? []).map((x) => x.thread_id))];
    hits = ids.length;
    list = ids.length ? list.or(`contact_name.ilike.${like},id.in.(${ids.slice(0, 150).join(",")})`) : list.ilike("contact_name", like);
  }
  // 業主 12/17：上方原本的「客人在等回覆／已報價／轉真人／全部對話」換成跟報價與案件頁同一塊「訊息統計」
  const canOrders = ctx.activeModules.has("order") && ctx.permissions.has("module.order");
  const [{ data: threads }, volume, { data: runs }] = await Promise.all([
    list, loadInboxVolume(supabase, ctx, sp.period),
    supabase.from("inbox_sync_runs").select("source, platform, started_at, finished_at, ok, error, note, messages_added, threads, messages_read, cutoff").eq("tenant_id", t).order("started_at", { ascending: false }).limit(30),
  ]);
  const latest = (src: string, p: string) => (runs ?? []).find((r) => r.source === src && r.platform === p);
  const lastFail = (runs ?? []).find((r) => r.source === "meta" && r.platform === "");
  const legacy = latest("legacy", "");

  return (
    <>
      {header}
      {igLink ? <div className="px-5 md:px-0"><Notice kind={igLink.status === "connected" ? "ok" : "warn"}>IG @{igLink.account_name} {tr(igLink.status === "connected" ? "已連結，新私訊會即時進來" : "連線失效，請老闆到「串接管理」重新授權")}</Notice></div>
        : !mine ? <div className="px-5 md:px-0"><Notice kind="info">{tr("還沒接上 IG 私訊。")}{ctx.permissions.has("integrations.manage") ? <>{tr("到")} <Link href={`/app/${slug}/integrations`} className="underline">{tr("串接管理")}</Link> {tr("按「連結 Instagram」就能開始接收。")}</> : tr("請老闆到「串接管理」連結 Instagram。")}</Notice></div> : null}

      {volume ? <InboxVolumeSection volume={volume} slug={slug} canOrders={canOrders} lang={lang} inboxQuery={Object.fromEntries(Object.entries({ f, q }).filter(([, v]) => v))} /> : null}

      <Section title={tr("對話")}>
        <form className="flex gap-2 px-5 md:px-0 mb-3" action={base}>
          {f ? <input type="hidden" name="f" value={f} /> : null}
          {period ? <input type="hidden" name="period" value={period} /> : null}
          <Input name="q" defaultValue={q} placeholder={tr("搜尋名字或對話內容")} aria-label={tr("搜尋")} className="max-w-sm" />
          <button className="h-11 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">{tr("搜尋")}</button>
        </form>
        <div className="flex gap-2 overflow-x-auto px-5 md:px-0 pb-2">
          {FILTERS.map(([k, label]) => {
            const qs = new URLSearchParams({ ...(k ? { f: k } : {}), ...(q ? { q } : {}), ...(period ? { period } : {}) }).toString();
            const href = `${base}${qs ? `?${qs}` : ""}`;
            return <Link key={k} href={href} className={cn("inline-flex items-center h-9 px-3.5 rounded-full border text-[13px] whitespace-nowrap", f === k ? "bg-foreground text-on-foreground border-foreground" : "bg-surface border-border hover:bg-hover")}>{tr(label)}<LinkPending /></Link>;
          })}
        </div>
        {q ? <p className="m-0 mb-2 px-5 md:px-0 text-[13px] text-muted-foreground">{tr("「{q}」：名字或內容符合的對話 {n} 串", { q, n: (threads ?? []).length })}{hits !== null && hits > 150 ? tr("（內容符合太多，只列最近的前 150 串）") : ""}</p> : null}
        <Panel>
          {!(threads ?? []).length ? <EmptyState title={tr(q || f ? "沒有符合的對話" : "還沒有對話")} body={tr(q || f ? "換個條件試試看。" : "到「串接管理」連結 Instagram，客人傳來的新私訊就會出現在這裡。")} /> : (
            <ul className="m-0 p-0 list-none">
              {(threads ?? []).map((x) => {
                const c = (Array.isArray(x.customers) ? x.customers[0] : x.customers) as { name: string } | null;
                const waitingNow = x.last_direction === "in" && (x.stage === "open" || x.stage === "later");
                return (
                  <li key={x.id} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/${x.id}`} className="grid gap-1 px-5 md:px-6 py-3 hover:bg-hover md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                      <span className="flex flex-col gap-0.5 min-w-0">
                        <span className="flex items-center gap-2 min-w-0">
                          <span className="font-medium truncate">{x.contact_name || tr("（沒有名稱）")}</span>
                          <Tag>{PLATFORM_LABEL[x.platform]}</Tag>
                          {c ? <span className="text-[13px] text-muted-foreground truncate">{w}{tr("：")}{c.name}</span> : null}
                        </span>
                        <span className="text-[13px] text-muted-foreground truncate">{x.last_direction === "out" ? tr("我們：") : ""}{x.last_preview || tr(!x.last_direction && x.message_count ? "這則訊息已收回" : "（沒有文字，可能是圖片或貼圖）")}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end text-[13px]">
                        {waitingNow ? <Status kind="warn">{tr("客人在等回覆")}</Status> : null}
                        {x.stage !== "open" ? <Status kind={x.stage === "won" ? "ok" : "muted"}>{tr(STAGE_LABEL[x.stage])}</Status> : null}
                        {x.quoted_at ? <Status kind="ink">{tr("已報價")}</Status> : null}
                        {x.handoff_at ? <Status kind="danger">{tr("轉真人")}</Status> : null}
                        <span className="text-muted-foreground tabular-nums">{x.last_message_at ? formatDateTime(x.last_message_at) : ""}・{tr("{n} 則", { n: x.message_count })}</span>
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title={tr("同步狀態")} aside={tr("打開同步的平台，打開這頁時超過 2 分鐘會自動讀新訊息")}>
        <Panel className="px-5 md:px-6 py-4">
          <ul className="m-0 p-0 list-none grid gap-3 text-[14px]">
            {META_PLATFORMS.map((p) => {
              const r = latest("meta", p);
              const on = isOn(p);
              return (
                <li key={p} className="grid gap-2 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <span className="flex flex-col gap-0.5 min-w-0">
                    <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{tr(p === "facebook" ? "FB 粉專私訊" : "IG 私訊")}</span>{on ? <Status kind="ok">{tr("同步中")}</Status> : <Status kind="muted">{tr("已暫停同步")}</Status>}</span>
                    {!on ? <span className="text-[13px] text-muted-foreground">{tr("不會連到 Meta 讀這個平台，已經讀進來的對話都保留")}</span>
                      : !r ? <span className="text-[13px] text-muted-foreground">{tr(cfg.token && mine ? "還沒同步過" : "未設定權杖")}</span>
                      : r.ok ? <span className="text-[13px] text-muted-foreground">最新同步 {formatDateTime(r.finished_at ?? r.started_at)}・新增 {r.messages_added} 則{r.note ? `・${r.note}` : ""}</span>
                      : <span className="text-[13px] text-danger">{formatDateTime(r.started_at)} 同步失敗：{r.error}</span>}
                  </span>
                  {canSwitch ? <ActionForm action={setMetaSync} hidden={{ slug, provider: p, on: on ? "0" : "1" }} submit={tr(on ? "暫停同步" : "開啟同步")} inline /> : null}
                </li>
              );
            })}
            {lastFail && !lastFail.ok && (!latest("meta", "facebook") || lastFail.started_at > latest("meta", "facebook")!.started_at) ? <li><Status kind="danger">{formatDateTime(lastFail.started_at)} 同步失敗：{lastFail.error}</Status></li> : null}
            <li className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{tr("均祐企業舊對話")}</span>
              {legacy ? <span className="text-muted-foreground">{formatDateTime(legacy.started_at)} 匯入・{legacy.note}{legacy.cutoff ? `・資料到 ${formatDateTime(legacy.cutoff)}` : ""}</span> : <Status kind="muted">{tr("還沒匯入")}</Status>}
            </li>
          </ul>
          {mine && cfg.token && META_PLATFORMS.some(isOn) ? <div className="mt-3"><ActionForm action={syncInboxNow} hidden={{ slug }} submit="立即同步（只讀）" /></div> : null}
        </Panel>
      </Section>

      {canImport ? (
        <Section title="匯入均祐企業舊對話" aside="只有老闆看得到；重複匯入不會多出訊息">
          <Panel className="px-5 md:px-6 py-4">
            <p className="m-0 mb-3 text-[13px] text-muted-foreground">從均祐企業備份複本匯出的粉專訊息檔。選好檔案就會開始，完成後直接顯示兩邊數字核對。檔案裡有客人的對話，匯入完可以刪掉；AI 草稿不會匯入。</p>
            <ImportPanel slug={slug} />
          </Panel>
        </Section>
      ) : null}
    </>
  );
}
