import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, Notice, PageHeader, Panel, Section, Status, Tag, formatDate } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { resolveSiteUrl } from "@/lib/site-url";
import { LINK_CHANNELS, canUseBookingPage } from "@/lib/booking";
import { archiveLink, createLink, setPublicEnabled } from "../actions";
import { CopyButton } from "../client";

export const metadata = { title: "線上預約" };

/**
 * 線上預約頁與來源連結（B2）。
 * 每個貼文、限動、短影音、廣告各給一條連結，預約自動記下從哪裡來；可以預先帶入服務（看到作品 → 直接約同款）。
 * 網址只帶不可猜的連結代碼，不含商家編號或顧客資料。開頁次數只算次數，不存個資。
 */
export default async function LinksPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  const head = <div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "預約" }} title="線上預約" description="顧客不用登入，選服務、選時間、留電話就能預約。每條連結會記下顧客從哪裡來。" /></div>;
  if (!gate.ok) return (<>{head}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!canUseBookingPage(ctx)) {
    // 商家有開通、只是這個角色沒有權限（例：一般員工）：不要出現加購說明（業主 12/14 補驗，D-065）
    if (ctx.activeModules.has("booking_page")) return (<>{head}<Panel><EmptyState title="你的角色沒有查看來源統計的權限" body="請聯絡店長或老闆。" /></Panel></>);
    return (<>{head}<Panel><EmptyState title="尚未開通線上預約頁" body="線上預約頁是另外開通的功能。如果想讓顧客自己預約，請聯絡我們。" /></Panel></>);
  }
  if (!ctx.permissions.has("booking.setup")) return (<>{head}<Panel><EmptyState title="你的角色不能管理預約連結" body="請老闆或店長設定。" /></Panel></>);
  const db = await createClient();
  const t = ctx.tenant.id;
  const [{ data: settings }, { data: links }, { data: svcs }, { data: staff }, { data: srcAppts }] = await Promise.all([
    db.from("booking_settings").select("public_enabled").eq("tenant_id", t).maybeSingle(),
    db.from("booking_links").select("id, code, label, channel, campaign, content_title, content_url, service_ids, staff_id, opens, status, created_at").eq("tenant_id", t).order("status").order("created_at", { ascending: false }),
    db.from("booking_services").select("id, name, is_addon").eq("tenant_id", t).eq("status", "active").eq("online", true).order("is_addon").order("sort_order"),
    db.from("staff_members").select("id, display_name").eq("tenant_id", t).eq("status", "active").eq("accepts_online", true).order("sort_order"),
    db.from("appointments").select("source_link_id, status").eq("tenant_id", t).not("source_link_id", "is", null).limit(5000),
  ]);
  const on = !!settings?.public_enabled;
  const site = resolveSiteUrl().url;
  const stats = new Map<string, { n: number; cancelled: number }>();
  for (const a of srcAppts ?? []) {
    const s = stats.get(a.source_link_id!) ?? { n: 0, cancelled: 0 };
    s.n++; if (a.status === "cancelled") s.cancelled++;
    stats.set(a.source_link_id!, s);
  }
  const svcName = new Map((svcs ?? []).map((s) => [s.id, s.name]));
  const chLabel = new Map(LINK_CHANNELS.map((c) => [c.value, c.label]));

  return (
    <>
      {head}
      <Panel className="px-5 py-4 md:px-6 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col gap-1">
          <span className="font-medium">{on ? "線上預約開放中" : "線上預約目前關閉"}</span>
          <span className="text-[13px] text-muted-foreground">{on ? "顧客打開下面任何一條連結都能預約。關閉後所有連結會顯示暫停預約。" : "打開後會自動建立一條「店家預約頁」連結。"}</span>
        </div>
        <ActionForm action={setPublicEnabled} hidden={{ slug, on: on ? "0" : "1" }} submit={on ? "暫停線上預約" : "開放線上預約"} kind={on ? "secondary" : "primary"} />
      </Panel>
      {!(svcs ?? []).length ? <div className="px-5 md:px-0"><Notice kind="warn">目前沒有「開放線上預約」的服務，顧客打開連結會看不到可選的服務。請到服務項目勾選。</Notice></div> : null}

      <Section title="預約連結" aside={`${(links ?? []).filter((l) => l.status === "active").length} 條`}>
        <Panel>
          {!(links ?? []).length ? <EmptyState title="還沒有連結" body="開放線上預約後會自動建立一條；也可以在下面替每個貼文、廣告各建一條。" /> : (
            <ul className="m-0 p-0 list-none">
              {(links ?? []).map((l) => {
                const url = `${site}/b/${l.code}`;
                const s = stats.get(l.id);
                return (
                  <li key={l.id} className="flex flex-col gap-2 px-5 md:px-6 py-4 border-b border-border last:border-b-0">
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <span className="flex flex-col min-w-0">
                        <span className="font-medium">{l.label}</span>
                        <span className="text-[13px] text-muted-foreground">
                          {[chLabel.get(l.channel), l.campaign, l.content_title, l.service_ids.length ? `帶入：${l.service_ids.map((x: string) => svcName.get(x)).filter(Boolean).join("＋")}` : null].filter(Boolean).join("・")}
                        </span>
                      </span>
                      {l.status === "active" ? <Tag>開頁 {l.opens} 次・預約 {s?.n ?? 0} 筆{s?.cancelled ? `（取消 ${s.cancelled}）` : ""}</Tag> : <Status kind="muted">已停用</Status>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="text-[12px] bg-muted rounded-[8px] px-2 py-1.5 break-all">{url}</code>
                      {l.status === "active" ? <CopyButton text={url} label="複製連結" /> : null}
                      <a href={url} target="_blank" rel="noreferrer" className="text-[13px] underline underline-offset-4">預覽</a>
                      <ActionForm action={archiveLink} hidden={{ slug, id: l.id, restore: l.status === "active" ? "0" : "1" }} submit={l.status === "active" ? "停用" : "重新啟用"} kind="ghost" />
                    </div>
                    <span className="text-[12px] text-muted-foreground">建立於 {formatDate(l.created_at.slice(0, 10))}・開頁次數可能包含連結預覽，僅供參考</span>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="新增來源連結">
        <Panel className="p-5 md:p-6">
          <ActionForm action={createLink} hidden={{ slug }} submit="建立連結" kind="primary" resetOnSuccess>
            <div className="grid gap-3 md:grid-cols-2">
              <L label="連結名稱" hint="只有店內看得到"><Input name="label" maxLength={60} required placeholder="例如：IG 短影音｜短甲選色" /></L>
              <L label="放在哪裡"><Select name="channel" defaultValue="instagram">{LINK_CHANNELS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}</Select></L>
              <L label="活動（選填）"><Input name="campaign" maxLength={60} placeholder="例如：12 月新客" /></L>
              <L label="作品／貼文名稱（選填）"><Input name="content_title" maxLength={80} placeholder="例如：短甲做裸色" /></L>
            </div>
            <L label="作品網址（選填）"><Input name="content_url" type="url" maxLength={300} placeholder="https://www.instagram.com/reel/…" /></L>
            {(svcs ?? []).length ? (
              <fieldset className="m-0 p-0 border-0 flex flex-col gap-1.5">
                <legend className="text-[13px] font-medium mb-1">顧客點進來先幫他選好的服務（選填，看到作品直接約同款）</legend>
                <div className="flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
                  {(svcs ?? []).map((s) => <label key={s.id} className="flex items-center gap-2"><input type="checkbox" name="services" value={s.id} className="size-4" />{s.is_addon ? "＋" : ""}{s.name}</label>)}
                </div>
              </fieldset>
            ) : null}
            {(staff ?? []).length > 1 ? (
              <L label="指定服務人員（選填）"><Select name="staff" defaultValue=""><option value="">不指定</option>{(staff ?? []).map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}</Select></L>
            ) : null}
          </ActionForm>
        </Panel>
      </Section>
    </>
  );
}
