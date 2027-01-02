import Link from "next/link";
import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, formatDateTime, todayTaipei } from "@/components/ui/misc";
import { ActionForm } from "@/components/ui/action-form";
import { igReady } from "@/lib/integrations/instagram";
import { hasEncryptionKey } from "@/lib/integrations/crypto";
import { disconnectInstagram } from "./actions";
import { getT } from "@/lib/i18n/server";

const RESULT: Record<string, [kind: "ok" | "error" | "warn", text: string]> = {
  connected: ["ok", "Instagram 已連結，之後客人傳的私訊會自動進到「粉專訊息」。"],
  denied: ["warn", "在 Instagram 授權頁按了取消，沒有連結。"],
  state: ["error", "授權逾時或不是從這裡開始的，請再按一次「連結 Instagram」。"],
  forbidden: ["error", "你的角色沒有「串接管理」權限。"],
  module: ["error", "要先開通「客戶」功能，才能接收 IG 私訊。"],
  not_configured: ["error", "平台還沒設定 Instagram 應用程式，請聯絡我們。"],
  scopes: ["error", "請確認已授權 IG 基本資料與私訊，並在 Instagram 開啟「允許存取訊息」，再試一次。"],
  no_ig: ["error", "找不到已授權的 IG 專業帳號。請確認帳號為商業或創作者帳號，並選擇正確的商業資產組合。"],
  multiple: ["error", "授權時選了不只一個 IG 帳號。一家商家接一個 IG，請按「重新授權」只選一個 IG 帳號。"],
  switch: ["error", "重新授權請選原本的 IG。若要更換帳號，請先中斷原有連結。"],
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
  const t = await getT();
  if (!ctx) notFound();
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.tenant.name} title={t("串接管理")} description={t("用官方授權頁連結你自己的社群帳號。BOS 只收訊息、不會替你回覆，權杖加密保存，畫面只顯示末 4 碼。")} /></div>;
  if (!ctx.permissions.has("integrations.manage")) return (<>{header}<Panel><EmptyState title={t("你的角色沒有使用權限")} body={t("串接管理預設只有老闆可以使用。")} /></Panel></>);

  const supabase = await createClient();
  const { data: it } = await supabase.from("tenant_integrations")
    .select("status, account_name, data_access_expires_at, token_last4, token_expires_at, last_event_at, last_refresh_at, last_error, last_error_at, connected_at")
    .eq("tenant_id", ctx.tenant.id).eq("provider", "instagram").maybeSingle();
  const ready = igReady() && hasEncryptionKey();
  const crmOn = ctx.activeModules.has("crm");
  const live = it && it.status !== "disconnected";
  const result = sp.ig ? RESULT[sp.ig] : undefined;
  const connectHref = `/api/instagram/oauth/start?slug=${encodeURIComponent(slug)}`;
  const st = it ? STATUS[it.status] : undefined;
  const today = todayTaipei();
  const daysLeft = it?.token_expires_at ? Math.round((new Date(it.token_expires_at.slice(0, 10)).getTime() - new Date(today).getTime()) / 86400_000) : null;

  return (
    <>
      {header}
      {result ? <div className="px-5 md:px-0"><Notice kind={result[0]}>{t(result[1])}</Notice></div> : null}
      <Section title={t("Instagram 私訊")}>
        <Panel className="px-5 md:px-6 py-4">
          <div className="grid gap-3 text-[14px]">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{live ? `@${it.account_name}` : t("尚未連結")}</span>
              {st && live ? <Status kind={st[0]}>{t(st[1])}</Status> : null}
            </div>
            {live ? (
              <ul className="m-0 p-0 list-none grid gap-1 text-[13px] text-muted-foreground">
                <li>{t("連結時間：{at}・權杖末 4 碼 {last4}", { at: it.connected_at ? formatDateTime(it.connected_at) : "—", last4: it.token_last4 || "—" })}</li>
                <li>{it.token_expires_at ? t("權杖到期：{at}（剩 {n} 天）", { at: formatDateTime(it.token_expires_at), n: daysLeft ?? 0 }) : t("權杖到期：Meta 未提供到期日")}</li>
                {it.data_access_expires_at ? <li>{t("資料存取權限到期：{at}", { at: formatDateTime(it.data_access_expires_at) })}</li> : null}
                <li>{t("最後收到私訊通知：{at}", { at: it.last_event_at ? formatDateTime(it.last_event_at) : t("還沒收到") })}</li>
                {it.last_error ? <li className="text-danger">{it.last_error_at ? `${formatDateTime(it.last_error_at)} ` : ""}{it.last_error}</li> : null}
              </ul>
            ) : (
              <p className="m-0 text-[13px] text-muted-foreground">{t("用 Instagram 或 Facebook 登入，選擇商業資產組合及一個 IG 專業帳號，不需要 Facebook 粉專。BOS 會讀取帳號資料來辨識你的店家，並接收新私訊、標示待回覆的對話（私訊的人不會自動變成客戶）。請在 IG 開啟「允許存取訊息」。")}</p>
            )}
            {!crmOn ? <Notice kind="warn">{t("要先開通「客戶」功能才能接收 IG 私訊。")}</Notice> : null}
            {!ready ? <Notice kind="info">{t("平台的 Instagram 串接設定還沒完成，完成後這裡就能連結。（平台管理員可到「平台管理後台 → 串接設定」看是哪一項設定有問題）")}</Notice> : null}
            <div className="flex flex-wrap items-center gap-3">
              {ready && crmOn ? <a href={connectHref} className="inline-flex items-center h-10 px-4 rounded-[12px] bg-foreground text-on-foreground text-[14px] font-semibold">{t(live ? (it.status === "connected" ? "重新授權" : "重新授權（修復）") : "連結 Instagram")}</a> : null}
              {live ? <Link href={`/app/${slug}/crm/inbox?f=waiting`} className="inline-flex items-center h-10 px-4 rounded-[12px] border border-border bg-surface text-[14px] font-semibold hover:bg-hover">{t("看客人在等回覆")}</Link> : null}
            </div>
            {live ? (
              <div className="grid gap-3 border-t border-border pt-3">
                <p className="m-0 text-[13px] text-muted-foreground">{t("新的人傳私訊只會記在「粉專訊息」，不會自動變成客戶；成交後再到那則對話按「對應」轉成客戶。")}</p>
                <ActionForm action={disconnectInstagram} hidden={{ slug }} submit={t("中斷連結")} kind="danger" inline>
                  <span className="text-[13px] text-muted-foreground">{t("中斷後不再收新私訊，之前的對話與客戶都保留。")}</span>
                </ActionForm>
              </div>
            ) : null}
          </div>
        </Panel>
      </Section>
    </>
  );
}
