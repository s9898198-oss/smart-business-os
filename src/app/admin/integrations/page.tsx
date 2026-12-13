import { requirePlatformAdmin } from "@/lib/session";
import { diagnoseInstagramSetup, type EnvStatus } from "@/lib/integrations/diagnose";
import { Notice, PageHeader, Panel, Section, Status } from "@/components/ui/misc";

export const metadata = { title: "串接設定診斷" };
export const dynamic = "force-dynamic";

const BADGE: Record<EnvStatus, [kind: "ok" | "warn" | "danger", text: string]> = {
  ok: ["ok", "正常"], warn: ["warn", "格式可疑"], missing: ["danger", "沒有讀到"], invalid: ["danger", "不符合要求"],
};

/**
 * 平台管理員專用：Instagram 串接的伺服器設定逐筆檢查。
 * 只顯示「有沒有讀到」「符不符合程式要求」與相似的變數名稱，不顯示、不記錄任何設定值。
 */
export default async function IntegrationSetupPage() {
  await requirePlatformAdmin();   // 版面已擋，頁面本身再確認一次
  const r = diagnoseInstagramSetup();
  const bad = r.checks.filter((c) => c.status === "missing" || c.status === "invalid");
  const odd = r.checks.filter((c) => c.status === "warn");

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader eyebrow="平台管理後台" title="串接設定診斷" description="逐筆檢查 Instagram 串接需要的伺服器設定。只顯示有沒有讀到、格式對不對，不會顯示任何金鑰內容。改了 Vercel 的設定要重新部署才會生效。" />
      </div>
      <div className="px-5 md:px-0">
        {r.ready && !odd.length && !r.site.problem ? <Notice kind="ok">設定齊全，商家可以在「串接管理」連結 Instagram。</Notice>
          : r.ready ? <Notice kind="warn">程式判斷可以連結，但{[...odd.map((c) => c.name), ...(r.site.problem ? ["NEXT_PUBLIC_SITE_URL"] : [])].join("、")}看起來不對，連結時可能會失敗。</Notice>
          : <Notice kind="error">商家目前看不到「連結 Instagram」按鈕。有問題的是：{bad.map((c) => c.name).join("、")}。</Notice>}
      </div>

      <Section title="五筆環境變數">
        <Panel>
          <ul className="m-0 p-0 list-none">
            {r.checks.map((c) => (
              <li key={c.name} className="grid gap-1 px-5 md:px-6 py-3 border-b border-border last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto] md:items-center text-[14px]">
                <span className="flex flex-col gap-0.5 min-w-0">
                  <span className="flex flex-wrap items-center gap-2"><code className="font-mono text-[13px]">{c.name}</code><span className="text-muted-foreground">{c.label}</span></span>
                  <span className={c.status === "ok" ? "text-[13px] text-muted-foreground" : c.status === "warn" ? "text-[13px] text-warn" : "text-[13px] text-danger"}>{c.detail}</span>
                  {c.similar.length ? <span className="text-[13px] text-danger">找到名稱相近的變數：{c.similar.join("、")}。名稱要和左邊完全一樣（全大寫、底線）</span> : null}
                </span>
                <Status kind={BADGE[c.status][0]}>{BADGE[c.status][1]}</Status>
              </li>
            ))}
          </ul>
        </Panel>
      </Section>

      <Section title="網址與部署">
        <Panel className="px-5 md:px-6 py-4">
          <dl className="m-0 grid gap-2 text-[14px] md:grid-cols-[10rem_minmax(0,1fr)]">
            <dt className="text-muted-foreground">執行環境</dt><dd className="m-0">{r.deployment.environment}{r.deployment.branch ? `・${r.deployment.branch}` : ""}{r.deployment.commit ? `・${r.deployment.commit}` : ""}</dd>
            <dt className="text-muted-foreground">網站根網址</dt><dd className="m-0 break-all">{r.site.url}<span className="block text-muted-foreground text-[13px]">來源：{r.site.source === "default" ? "預設值（本機）" : r.site.source}</span>{r.site.problem ? <span className="block text-danger text-[13px]">{r.site.problem}</span> : null}{r.site.note ? <span className="block text-warn text-[13px]">{r.site.note}</span> : null}</dd>
            <dt className="text-muted-foreground">重新導向網址</dt><dd className="m-0 break-all font-mono text-[13px]">{r.site.redirectUri}</dd>
            <dt className="text-muted-foreground">Webhook 網址</dt><dd className="m-0 break-all font-mono text-[13px]">{r.site.webhookUrl}</dd>
          </dl>
          <p className="m-0 mt-3 text-[13px] text-muted-foreground">重新導向網址就是「連結 Instagram」實際送給 Meta 的網址。Meta 後台的「OAuth 重新導向 URI」和「回呼網址」要和上面兩行完全一樣；商家也要從這個網站根網址登入 BOS 再按連結，否則授權回來會顯示逾時。</p>
        </Panel>
      </Section>
    </>
  );
}
