import "server-only";
import { redact } from "./crypto";

/**
 * Instagram API with Unified Login。Meta 統一登入在 Facebook Login for Business 上運作，
 * 商家可用 IG 登入，授權的是商業資產組合中的 IG 專業帳號。BOS 只收不發。
 * https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-unified-login
 */
export type IgFetch = (url: string, init?: RequestInit) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
export class InstagramError extends Error {
  constructor(message: string, public code?: number, public subcode?: number) { super(message); }
}

// 權限在「統一登入」設定中選擇，網址不可另傳 scope。只記錄已由操作驗證的用途。
export const IG_SCOPES = ["instagram_basic", "instagram_manage_messages"] as const;
const GRAPH = "https://graph.facebook.com";

export function igConfig() {
  return {
    // 前後的空白、換行（從後台複製時常帶到）一律去掉
    appId: (process.env.META_APP_ID ?? "").trim(),
    appSecret: (process.env.META_APP_SECRET ?? "").trim(),
    configId: (process.env.META_LOGIN_CONFIG_ID ?? "").trim(),
    verifyToken: (process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ?? "").trim(),
    // 舊粉專同步仍使用 META_API_VERSION，獨立更新統一登入。
    version: "v27.0",
  };
}
export const igReady = (c = igConfig()) => !!(c.appId && c.appSecret && c.configId && c.verifyToken);
export const igRedirectUri = (siteUrl: string) => `${siteUrl.replace(/\/$/, "")}/api/instagram/oauth/callback`;

export function igAuthorizeUrl(opts: { appId: string; configId: string; redirectUri: string; state: string }) {
  const q = new URLSearchParams({
    client_id: opts.appId, config_id: opts.configId, redirect_uri: opts.redirectUri,
    response_type: "code", state: opts.state, prompt: "login",
  });
  return `https://www.facebook.com/dialog/oauth?${q}`;
}

// 不把授權碼、權杖或 Meta 原始錯誤寫進畫面、紀錄、快取或重新導向。
async function call(fetcher: IgFetch, url: string, init: RequestInit = {}) {
  let res;
  try {
    res = await fetcher(url, { ...init, redirect: "error", cache: "no-store", signal: AbortSignal.timeout(12_000) });
  } catch {
    throw new InstagramError("連不到 Meta，請稍後重試");
  }
  const body = await res.json().catch(() => null) as (Record<string, unknown> & { error?: { code?: number; error_subcode?: number; message?: string } }) | null;
  if (!res.ok || !body || typeof body !== "object" || body.error) {
    const e = body?.error;
    // Meta 的錯誤說明遮掉權杖後留短短一段，只寫進操作紀錄，方便第一次實測時查原因
    const hint = typeof e?.message === "string" ? `：${redact(e.message).slice(0, 160)}` : "";
    throw new InstagramError(`Meta 請求失敗（HTTP ${res.status}，代碼 ${Number(e?.code) || "未知"}${e?.error_subcode ? `／${e.error_subcode}` : ""}）${hint}`, e?.code, e?.error_subcode);
  }
  return body;
}

