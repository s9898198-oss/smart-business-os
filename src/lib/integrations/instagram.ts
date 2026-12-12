/**
 * Instagram 私訊：Meta「Facebook 登入（商家版，Facebook Login for Business）」＋ Instagram API（Messenger 平台）。
 * 業主在 Meta 後台用的是這一種（設定編號 config_id），API 一律走 graph.facebook.com。
 *
 *   1. 商家按「連結 Instagram」→ 到 facebook.com 官方授權頁（帶 config_id），選自己的粉專與連在上面的 IG 專業帳號、同意權限
 *   2. 回到 BOS（Redirect URL）帶一次性授權碼 → 伺服器換使用者權杖 → 換長期權杖（約 60 天）
 *   3. 讀出粉專與 IG 帳號 → 取得粉專權杖（由長期權杖換來的粉專權杖不會過期）
 *   4. 替這個粉專訂閱 messages 通知（POST /{page-id}/subscribed_apps）→ 之後 Meta 把 IG 私訊送到 Webhook（Callback URL）
 *   5. 每天用 debug_token 檢查權杖是否還有效、資料存取權限何時到期；失效就請商家重新授權
 * 這個檔案沒有任何傳送訊息給客人的函式：BOS 這一版只收不發。
 * 權杖只在伺服器記憶體裡出現，不寫進操作紀錄、不回傳給瀏覽器。
 */
import { redact } from "./crypto";

