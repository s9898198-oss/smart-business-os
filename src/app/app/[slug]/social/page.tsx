import Link from "next/link";
import { after } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, StatStrip, Status, formatDate, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { Select } from "@/components/ui/field";
import { ActionForm } from "@/components/ui/action-form";
import { caseAlert, postTarget, taipeiDay } from "@/lib/social/alerts";
import { PROVIDERS, socialConfig, syncEnabled } from "@/lib/social/sync";
import { linkAccount, setProviderSync, syncNow } from "./actions";

const PROVIDER: Record<string, string> = { postforme: "Post for Me", buffer: "Buffer" };
const POST_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "danger" | "muted" | "ink" }> = {
  draft: { label: "草稿", tone: "muted" }, scheduled: { label: "已排程", tone: "ink" }, processing: { label: "發布中", tone: "warn" },
  published: { label: "已發布", tone: "ok" }, partial: { label: "部分失敗", tone: "danger" }, failed: { label: "失敗", tone: "danger" }, unknown: { label: "待核對", tone: "warn" },
};

type Acc = { id: string; provider: string; platform: string; username: string; status: string; order_id: string | null; missing_since: string | null; last_synced_at: string | null };
type Post = { id: string; provider: string; caption: string; scheduled_at: string | null; status: string; missing_since: string | null; social_post_targets: { account_id: string; result: string; error: string; platform_url: string }[] };

