import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import { decryptSecret, encryptSecret, redact } from "./crypto";
import { igBusinessId, igConfig, igHasAccount, igUnsubscribe, isAuthError, isPermissionError, type IgFetch } from "./instagram";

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

/**
 * 訂閱前檢查（資料庫會再以交易與唯一索引防止競爭）：
 *   * 自己已連著別的 IG → 要先中斷
 *   * 這個 IG 還掛在別家商家：先用那家的權杖向 Meta 確認
 *       - 那家仍有權限 → 拒絕（同一個 IG 同時只能接一家）
 *       - 那家已撤銷或帳號已轉移 → 那家自動停止接收（刪權杖、標成已中斷，舊對話保留），再讓新的商家接上
 *   呼叫前，新的商家已經用自己的權杖證明能存取這個 IG。回傳被自動停止的舊連線，讓呼叫端寫操作紀錄。
 */
export async function assertAvailable(admin: SupabaseClient, tenantId: string, accountId: string, fetcher?: IgFetch): Promise<Integration[]> {
  const current = await getIntegration(admin, tenantId, "instagram");
  if (current && current.status !== "disconnected" && current.account_id !== accountId) {
    throw new DifferentAccountError("請先中斷原有 IG 連結");
  }
  const { data, error } = await admin.from("tenant_integrations").select(COLS)
    .eq("provider", "instagram").eq("account_id", accountId).neq("status", "disconnected").neq("tenant_id", tenantId);
  if (error) throw new Error("無法確認 IG 連結狀態");
  const released: Integration[] = [];
  for (const other of (data ?? []) as Integration[]) {
    // 暫時連不到 Meta 會丟錯：寧可這次連結失敗，也不隨便停掉別家
    if (other.status === "connected" && (await verifyGrant(admin, other, fetcher)) === "ok") throw new AccountTakenError("這個 IG 帳號已連結在另一家商家");
    await stopReceiving(admin, other, "disconnected", "這個 IG 已在別處重新授權（帳號已轉移或原授權已撤銷），系統已自動停止接收新私訊；之前的對話都保留");
    released.push(other);
  }
  return released;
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
 * Webhook 用：IG 帳號編號 → 哪一家商家。只找「已連結」的：已失效（撤銷、轉移）或已中斷的一律不收，
 * 避免 IG 轉到別家後，新私訊還存進原本那一家。
 */
export async function findByAccount(admin: SupabaseClient, provider: string, accountId: string): Promise<Integration | null> {
  const { data, error } = await admin.from("tenant_integrations").select(COLS).eq("provider", provider).eq("account_id", accountId).eq("status", "connected").is("page_id", null).limit(1).maybeSingle();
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

/** 確認一筆連線的權杖還能存取它的 IG。撤銷、轉移、權杖失效 → "revoked"；連不到 Meta 等暫時狀況 → 丟錯 */
export async function verifyGrant(admin: SupabaseClient, it: Integration, fetcher?: IgFetch): Promise<"ok" | "revoked"> {
  const cfg = igConfig();
  const grant = await getGrant(admin, it);
  if (!grant || !it.account_id || grant.configId !== cfg.configId) return "revoked";
  try {
    if ((await igBusinessId(grant.token, cfg.version, fetcher)) !== grant.businessId) return "revoked";
    return (await igHasAccount(grant.token, cfg.version, it.account_id, fetcher)) ? "ok" : "revoked";
  } catch (e) {
    if (isAuthError(e) || isPermissionError(e)) return "revoked";
    throw e;
  }
}

/** 停止接收：刪掉權杖、改狀態（已失效＝要重新授權；已中斷＝IG 已轉給別家）。對話與客戶保留。 */
export async function stopReceiving(admin: SupabaseClient, it: Pick<Integration, "id" | "tenant_id">, status: "expired" | "disconnected", reason: string) {
  const { error: e1 } = await admin.from("tenant_integration_secrets").delete().eq("integration_id", it.id).eq("tenant_id", it.tenant_id);
  const { error: e2 } = await admin.from("tenant_integrations").update({ status, token_last4: "", last_error: redact(reason), last_error_at: new Date().toISOString() })
    .eq("id", it.id).eq("tenant_id", it.tenant_id);
  if (e1 || e2) throw new Error("無法停止接收");
}

/** 收私訊前用：上次確認超過幾分鐘就重新向 Meta 確認授權還在 */
export const GRANT_RECHECK_MS = 5 * 60_000;

/**
 * Webhook 寫入前的授權確認：5 分鐘內確認過就直接用；否則向 Meta 確認一次。
 * 撤銷或轉移 → 停止接收並回 false（這則不存）；連不到 Meta → 丟錯，讓 Meta 稍後重送（不會先存進去）。
 */
export async function ensureFreshGrant(admin: SupabaseClient, it: Integration, fetcher?: IgFetch, now = new Date()): Promise<boolean> {
  if (it.last_refresh_at && now.getTime() - new Date(it.last_refresh_at).getTime() < GRANT_RECHECK_MS) return true;
  if ((await verifyGrant(admin, it, fetcher)) === "revoked") {
    await stopReceiving(admin, it, "expired", "IG 授權已撤銷或帳號已轉移，已停止接收新私訊，請重新授權");
    return false;
  }
  await admin.from("tenant_integrations").update({ last_refresh_at: now.toISOString() }).eq("id", it.id).eq("tenant_id", it.tenant_id).eq("status", "connected");
  return true;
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

/**
 * 每日檢查（排程，D-049）：向 Meta 確認每一筆連線的權杖還能存取它的 IG（和收私訊前用的是同一個確認）。
 *   * 撤銷、轉移、權杖失效、已知到期日已過 → 停止接收（刪權杖、標成已失效），商家頁面出現「重新授權」
 *   * 已知到期日剩不到 14 天 → 提醒重新授權（要本人同意，系統不能代續）
 *   * 暫時連不到 Meta → 只記一筆，明天再試，不停掉
 */
export async function dailyCheck(admin: SupabaseClient, fetcher?: IgFetch, now = new Date()) {
  const cfg = igConfig();
  const out = { checked: 0, ok: 0, expired: 0, warned: 0, failed: 0 };
  if (!cfg.appId || !cfg.appSecret || !cfg.configId) return out;
  const { data, error } = await admin.from("tenant_integrations").select(COLS).eq("provider", "instagram").in("status", ["connected", "error"]);
  if (error) throw new Error("讀取 IG 連結失敗");
  for (const it of (data ?? []) as Integration[]) {
    out.checked++;
    const expire = async () => {
      await stopReceiving(admin, it, "expired", "IG 授權已撤銷、帳號已轉移或已到期，已停止接收新私訊，請重新授權");
      out.expired++;
    };
    try {
      const dates = [it.token_expires_at, it.data_access_expires_at].filter((d): d is string => !!d).sort();
      const first = dates[0];
      if ((first && Date.parse(first) <= now.getTime()) || (await verifyGrant(admin, it, fetcher)) === "revoked") {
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
    } catch {
      await markError(admin, it, "每日檢查暫時失敗，明天會再試"); out.failed++;
    }
  }
  return out;
}
