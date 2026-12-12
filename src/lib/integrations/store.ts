import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret, encryptSecret, redact } from "./crypto";
import { igConfig, igDebugToken, igUnsubscribe, type IgFetch } from "./instagram";

/**
 * 串接資料（伺服器專用，service_role）。呼叫前必須已經檢查過登入者對這家商家的權限，
 * 每一個查詢都明確帶 tenant_id。權杖只在這裡加解密，不回傳給畫面。
 */
export type Integration = {
  id: string; tenant_id: string; provider: string; status: string; account_id: string | null; account_name: string; page_id: string | null; page_name: string;
  token_last4: string; token_expires_at: string | null; data_access_expires_at: string | null; auto_create_customers: boolean;
  last_event_at: string | null; last_refresh_at: string | null; last_error: string; last_error_at: string | null; connected_at: string | null;
};
const COLS = "id, tenant_id, provider, status, account_id, account_name, page_id, page_name, token_last4, token_expires_at, data_access_expires_at, auto_create_customers, last_event_at, last_refresh_at, last_error, last_error_at, connected_at";

export class AccountTakenError extends Error {}

/** 授權成功：存帳號與加密權杖。這個 IG 已經接在別家商家 → 拒絕（訊息只能進一家）。 */
export async function saveConnection(admin: SupabaseClient, p: {
  tenantId: string; userId: string; provider: "instagram"; accountId: string; accountName: string; pageId: string; pageName: string;
  token: string; tokenExpiresAt: string | null; dataAccessExpiresAt: string | null; scopes: string[];
}): Promise<Integration> {
  const { data: taken } = await admin.from("tenant_integrations").select("tenant_id").eq("provider", p.provider).eq("account_id", p.accountId).neq("status", "disconnected").neq("tenant_id", p.tenantId).limit(1);
  if (taken?.length) throw new AccountTakenError("這個 Instagram 帳號已經連結在另一家商家，請先在那一家中斷連結");
  const now = new Date().toISOString();
  const { data, error } = await admin.from("tenant_integrations").upsert({
    tenant_id: p.tenantId, provider: p.provider, status: "connected", account_id: p.accountId, account_name: p.accountName.slice(0, 100),
    page_id: p.pageId, page_name: p.pageName.slice(0, 200),
    scopes: p.scopes, token_last4: p.token.slice(-4), token_expires_at: p.tokenExpiresAt, data_access_expires_at: p.dataAccessExpiresAt, last_error: "", last_error_at: null,
    connected_by: p.userId, connected_at: now, last_refresh_at: now,
  }, { onConflict: "tenant_id,provider" }).select(COLS).single();
  if (error) {
    if (error.code === "23505") throw new AccountTakenError("這個 Instagram 帳號已經連結在另一家商家，請先在那一家中斷連結");
    throw new Error(error.message);
  }
  const row = data as Integration;
  const { error: e2 } = await admin.from("tenant_integration_secrets").upsert({ integration_id: row.id, tenant_id: p.tenantId, token_cipher: encryptSecret(p.token), updated_at: now }, { onConflict: "integration_id" });
  if (e2) throw new Error(e2.message);
  return row;
}

export async function getIntegration(admin: SupabaseClient, tenantId: string, provider: string): Promise<Integration | null> {
  const { data } = await admin.from("tenant_integrations").select(COLS).eq("tenant_id", tenantId).eq("provider", provider).maybeSingle();
  return (data as Integration | null) ?? null;
}

/** Webhook 用：IG 帳號編號 → 哪一家商家（只找還連著的） */
export async function findByAccount(admin: SupabaseClient, provider: string, accountId: string): Promise<Integration | null> {
  const { data } = await admin.from("tenant_integrations").select(COLS).eq("provider", provider).eq("account_id", accountId).neq("status", "disconnected").limit(1).maybeSingle();
  return (data as Integration | null) ?? null;
}

