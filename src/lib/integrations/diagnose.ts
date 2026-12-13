import "server-only";
import { encryptionKeyFormat } from "./crypto";
import { igRedirectUri } from "./instagram";
import { resolveSiteUrl, type SiteUrlSource } from "@/lib/site-url";

/**
 * Instagram 串接的伺服器設定診斷（只給平台管理員看）。
 * 只回報「有沒有讀到」「符不符合程式要求」與相似的變數名稱，絕不回傳、顯示或記錄任何設定值本身。
 *   missing：沒有讀到（或只有空白）→ 不能連結
 *   invalid：讀到了但程式不能用 → 不能連結
 *   warn：程式可以用，但格式不像 Meta 發的值（多半是貼錯欄位），連結時可能會失敗
 *   ok：沒問題
 */
export type EnvStatus = "ok" | "warn" | "missing" | "invalid";
export type EnvCheck = { name: string; label: string; status: EnvStatus; detail: string; similar: string[] };

type Env = Record<string, string | undefined>;
type Spec = { name: string; label: string; check: (v: string) => { status: "ok" | "warn" | "invalid"; detail: string } };

const digits = (what: string) => (v: string) => /^\d{5,25}$/.test(v)
  ? { status: "ok" as const, detail: `讀取成功，是一串數字（${what}）` }
  : { status: "warn" as const, detail: `讀取成功，但不是純數字。${what}應該是一串數字，請確認沒有貼錯欄位或多了引號、文字` };

const SPECS: Spec[] = [
  { name: "META_APP_ID", label: "Meta 應用程式編號", check: digits("應用程式編號") },
  {
    name: "META_APP_SECRET", label: "Meta 應用程式密鑰",
    check: (v) => /^[0-9a-f]{32}$/i.test(v)
      ? { status: "ok", detail: "讀取成功，格式符合（32 個英數字）" }
      : { status: "warn", detail: "讀取成功，但格式不像 Meta 的應用程式密鑰（應為 32 個 0-9、a-f 的字元）。請到 Meta「應用程式設定 → 基本資料」重新複製" },
  },
  { name: "META_LOGIN_CONFIG_ID", label: "統一登入配置編號", check: digits("配置編號") },
  {
    name: "INSTAGRAM_WEBHOOK_VERIFY_TOKEN", label: "Webhook 驗證字串",
    check: (v) => v.length >= 16
      ? { status: "ok", detail: "讀取成功（要和 Meta 後台填的驗證權杖完全一樣）" }
      : { status: "warn", detail: "讀取成功，但少於 16 個字，建議換成較長的隨機字串（換了要同步改 Meta 後台）" },
  },
  {
    name: "INTEGRATION_ENCRYPTION_KEY", label: "權杖加密金鑰",
    check: (v) => {
      const f = encryptionKeyFormat(v);
      if (f === "hex") return { status: "ok", detail: "讀取成功，格式符合（64 位 16 進位金鑰）" };
      if (f === "base64") return { status: "ok", detail: "讀取成功，格式符合（base64 金鑰）" };
      if (f === "phrase") return { status: "ok", detail: "讀取成功，符合要求（32 個字以上，系統會轉成金鑰）" };
      return { status: "invalid", detail: "讀取成功，但少於 32 個字，程式不能用。請產生 64 位 16 進位的隨機字串（只有還沒有商家連結時才能更換）" };
    },
  },
];

const norm = (s: string) => s.toUpperCase().replace(/[^A-Z0-9]/g, "");
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  }
  return d[a.length][b.length];
}
/** 名稱打錯（大小寫、多了空白或符號、差一兩個字）的變數：只列名稱 */
function similarNames(env: Env, name: string): string[] {
  const want = norm(name);
  return Object.keys(env).filter((k) => k !== name && (norm(k) === want || distance(norm(k), want) <= 2)).sort().slice(0, 5);
}

export type InstagramSetupReport = {
  ready: boolean;
  checks: EnvCheck[];
  deployment: { environment: string; commit: string; branch: string };
  site: { url: string; source: SiteUrlSource; redirectUri: string; webhookUrl: string; problem: string; note: string };
};

export function diagnoseInstagramSetup(env: Env = process.env): InstagramSetupReport {
  const checks: EnvCheck[] = SPECS.map((s) => {
    const raw = env[s.name];
    const v = (raw ?? "").trim();
    if (!v) return { name: s.name, label: s.label, status: "missing", detail: raw === undefined ? "沒有讀到這個變數" : "有這個變數，但內容是空的", similar: similarNames(env, s.name) };
    const r = s.check(v);
    const spaces = raw !== v ? "（前後有空白或換行，程式會自動去掉）" : "";
    return { name: s.name, label: s.label, status: r.status, detail: r.detail + spaces, similar: [] };
  });
  // 和授權程式（/api/instagram/oauth/start、callback）用同一個函式算網址，診斷看到的就是實際送給 Meta 的
  const site = resolveSiteUrl(env);
  let siteProblem = "";
  if (site.source === "default") siteProblem = "沒有讀到 NEXT_PUBLIC_SITE_URL，也不在 Vercel 上，重新導向網址會變成 localhost，授權一定失敗";
  else if (!/^https:\/\/[^/\s?#]+$/.test(site.url)) siteProblem = "網站根網址應該是 https:// 開頭、後面不加路徑（例如 https://example.com）";
  const notes = [
    site.source === "VERCEL_PROJECT_PRODUCTION_URL" ? "沒有設定 NEXT_PUBLIC_SITE_URL，目前改用 Vercel 的正式網域；建議設定 NEXT_PUBLIC_SITE_URL" : "",
    site.trimmed ? "NEXT_PUBLIC_SITE_URL 前後有空白或換行，程式會自動去掉" : "",
  ].filter(Boolean);
  return {
    ready: checks.every((c) => c.status === "ok" || c.status === "warn"),
    checks,
    deployment: {
      environment: env.VERCEL_ENV ?? "（不是在 Vercel 上執行）",
      commit: (env.VERCEL_GIT_COMMIT_SHA ?? "").slice(0, 7),
      branch: env.VERCEL_GIT_COMMIT_REF ?? "",
    },
    site: { url: site.url, source: site.source, redirectUri: igRedirectUri(site.url), webhookUrl: `${site.url}/api/instagram/webhook`, problem: siteProblem, note: notes.join("；") },
  };
}