const auth = (token: string) => ({ Authorization: `Bearer ${token}` });
function expiry(value: unknown, base: number) {
  const n = Number(value);
  const d = new Date(base + n * 1000);
  return n > 0 && Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** 一次性 code 直接換商業整合系統使用者權杖（SUAT），不再做個人權杖延長。 */
export async function igExchangeCode(code: string, opts: { appId: string; appSecret: string; version: string; redirectUri: string; fetcher?: IgFetch }) {
  const params = new URLSearchParams({ client_id: opts.appId, client_secret: opts.appSecret, redirect_uri: opts.redirectUri, code: code.replace(/#_$/, "") });
  const r = await call(opts.fetcher ?? fetch, `${GRAPH}/${opts.version}/oauth/access_token?${params}`);
  if (typeof r.access_token !== "string" || !r.access_token.trim()) throw new InstagramError("Meta 沒有給權杖");
  return {
    token: r.access_token, expiresAt: expiry(r.expires_in, Date.now()),
    dataAccessExpiresAt: expiry(r.data_access_expiration_time ?? r.data_access_expires_at, 0),
  };
}

export async function igBusinessId(token: string, version: string, fetcher: IgFetch = fetch) {
  const r = await call(fetcher, `${GRAPH}/${version}/me?fields=client_business_id`, { headers: auth(token) });
  if (typeof r.client_business_id !== "string" || !/^\d+$/.test(r.client_business_id)) {
    throw new InstagramError("無法取得商業資產組合編號，請確認統一登入配置與系統使用者權杖");
  }
  return r.client_business_id;
}

type IGAccount = { id: string; username: string };

/** 每家 BOS 商家只接一個 IG。最多找兩個不同的 ID，跨頁也不會誤選第一個。 */
export async function igAccounts(token: string, version: string, fetcher: IgFetch = fetch): Promise<IGAccount[]> {
  const accounts = new Map<string, IGAccount>();
  const params = new URLSearchParams({ fields: "id,username", limit: "2" });
  const cursors = new Set<string>();
  while (true) {
    const r = await call(fetcher, `${GRAPH}/${version}/me/assigned_instagram_accounts?${params}`, { headers: auth(token) });
    if (!Array.isArray(r.data)) throw new InstagramError("無法確認已授權的 Instagram 帳號");
    for (const item of r.data) {
      if (typeof item?.id !== "string" || !/^\d+$/.test(item.id)) throw new InstagramError("Instagram 帳號編號格式錯誤");
      accounts.set(item.id, { id: item.id, username: typeof item.username === "string" ? item.username : "" });
      if (accounts.size > 1) return [...accounts.values()];
    }
    const paging = r.paging as { next?: string; cursors?: { after?: string } } | undefined;
    if (!paging?.next) return [...accounts.values()];
    // 只取游標重建固定網域的請求。不可跟隨含權杖的 next URL。
    const after = paging.cursors?.after;
    if (!after || cursors.has(after) || cursors.size >= 5) throw new InstagramError("無法確認完整帳號清單，請只選一個 IG 帳號");
    cursors.add(after);
    params.set("after", after);
  }
}

/**
 * 這個權杖現在還能不能存取這個 IG（撤銷授權、帳號轉移到別的商業資產組合後就不行）。
 * 整份清單翻完都找不到才回 false；清單異常或太長就丟錯（當作暫時無法確認，不當作撤銷）。
 */
export async function igHasAccount(token: string, version: string, accountId: string, fetcher: IgFetch = fetch): Promise<boolean> {
  const params = new URLSearchParams({ fields: "id", limit: "100" });
  for (let page = 0; page < 10; page++) {
    const r = await call(fetcher, `${GRAPH}/${version}/me/assigned_instagram_accounts?${params}`, { headers: auth(token) });
    if (!Array.isArray(r.data)) throw new InstagramError("無法確認已授權的 Instagram 帳號");
    if (r.data.some((x: { id?: unknown }) => String(x?.id ?? "") === accountId)) return true;
    const paging = r.paging as { next?: string; cursors?: { after?: string } } | undefined;
    const after = paging?.cursors?.after;
    if (!paging?.next || !after) return false;
    params.set("after", after);
  }
  throw new InstagramError("授權的 IG 帳號太多，無法確認");
}

export async function igSubscribe(accountId: string, token: string, version: string, fetcher: IgFetch = fetch) {
  const r = await call(fetcher, `${GRAPH}/${version}/${encodeURIComponent(accountId)}/subscribed_apps`, {
    method: "POST", headers: auth(token), body: new URLSearchParams({ subscribed_fields: "messages" }),
  });
  if (r.success !== true) throw new InstagramError("Meta 沒有確認訂閱私訊通知");
}

export async function igUnsubscribe(accountId: string, token: string, version: string, fetcher: IgFetch = fetch) {
  await call(fetcher, `${GRAPH}/${version}/${encodeURIComponent(accountId)}/subscribed_apps`, {
    method: "DELETE", headers: auth(token),
  });
}

/** 名稱只用於顯示。即使無法查詢傳訊者，仍保留 IG 私訊。 */
export async function igProfile(token: string, version: string, igsid: string, fetcher: IgFetch = fetch) {
  try {
    const r = await call(fetcher, `${GRAPH}/${version}/${encodeURIComponent(igsid)}?fields=name,username`, { headers: auth(token) });
    return { name: String(r.name ?? ""), username: String(r.username ?? "") };
  } catch {
    return { name: "", username: "" };
  }
}

export const isAuthError = (e: unknown) => e instanceof InstagramError && e.code === 190;
export const isPermissionError = (e: unknown) => e instanceof InstagramError && (e.code === 10 || e.code === 200);
