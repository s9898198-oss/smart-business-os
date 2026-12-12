import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret, encryptSecret, redact } from "./crypto";
import { igAccounts, igBusinessId, igConfig, igUnsubscribe, isAuthError, isPermissionError, type IgFetch } from "./instagram";

/**
 * 串接資料（伺服器專用，service_role）。呼叫前必須已經檢查過登入者對這家商家的權限，
 * 每一個查詢都明確帶 tenant_id。權杖只在這裡加解密，不回傳給畫面。
 */
export type Integration = {
  id: string; tenant_id: string; provider: string; status: string; account_id: string | null; account_name: string;
  token_last4: string; token_expires_at: string | null; data_access_expires_at: string | null; auto_create_customers: boolean;
  last_event_at: string | null; last_refresh_at: string | null; last_error: string; last_error_at: string | null; connected_at: string | null;
};
const COLS = "id, tenant_id, provider, status, account_id, account_name, token_last4, token_expires_at, data_access_expires_at, auto_create_customers, last_event_at, last_refresh_at, last_error, last_error_at, connected_at";

export class AccountTakenError extends Error {}

/** 訂閱前檢查選擇，資料庫會再以交易與唯一索引防止競爭。 */
export async function assertAvailable(admin: SupabaseClient, tenantId: string, accountId: string) {
  const current = await getIntegration(admin, tenantId, "instagram");
  if (current && current.status !== "disconnected" && current.account_id !== accountId) {
    throw new DifferentAccountError("請先中斷原有 IG 連結");
  }
  const { data, error } = await admin.from("tenant_integrations").select("id")
    .eq("provider", "instagram").eq("account_id", accountId).neq("status", "disconnected").neq("tenant_id", tenantId).limit(1);
  if (error) throw new Error("無法確認 IG 連結狀態");
  if (data?.length) throw new AccountTakenError("這個 IG 帳號已連結在另一家商家");
}
export class DifferentAccountError extends Error {}

export async function saveConnection(admin: SupabaseClient, p: {
  tenantId: string; userId: string; provider: "instagram"; accountId: string; accountName: string; businessId: string; configId: string;
  token: string; tokenExpiresAt: string | null; dataAccessExpiresAt: string | null; scopes: string[];
}): Promise<Integration> {
  const { data, error } = await admin.rpc("ig_save_unified_connection", {
    p_tenant: p.tenantId, p_actor: p.userId, p_account: p.accountId, p_name: p.accountName,
    p_business: p.businessId, p_config: p.configId, p_cipher: encryptSecret(p.token),
    p_last4: p.token.slice(-4), p_expires: p.tokenExpiresAt, p_data_expires: p.dataAccessExpiresAt, p_scopes: p.scopes,
  }).single();
  if (error?.code === "23505") throw new AccountTakenError("這個 IG 帳號已連結在另一家商家");
  if (error?.code === "P0001") throw new DifferentAccountError("請先中斷原有 IG 連結");
  if (error || !data) throw new Error("無法儲存 IG 連結，請確認統一登入資料庫更新已套用");
  return data as Integration;
}

export async function getIntegration(admin: SupabaseClient, tenantId: string, provider: string): Promise<Integration | null> {
  const { data, error } = await admin.from("tenant_integrations").select(COLS).eq("tenant_id", tenantId).eq("provider", provider).maybeSingle();
  if (error) throw new Error("讀取串接狀態失敗");
  return (data as Integration | null) ?? null;
}

/**
 * Webhook 用：IG 帳號編號 → 哪一家商家（只找沒中斷的）。
 * 每日檢查標成「已失效」時，Meta 若仍送來有簽章的私訊，照樣存進那一家，避免漏掉客人訊息；中斷後就不再收。
 */