export default async function SocialPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "social");
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={gate.ctx.tenant.name} title="社群排程" description="從 Post for Me、Buffer 讀回帳號、排程與每個帳號的發布結果。這裡只讀，不會建立或重排貼文，真正發文仍由原本的排程執行。"
    actions={gate.ok ? <Link href={`/app/${slug}/social/works`} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">作品檔案</Link> : undefined} /></div>;
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const cfg = socialConfig();
  const configured = cfg.tenantSlug === ctx.tenant.slug && (cfg.keys.postforme || cfg.keys.buffer);

  const supabase = await createClient();
  const { data: settings } = await supabase.from("social_provider_settings").select("provider, sync_enabled, updated_at").eq("tenant_id", ctx.tenant.id);
  const isOn = (p: string) => !!settings?.find((x) => x.provider === p)?.sync_enabled;
  const canSwitch = ctx.permissions.has("settings.manage");

  // 開頁面時，打開同步的平台距離上次超過 10 分鐘就在背景更新（不擋畫面，跟均祐企業一樣）；關掉的平台不打 API
  if (configured && PROVIDERS.some(isOn)) {
    after(async () => { await syncEnabled(createAdminClient(), ctx.tenant.id, "auto", { staleMinutes: 10 }); });
  }

  const today = todayTaipei();
  const lastOkRun = (p: string) => supabase.from("social_sync_runs").select("provider, started_at, finished_at").eq("tenant_id", ctx.tenant.id).eq("provider", p).eq("ok", true).order("started_at", { ascending: false }).limit(1).maybeSingle();
  const [{ data: accounts }, { data: posts }, { data: runs }, { data: orders }, ...okRuns] = await Promise.all([
    supabase.from("social_accounts").select("id, provider, platform, username, status, order_id, missing_since, last_synced_at").eq("tenant_id", ctx.tenant.id).order("provider").order("username"),
    supabase.from("social_posts").select("id, provider, caption, scheduled_at, status, missing_since, social_post_targets(account_id, result, error, platform_url)").eq("tenant_id", ctx.tenant.id).order("scheduled_at", { ascending: true }).limit(3000),
    supabase.from("social_sync_runs").select("provider, started_at, finished_at, ok, error, accounts, posts").eq("tenant_id", ctx.tenant.id).order("started_at", { ascending: false }).limit(20),
    supabase.from("orders").select("id, title, code, due_on, service_end_on, status, delivered_at, customers!orders_tenant_id_customer_id_fkey(name), order_deliverables(label, target_qty)").eq("tenant_id", ctx.tenant.id).neq("status", "cancelled").order("signed_on", { ascending: false }).limit(300),
    ...PROVIDERS.map(lastOkRun),
  ]);
  const accs = (accounts ?? []) as Acc[];
  const ps = (posts ?? []) as Post[];
  const accName = new Map(accs.map((a) => [a.id, `${a.username || "（未命名）"}`]));
  const postsByAcc = new Map<string, Post[]>();
  for (const p of ps) for (const t of p.social_post_targets) postsByAcc.set(t.account_id, [...(postsByAcc.get(t.account_id) ?? []), p]);
  const orderName = (o: { title: string; code: string; customers: unknown }) => {
    const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null;
    return `${c?.name ?? ""}・${o.title || o.code}`;
  };
  const latest = (p: string) => (runs ?? []).find((r) => r.provider === p);

  // 每個案件：綁定帳號的貼文（一篇投多帳號只算一篇）
  const caseRows = (orders ?? []).map((o) => {
    const linked = accs.filter((a) => a.order_id === o.id);
    if (!linked.length) return null;
    const list = linked.flatMap((a) => postsByAcc.get(a.id) ?? []);
    const target = postTarget((o.order_deliverables ?? []) as { label: string; target_qty: number }[]);
    return { o, linked, target, a: caseAlert({ id: o.id, service_end_on: o.service_end_on, due_on: o.due_on, target }, list) };
  }).filter((x): x is NonNullable<typeof x> => !!x);
  const warnings = caseRows.filter((r) => r.a.beyond || r.a.shortfall || r.a.failed);

  const upcoming = ps.filter((p) => p.scheduled_at && taipeiDay(p.scheduled_at) >= today && !p.missing_since && ["scheduled", "processing"].includes(p.status)).slice(0, 15);
  const problems = ps.filter((p) => ["failed", "partial", "unknown"].includes(p.status) || p.missing_since).slice(-15).reverse();
  const count = (s: string) => ps.filter((p) => p.status === s && !p.missing_since).length;

  return (
    <>
      {header}
      {!configured ? <div className="px-5 md:px-0"><Notice kind="info">這家商家還沒接上社群排程讀取。需要在伺服器設定 SOCIAL_SYNC_TENANT_SLUG、POSTFORME_API_KEY、BUFFER_API_KEY（只有平台管理員能設定，金鑰不會出現在畫面上）。</Notice></div> : null}

      <Section title="同步狀態" aside="打開同步的平台，每次打開這頁超過 10 分鐘會自動更新">
        <Panel>
          <ul className="m-0 p-0 list-none text-[14px]">
            {PROVIDERS.map((p) => {
              const r = latest(p);
              const lastOk = okRuns.map((x) => x.data).find((x) => x?.provider === p);
              const on = isOn(p);
              return (
                <li key={p} className="grid gap-2 px-5 md:px-6 py-3.5 border-b border-border md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <span className="flex flex-col gap-0.5 min-w-0">
                    <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{PROVIDER[p]}</span>
                      {on ? <Status kind="ok">同步中</Status> : <Status kind="muted">已暫停同步</Status>}{on && !cfg.keys[p] ? <Status kind="warn">伺服器未設定金鑰</Status> : null}</span>
                    <span className="text-[13px] text-muted-foreground">
                      {!on ? `不會連到 ${PROVIDER[p]}，已經讀進來的帳號和貼文都保留${lastOk ? `（資料停在 ${formatDateTime(lastOk.finished_at ?? lastOk.started_at)}）` : ""}`
                        : !r ? "還沒同步過"
                        : r.ok ? `最新同步 ${formatDateTime(r.finished_at ?? r.started_at)}・${r.accounts} 個帳號、${r.posts} 篇`
                        : null}
                    </span>
                    {on && r && !r.ok ? <span className="text-[13px] text-danger">{formatDateTime(r.started_at)} 同步失敗：{r.error}{lastOk ? `。畫面上是 ${formatDateTime(lastOk.finished_at ?? lastOk.started_at)} 的資料` : ""}</span> : null}
                  </span>
                  {canSwitch ? (
                    <ActionForm action={setProviderSync} hidden={{ slug, provider: p, on: on ? "0" : "1" }} submit={on ? "暫停同步" : "開啟同步"} inline />
                  ) : null}
                </li>
              );
            })}
          </ul>
          {configured && PROVIDERS.some(isOn) ? <div className="px-5 md:px-6 py-3.5"><ActionForm action={syncNow} hidden={{ slug }} submit="立即同步（只讀）" /></div> : null}
        </Panel>
        {canSwitch ? <p className="m-0 mt-2 px-5 md:px-0 text-[13px] text-muted-foreground">每個平台分開同步，一個出錯不會影響其他平台。暫停不會刪除任何資料，隨時可以再打開。</p> : null}
      </Section>

      <StatStrip stats={[
        { label: "已排程", value: count("scheduled") + count("processing") },
        { label: "已發布", value: count("published") },
        { label: "失敗／部分失敗", value: count("failed") + count("partial"), tone: count("failed") + count("partial") ? "danger" : undefined },
        { label: "待核對", value: count("unknown") + ps.filter((p) => p.missing_since).length, tone: count("unknown") ? "warn" : undefined },
      ]} />

      <Section title="案件提醒" aside="排超過服務期、篇數不夠、發布失敗">
        <Panel>
          {!caseRows.length ? <EmptyState title="還沒有帳號綁定案件" body="在下方「帳號」把每個帳號選到對應的案件，就會開始檢查排程有沒有超過服務期、篇數夠不夠。" /> : (
            <ul className="m-0 p-0 list-none">
              {caseRows.map(({ o, linked, target, a }) => (
                <li key={o.id} className="border-b border-border last:border-b-0 px-5 md:px-6 py-3.5 grid gap-1.5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <span className="flex flex-col gap-0.5 min-w-0">
                    <Link href={`/app/${slug}/order/${o.id}`} className="font-medium hover:underline underline-offset-4">{orderName(o)}</Link>
                    <span className="text-[13px] text-muted-foreground">{linked.map((l) => l.username).join("、")}・{o.service_end_on ? `服務到 ${formatDate(o.service_end_on)}` : "案件還沒填服務月數"}{a.lastAt ? `・最後一篇 ${formatDate(a.lastAt)}` : ""}</span>
                  </span>
                  <span className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end text-[14px]">
                    {a.beyond ? <Status kind="danger">{a.beyond} 篇排到服務期之後</Status> : null}
                    {a.shortfall ? <Status kind="danger">服務期內只排了 {a.planned}／{target}</Status> : null}
                    {a.failed ? <Status kind="danger">{a.failed} 篇發布失敗</Status> : null}
                    {!a.beyond && !a.shortfall && !a.failed ? <Status kind="ok">已排 {a.planned}{target ? `／${target}` : ""}・已發布 {a.published}</Status> : null}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        {warnings.length ? <p className="m-0 mt-2 px-5 md:px-0 text-[13px] text-muted-foreground">要重排請到 Post for Me 或 Buffer 原本的地方操作，下次同步就會更新這裡。</p> : null}
      </Section>

      <Section title="帳號" aside="選對應的案件">
        <Panel>
          {!accs.length ? <EmptyState title="還沒有帳號" body="同步後，Post for Me、Buffer 上的帳號會出現在這裡。" /> : (
            <ul className="m-0 p-0 list-none">
              {accs.map((a) => {
                const list = postsByAcc.get(a.id) ?? [];
                const pub = list.filter((p) => p.status === "published").length;
                const sch = list.filter((p) => ["scheduled", "processing"].includes(p.status)).length;
                const fail = list.filter((p) => p.social_post_targets.some((t) => t.account_id === a.id && t.result === "failed")).length;
                return (
                  <li key={a.id} className="border-b border-border last:border-b-0 px-5 md:px-6 py-3.5 grid gap-2 md:grid-cols-[minmax(0,1fr)_minmax(0,18rem)] md:items-center">
                    <span className="flex flex-col gap-0.5 min-w-0">
                      <span className="font-medium">{a.username || "（未命名帳號）"}<span className="text-muted-foreground font-normal">・{a.platform || "?"}・{PROVIDER[a.provider]}</span></span>
                      <span className="text-[13px] text-muted-foreground">已發布 {pub}・排程中 {sch}{fail ? `・失敗 ${fail}` : ""}{a.missing_since ? "・平台上已找不到這個帳號，待查" : ""}</span>
                    </span>
                    <ActionForm action={linkAccount} hidden={{ slug, id: a.id }} submit="儲存" inline>
                      <Select name="orderId" defaultValue={a.order_id ?? ""} aria-label="對應的案件">
                        <option value="">（還沒對應案件）</option>
                        {(orders ?? []).map((o) => <option key={o.id} value={o.id}>{orderName(o)}</option>)}
                      </Select>
                    </ActionForm>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="接下來要發的貼文" aside="依排程時間">
        <Panel>
          {!upcoming.length ? <EmptyState title="沒有待發的貼文" body="同步後會列出接下來排定的貼文。" /> : (
            <ul className="m-0 p-0 list-none">
              {upcoming.map((p) => <PostRow key={p.id} p={p} accName={accName} />)}
            </ul>
          )}
        </Panel>
      </Section>

      {problems.length ? (
        <Section title="需要注意的貼文" aside="失敗、部分失敗、待核對、平台上找不到">
          <Panel>
            <ul className="m-0 p-0 list-none">{problems.map((p) => <PostRow key={p.id} p={p} accName={accName} />)}</ul>
          </Panel>
        </Section>
      ) : null}
    </>
  );
}

function PostRow({ p, accName }: { p: Post; accName: Map<string, string> }) {
  const st = POST_STATUS[p.status] ?? POST_STATUS.unknown;
  return (
    <li className="border-b border-border last:border-b-0 px-5 md:px-6 py-3 grid gap-1 md:grid-cols-[9rem_minmax(0,1fr)_auto] md:items-center">
      <span className="tabular-nums text-[14px]">{p.scheduled_at ? formatDateTime(p.scheduled_at) : "未排時間"}</span>
      <span className="flex flex-col min-w-0">
        <span className="truncate text-[14px]">{p.caption.split("\n")[0] || "（沒有文案）"}</span>
        <span className="text-[13px] text-muted-foreground truncate">
          {p.social_post_targets.map((t) => `${accName.get(t.account_id) ?? "?"}${t.result === "failed" ? "（失敗）" : t.result === "success" ? "（成功）" : ""}`).join("、")}・{PROVIDER[p.provider]}
        </span>
      </span>
      <span className="flex items-center gap-2 md:justify-end">{p.missing_since ? <Status kind="warn">平台上找不到</Status> : null}<Status kind={st.tone}>{st.label}</Status></span>
    </li>
  );
}
