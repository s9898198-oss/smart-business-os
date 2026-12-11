"use client";
import { createBrowserClient } from "@supabase/ssr";
import { useSyncExternalStore } from "react";

/**
 * 瀏覽器端連線：只用在「通行密鑰（Face ID／指紋）」這種一定要在瀏覽器裡跑的功能。
 * 資料讀寫仍然走伺服器端，並受資料庫 RLS 規則限制。
 */
export function createBrowserSupabase() {
  return createBrowserClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!, {
    auth: { experimental: { passkey: true } },
  });
}

/** 這個瀏覽器支不支援通行密鑰（舊瀏覽器或部分內嵌瀏覽器不支援）。 */
export function passkeySupported() {
  return typeof window !== "undefined" && typeof window.PublicKeyCredential === "function";
}

/** 把通行密鑰的錯誤轉成看得懂的中文。 */
export const FIRST_TIME_HINT = "第一次要先用密碼登入，到「帳號安全」新增這台裝置。";

export function passkeyErrorText(err: unknown, where: "login" | "manage" = "manage"): string {
  const e = err as { code?: string; name?: string; message?: string } | null;
  const code = e?.code ?? "";
  const name = e?.name ?? "";
  // 登入時：這台裝置沒新增過、或按了取消，都提醒第一次要先新增
  if (where === "login" && (code === "webauthn_credential_not_found" || name === "NotAllowedError" || code === "ERROR_CEREMONY_ABORTED" || /NotAllowed|cancel|abort/i.test(e?.message ?? ""))) return FIRST_TIME_HINT;
  if (name === "NotAllowedError" || code === "ERROR_CEREMONY_ABORTED" || /NotAllowed|cancel|abort/i.test(e?.message ?? "")) return "已取消，或這台裝置沒有可用的 Face ID／指紋。";
  if (code === "passkey_disabled") return "網站還沒開啟 Face ID 登入功能，請聯絡平台管理員。";
  if (code === "webauthn_credential_exists" || name === "InvalidStateError") return "這台裝置已經加過了，不用重複新增。";
  if (code === "webauthn_credential_not_found") return "找不到這台裝置的登入資料，可能已被移除，請先用密碼登入後重新新增。";
  if (code === "too_many_passkeys") return "已達可新增的裝置數量上限，請先移除不用的裝置。";
  if (code === "webauthn_challenge_expired" || code === "webauthn_challenge_not_found") return "等待太久已逾時，請再按一次。";
  return "Face ID 驗證沒有成功，請再試一次，或改用密碼登入。";
}

const noopSubscribe = () => () => {};
/** 回傳 true／false；伺服器端畫面先回 null（還不知道），避免畫面閃動錯誤。 */
export function usePasskeySupport(): boolean | null {
  return useSyncExternalStore(noopSubscribe, passkeySupported, () => null);
}