export type IgFetch = (url: string, init?: { method?: string }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;
export class InstagramError extends Error {
  constructor(message: string, public code?: number, public subcode?: number) { super(message); }
}

/** 需要的權限（要和 Meta 後台「設定（config_id）」裡勾的一致） */
export const IG_SCOPES = ["instagram_basic", "instagram_manage_messages", "pages_show_list", "pages_manage_metadata"] as const;
/** 粉專層級要訂閱的通知：messages（IG 私訊本身的欄位在 Meta 後台 Webhooks → Instagram 勾選） */
export const PAGE_WEBHOOK_FIELDS = ["messages"] as const;
const GRAPH = "https://graph.facebook.com";

export function igConfig() {
  return {
    appId: process.env.META_APP_ID ?? "",
    appSecret: process.env.META_APP_SECRET ?? "",
    configId: process.env.META_LOGIN_CONFIG_ID ?? "",
    verifyToken: process.env.INSTAGRAM_WEBHOOK_VERIFY_TOKEN ?? "",
    version: process.env.META_API_VERSION ?? "v26.0",
  };
}
export const igReady = (c = igConfig()) => !!(c.appId && c.appSecret && c.configId);
export const igRedirectUri = (siteUrl: string) => `${siteUrl.replace(/\/$/, "")}/api/instagram/oauth/callback`;

export function igAuthorizeUrl(opts: { appId: string; configId: string; version: string; redirectUri: string; state: string; rerequest?: boolean }) {
  const q = new URLSearchParams({
    client_id: opts.appId, config_id: opts.configId, redirect_uri: opts.redirectUri, response_type: "code",
    override_default_response_type: "true", state: opts.state,
  });
  if (opts.rerequest) q.set("auth_type", "rerequest");
  return `https://www.facebook.com/${opts.version}/dialog/oauth?${q}`;
}

async function call(fetcher: IgFetch, url: string, init?: Parameters<IgFetch>[1]) {
  let res;
  try { res = await fetcher(url, init); } catch (e) { throw new InstagramError(redact(`連不到 Meta：${e instanceof Error ? e.message : String(e)}`)); }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown> & { error?: { message?: string; code?: number; error_subcode?: number } };
  if (!res.ok || body.error) throw new InstagramError(redact(`Meta 回覆：${body.error?.message ?? res.status}`), body.error?.code, body.error?.error_subcode);
  return body;
}
const url = (version: string, path: string, params: Record<string, string>) => `${GRAPH}/${version}/${path}?${new URLSearchParams(params)}`;
function expiresAt(sec: unknown): string | null {
  const n = Number(sec);
  return Number.isFinite(n) && n > 0 ? new Date(Date.now() + n * 1000).toISOString() : null;
}
const unix = (s: unknown) => { const n = Number(s); return Number.isFinite(n) && n > 0 ? new Date(n * 1000).toISOString() : null; };

/** 一次性授權碼 → 使用者權杖 → 長期使用者權杖（約 60 天） */
export async function igExchangeCode(code: string, opts: { appId: string; appSecret: string; version: string; redirectUri: string; fetcher?: IgFetch }) {
  const fetcher = opts.fetcher ?? (fetch as unknown as IgFetch);
  const short = await call(fetcher, url(opts.version, "oauth/access_token", { client_id: opts.appId, client_secret: opts.appSecret, redirect_uri: opts.redirectUri, code: code.replace(/#_$/, "") }));
  if (!short.access_token) throw new InstagramError("Meta 沒有給權杖");
  const long = await call(fetcher, url(opts.version, "oauth/access_token", { grant_type: "fb_exchange_token", client_id: opts.appId, client_secret: opts.appSecret, fb_exchange_token: String(short.access_token) }));
  return { userToken: String(long.access_token ?? short.access_token), expiresAt: expiresAt(long.expires_in ?? short.expires_in) };
}

export type IgPage = { pageId: string; pageName: string; pageToken: string; igId: string; igUsername: string };

/** 商家授權的粉專中，有連 IG 專業帳號的那些（粉專權杖由長期權杖換來，不會過期） */
export async function igPages(userToken: string, version: string, fetcher: IgFetch = fetch as unknown as IgFetch): Promise<IgPage[]> {
  const out: IgPage[] = [];
  let next: string | undefined = url(version, "me/accounts", { fields: "id,name,access_token,instagram_business_account{id,username}", limit: "100", access_token: userToken });
  for (let i = 0; next && i < 5; i++) {
    const page = await call(fetcher, next) as { data?: { id: string; name?: string; access_token?: string; instagram_business_account?: { id?: string; username?: string } }[]; paging?: { next?: string } };
    for (const p of page.data ?? []) {
      if (p.instagram_business_account?.id && p.access_token) {
        out.push({ pageId: String(p.id), pageName: p.name ?? "", pageToken: p.access_token, igId: String(p.instagram_business_account.id), igUsername: p.instagram_business_account.username ?? "" });
      }
    }
    next = page.paging?.next;
  }
  return out;
}

/** 這次授權實際同意了哪些權限 */
export async function igGrantedScopes(userToken: string, version: string, fetcher: IgFetch = fetch as unknown as IgFetch): Promise<string[]> {
  const r = await call(fetcher, url(version, "me/permissions", { access_token: userToken })) as { data?: { permission: string; status: string }[] };
  return (r.data ?? []).filter((p) => p.status === "granted").map((p) => p.permission);
}

/** 替粉專開啟 messages 通知（每個商家授權後自動做一次；重做也沒關係） */
export async function igSubscribe(pageId: string, pageToken: string, version: string, fetcher: IgFetch = fetch as unknown as IgFetch) {
  const r = await call(fetcher, url(version, `${encodeURIComponent(pageId)}/subscribed_apps`, { subscribed_fields: PAGE_WEBHOOK_FIELDS.join(","), access_token: pageToken }), { method: "POST" });
  if (r.success === false) throw new InstagramError("Meta 沒有接受私訊通知訂閱");
}

/** 中斷時關掉通知（失敗不影響中斷，Meta 再送來的訊息 BOS 會忽略） */
export async function igUnsubscribe(pageId: string, pageToken: string, version: string, fetcher: IgFetch = fetch as unknown as IgFetch) {
  await call(fetcher, url(version, `${encodeURIComponent(pageId)}/subscribed_apps`, { access_token: pageToken }), { method: "DELETE" });
}

/** 權杖健康檢查：是否有效、權杖到期、資料存取到期（兩個分開記，D-049） */
export async function igDebugToken(token: string, opts: { appId: string; appSecret: string; version: string; fetcher?: IgFetch }) {
  const r = await call(opts.fetcher ?? (fetch as unknown as IgFetch), url(opts.version, "debug_token", { input_token: token, access_token: `${opts.appId}|${opts.appSecret}` })) as { data?: { is_valid?: boolean; expires_at?: number; data_access_expires_at?: number; error?: { message?: string } } };
  const d = r.data ?? {};
  return { valid: !!d.is_valid, expiresAt: unix(d.expires_at), dataAccessExpiresAt: unix(d.data_access_expires_at), error: d.error?.message ? redact(d.error.message) : "" };
}

/** 傳私訊來的人：名稱、@帳號（拿不到就算了，客戶名稱改用預設） */
export async function igProfile(pageToken: string, version: string, igsid: string, fetcher: IgFetch = fetch as unknown as IgFetch): Promise<{ name: string; username: string }> {
  try {
    const r = await call(fetcher, url(version, encodeURIComponent(igsid), { fields: "name,username", access_token: pageToken }));
    return { name: String(r.name ?? ""), username: String(r.username ?? "") };
  } catch {
    return { name: "", username: "" };
  }
}

/** 權杖失效（要商家重新授權）：Meta 的 190 錯誤 */
export const isAuthError = (e: unknown) => e instanceof InstagramError && (e.code === 190 || /expired|invalid.*token|session has been invalidated/i.test(e.message));