export async function getToken(admin: SupabaseClient, integration: Pick<Integration, "id" | "tenant_id">): Promise<string | null> {
  const { data } = await admin.from("tenant_integration_secrets").select("token_cipher").eq("integration_id", integration.id).eq("tenant_id", integration.tenant_id).maybeSingle();
  if (!data?.token_cipher) return null;
  return decryptSecret(data.token_cipher as string);
}

export async function markError(admin: SupabaseClient, integration: Pick<Integration, "id" | "tenant_id">, message: string, status?: "expired" | "error") {
  await admin.from("tenant_integrations").update({ last_error: redact(message), last_error_at: new Date().toISOString(), ...(status ? { status } : {}) })
    .eq("id", integration.id).eq("tenant_id", integration.tenant_id);
}

/** 中斷連結：刪掉權杖、關掉通知；對話、客戶全部保留 */
export async function disconnect(admin: SupabaseClient, tenantId: string, provider: "instagram", fetcher?: IgFetch) {
  const it = await getIntegration(admin, tenantId, provider);
  if (!it) return;
  try {
    const token = await getToken(admin, it);
    if (token && it.page_id) await igUnsubscribe(it.page_id, token, igConfig().version, fetcher);
  } catch { /* 權杖已失效也照樣中斷 */ }
  await admin.from("tenant_integration_secrets").delete().eq("integration_id", it.id).eq("tenant_id", tenantId);
  await admin.from("tenant_integrations").update({ status: "disconnected", token_last4: "", token_expires_at: null, last_error: "", last_error_at: null })
    .eq("id", it.id).eq("tenant_id", tenantId);
}

/**
 * 每日檢查（排程，D-049）：
 *   * 用 Meta 的 debug_token 確認粉專權杖是否仍有效 → 無效就標成「已失效」，商家頁面出現「重新授權」
 *   * 權杖到期、資料存取到期分開記；剩不到 14 天時在商家頁面提醒重新授權（這兩個要本人同意，系統不能代續）
 */
export async function dailyCheck(admin: SupabaseClient, fetcher?: IgFetch, now = new Date()) {
  const cfg = igConfig();
  const out = { checked: 0, ok: 0, expired: 0, warned: 0, failed: 0 };
  if (!cfg.appId || !cfg.appSecret) return out;
  const { data } = await admin.from("tenant_integrations").select(COLS).eq("provider", "instagram").in("status", ["connected", "error"]);
  const soon = (iso: string | null) => !!iso && new Date(iso).getTime() - now.getTime() < 14 * 86400_000;
  for (const it of (data ?? []) as Integration[]) {
    out.checked++;
    try {
      const token = await getToken(admin, it);
      if (!token) { await markError(admin, it, "找不到權杖，請重新授權", "expired"); out.expired++; continue; }
      const d = await igDebugToken(token, { appId: cfg.appId, appSecret: cfg.appSecret, version: cfg.version, fetcher });
      if (!d.valid) { await markError(admin, it, `權杖已失效，請重新授權${d.error ? `（${d.error}）` : ""}`, "expired"); out.expired++; continue; }
      const warn = soon(d.expiresAt) ? `權杖將在 ${d.expiresAt!.slice(0, 10)} 到期，請在那之前重新授權`
        : soon(d.dataAccessExpiresAt) ? `資料存取權限將在 ${d.dataAccessExpiresAt!.slice(0, 10)} 到期，請在那之前重新授權` : "";
      await admin.from("tenant_integrations").update({
        status: "connected", token_expires_at: d.expiresAt, data_access_expires_at: d.dataAccessExpiresAt, last_refresh_at: now.toISOString(),
        last_error: warn, last_error_at: warn ? now.toISOString() : null,
      }).eq("id", it.id).eq("tenant_id", it.tenant_id);
      if (warn) out.warned++; else out.ok++;
    } catch (e) {
      await markError(admin, it, `每日檢查失敗，明天會再試（${e instanceof Error ? e.message : String(e)}）`); out.failed++;
    }
  }
  return out;
}
