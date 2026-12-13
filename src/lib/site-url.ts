/**
 * 網站根網址（寄信連結、Instagram 授權的重新導向網址、設定診斷都用這一個，判斷方式只有一套）。
 *   1. NEXT_PUBLIC_SITE_URL（去掉前後空白、換行與結尾的 /；只有空白視同沒填）
 *   2. 沒填 → Vercel 提供的正式網域 VERCEL_PROJECT_PRODUCTION_URL（補上 https://）
 *   3. 都沒有 → http://localhost:3000（只適用本機開發）
 */
export type SiteUrlSource = "NEXT_PUBLIC_SITE_URL" | "VERCEL_PROJECT_PRODUCTION_URL" | "default";
export type SiteUrl = { url: string; source: SiteUrlSource; trimmed: boolean };

const clean = (v: string | undefined) => (v ?? "").trim().replace(/\/+$/, "");

export function resolveSiteUrl(env: Record<string, string | undefined> = process.env): SiteUrl {
  const raw = env.NEXT_PUBLIC_SITE_URL;
  const site = clean(raw);
  if (site) return { url: site, source: "NEXT_PUBLIC_SITE_URL", trimmed: (raw ?? "") !== (raw ?? "").trim() };
  const prod = clean(env.VERCEL_PROJECT_PRODUCTION_URL).replace(/^https?:\/\//i, "");
  if (prod) return { url: `https://${prod}`, source: "VERCEL_PROJECT_PRODUCTION_URL", trimmed: false };
  return { url: "http://localhost:3000", source: "default", trimmed: false };
}
