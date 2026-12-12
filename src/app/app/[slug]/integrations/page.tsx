import Link from "next/link";
import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { ActionForm } from "@/components/ui/action-form";
import { igReady } from "@/lib/integrations/instagram";
import { hasEncryptionKey } from "@/lib/integrations/crypto";
import { disconnectInstagram, setAutoCreate } from "./actions";

const RESULT: Record<string, [kind: "ok" | "error" | "warn", text: string]> = {
  connected: ["ok", "Instagram 已連結，之後客人傳的私訊會自動進到「粉專訊息」。"],
  denied: ["warn", "在 Instagram 授權頁按了取消，沒有連結。"],
  state: ["error", "授權逾時或不是從這裡開始的，請再按一次「連結 Instagram」。"],
  forbidden: ["error", "你的角色沒有「串接管理」權限。"],
  module: ["error", "要先開通「客戶」功能，才能接收 IG 私訊。"],
  not_configured: ["error", "平台還沒設定 Instagram 應用程式，請聯絡我們。"],
  scopes: ["error", "授權時有權限沒勾（IG 基本資料、IG 私訊、粉專清單、粉專通知設定），請按「重新授權」並全部同意。"],
  no_ig: ["error", "授權的粉專沒有連 IG 專業帳號。請先在 IG 設定把帳號切成專業帳號並連到粉專，再重新授權。"],
  multiple: ["error", "授權時選了不只一個 IG 帳號。一家商家接一個 IG，請按「重新授權」只勾一個粉專與 IG。"],
  taken: ["error", "這個 Instagram 帳號已經連結在另一家商家，要先在那一家中斷連結。"],
  failed: ["error", "連結失敗，請稍後再試。原因已記在操作紀錄。"],
};
const STATUS: Record<string, [kind: "ok" | "warn" | "danger" | "muted", text: string]> = {
  connected: ["ok", "已連結"], expired: ["danger", "已失效，請重新授權"], error: ["warn", "連線異常"], disconnected: ["muted", "已中斷"],
};

export default async function IntegrationsPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ ig?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.tenant.name} title="串接管理" description="用官方授權頁連結你自己的社群帳號。BOS 只收訊息、不會替你回覆，權杖加密保存，畫面只顯示末 4 碼。" /></div>;
  if (!ctx.permissions.has("integrations.manage")) return (<>{header}<Panel><EmptyState title="你的角色沒有使用權限" body="串接管理預設只有老闆可以使用。" /></Panel></>);

  const supabase = await createClient();
  const { data: it } = await supabase.from("tenant_integrations")
    .select("status, account_name, page_name, data_access_expires_at, token_last4, token_expires_at, auto_create_customers, last_event_at, last_refresh_at, last_error, last_error_at, connected_at")
    .eq("tenant_id", ctx.tenant.id).eq("provider", "instagram").maybeSingle();
  const ready = igReady() && hasEncryptionKey();
  const crmOn = ctx.activeModules.has("crm");
  const live = it && it.status !== "disconnected";
  const result = sp.ig ? RESULT[sp.ig] : undefined;
  const connectHref = `/api/instagram/oauth/start?slug=${encodeURIComponent(slug)}${it ? "&re=1" : ""}`;
  const st = it ? STATUS[it.status] : undefined;
  const today = todayTaipei();
  const daysLeft = it?.token_expires_at ? Math.round((new Date(it.token_expires_at.slice(0, 10)).getTime() - new Date(today).getTime()) / 86400_000) : null;

  return (
    <>
      {header}
      {result ? <div className="px-5 md:px-0"><Notice kind={result[0]}>{result[1]}</Notice></div> : null}
      <Section title="Instagram 私訊">
        <Panel className="px-5 md:px-6 py-4">
          <div className="grid gap-3 text-[14px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{live ? `@${it.account_name}` : "尚未連結"}</span>
              {st && live ? <Status kind={st[0]}>{st[1]}</Status> : null}
            </div>
            {live ? (
              <ul className="m-0 p-0 list-none grid gap-1 text-[13px] text-muted-foreground">
                {it.page_name ? <li>粉專：{it.page_name}</li> : null}
                <li>連結時間：{it.connected_at ? formatDateTime(it.connected_at) : "—"}・權杖末 4 碼 {it.token_last4 || "—"}</li>
                <li>權杖到期：{it.token_expires_at ? `${formatDateTime(it.token_expires_at)}（剩 ${daysLeft} 天）` : "不會過期（系統每天檢查是否仍有效）"}</li>
                {it.data_access_expires_at ? <li>資料存取權限到期：{formatDateTime(it.data_access_expires_at)}</li> : null}
                <li>最後收到私訊通知：{it.last_event_at ? formatDateTime(it.last_event_at) : "還沒收到"}</li>
                {it.last_error ? <li className="text-danger">{it.last_error_at ? `${formatDateTime(it.last_error_at)} ` : ""}{it.last_error}</li> : null}
              </ul>
            ) : (
              <p className="m-0 text-[13px] text-muted-foreground">連結後，客人傳到你 IG 的私訊會即時進到「粉專訊息」，新的人自動建立客戶，客人在等回覆的會標出來。按下去會用 Facebook 登入，選你的粉專與連在上面的 IG（要是專業帳號），一次選一個。IG App 的「設定 → 訊息 → 連結的工具」要允許存取訊息。</p>
            )}
            {!crmOn ? <Notice kind="warn">要先開通「客戶」功能才能接收 IG 私訊。</Notice> : null}
            {!ready ? <Notice kind="info">平台還沒設定 Meta 應用程式（META_APP_ID、META_APP_SECRET、META_LOGIN_CONFIG_ID、INTEGRATION_ENCRYPTION_KEY），設定好之後這裡就能連結。</Notice> : null}
            <div className="flex flex-wrap items-center gap-3">
              {ready && crmOn ? <a href={connectHref} className="inline-flex items-center h-10 px-4 rounded-[12px] bg-foreground text-on-foreground text-[14px] font-semibold">{live ? (it.status === "connected" ? "重新授權" : "重新授權（修復）") : "連結 Instagram"}</a> : null}
              {live ? <Link href={`/app/${slug}/crm/inbox?f=waiting`} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">看客人在等回覆</Link> : null}
            </div>
            {live ? (
              <div className="grid gap-3 border-t border-border pt-3">
                <ActionForm action={setAutoCreate} hidden={{ slug, on: it.auto_create_customers ? "0" : "1" }} inline
                  submit={it.auto_create_customers ? "改成不自動建立客戶" : "改成自動建立客戶"}>
                  <span className="text-[13px] text-muted-foreground">新的人傳私訊：{it.auto_create_customers ? "自動建立客戶" : "只記對話，不建客戶"}</span>
                </ActionForm>
                <ActionForm action={disconnectInstagram} hidden={{ slug }} submit="中斷連結" kind="danger" inline>
                  <span className="text-[13px] text-muted-foreground">中斷後不再收新私訊，之前的對話與客戶都保留。</span>
                </ActionForm>
              </div>
            ) : null}
          </div>
        </Panel>
      </Section>
    </>
  );
}