export async function findByAccount(admin: SupabaseClient, provider: string, accountId: string): Promise<Integration | null> {
  const { data, error } = await admin.from("tenant_integrations").select(COLS).eq("provider", provider).eq("account_id", accountId).neq("status", "disconnected").is("page_id", null).limit(1).maybeSingle();
  if (error) throw new Error("讀取串接狀態失敗");
  return (data as Integration | null) ?? null;
}

async function getGrant(admin: SupabaseClient, integration: Pick<Integration, "id" | "tenant_id">) {
  const { data, error } = await admin.from("tenant_integration_secrets").select("token_cipher, client_business_id, login_config_id")
    .eq("integration_id", integration.id).eq("tenant_id", integration.tenant_id).maybeSingle();
  if (error) throw new Error("讀取授權失敗");
  if (!data?.token_cipher || !data.client_business_id || !data.login_config_id) return null;
  return { token: decryptSecret(data.token_cipher as string), businessId: data.client_business_id, configId: data.login_config_id };
}

export async function getToken(admin: SupabaseClient, integration: Pick<Integration, "id" | "tenant_id">): Promise<string | null> {
  return (await getGrant(admin, integration))?.token ?? null;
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
    if (token && it.account_id) await igUnsubscribe(it.account_id, token, igConfig().version, fetcher);
  } catch { /* 權杖已失效也照樣中斷 */ }
  await admin.from("tenant_integration_secrets").delete().eq("integration_id", it.id).eq("tenant_id", tenantId);
  await admin.from("tenant_integrations").update({ status: "disconnected", token_last4: "", token_expires_at: null, last_error: "", last_error_at: null })
    .eq("id", it.id).eq("tenant_id", tenantId);
}

/** 檢查權杖對應的資產是否仍在。失效就停止重試，不申請商業資產管理權限做自動續期。 */
export async function dailyCheck(admin: SupabaseClient, fetcher?: IgFetch, now = new Date()) {
  const cfg = igConfig();
  const out = { checked: 0, ok: 0, expired: 0, warned: 0, failed: 0 };
  if (!cfg.appId || !cfg.appSecret || !cfg.configId) return out;
  const { data, error } = await admin.from("tenant_integrations").select(COLS).eq("provider", "instagram").in("status", ["connected", "error"]);
  if (error) throw new Error("讀取 IG 連結失敗");
  for (const it of (data ?? []) as Integration[]) {
    out.checked++;
    const expire = async () => {
      await markError(admin, it, "IG 授權已失效或帳號已移除，請重新授權", "expired");
      out.expired++;
    };
    try {
      const grant = await getGrant(admin, it);
      const dates = [it.token_expires_at, it.data_access_expires_at].filter((d): d is string => !!d).sort();
      const first = dates[0];
      if (!grant || grant.configId !== cfg.configId || (first && Date.parse(first) <= now.getTime())) {
        await expire();
        continue;
      }
      const business = await igBusinessId(grant.token, cfg.version, fetcher);
      const accounts = await igAccounts(grant.token, cfg.version, fetcher);
      if (business !== grant.businessId || accounts.length !== 1 || accounts[0].id !== it.account_id) {
        await expire();
        continue;
      }
      const label = first === it.data_access_expires_at ? "資料存取權限" : "權杖";
      const warn = first && Date.parse(first) - now.getTime() < 14 * 86400_000
        ? `${label}將在 ${first.slice(0, 10)} 到期，請在那之前重新授權` : "";
      const result = await admin.from("tenant_integrations").update({
        status: "connected", last_refresh_at: now.toISOString(), last_error: warn, last_error_at: warn ? now.toISOString() : null,
      }).eq("id", it.id).eq("tenant_id", it.tenant_id).eq("status", it.status).eq("connected_at", it.connected_at);
      if (result.error) throw new Error("寫入檢查結果失敗");
      if (warn) out.warned++; else out.ok++;
    } catch (e) {
      if (isAuthError(e) || isPermissionError(e)) await expire();
      else { await markError(admin, it, "每日檢查暫時失敗，明天會再試"); out.failed++; }
    }
  }
  return out;
}
