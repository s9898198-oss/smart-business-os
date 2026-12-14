import "server-only";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import type { TenantContext } from "@/lib/tenant";

/**
 * 個人偏好（F2）：存在帳號上（資料表 user_preferences），換手機、換電腦都還在。
 * 每家商家分開記；只能讀寫自己的（資料庫 RLS）。只收這裡列的項目與值，資料庫也有同樣的檢查。
 */
export const PREFERENCES = {
  /** 首頁：全店（shop）／我的工作（mine）。老闆、店長自己也接客時才有得切換 */
  home_view: z.enum(["shop", "mine"]),
  /** 預約總表：人員分欄（cols）／當日清單（list） */
  booking_view: z.enum(["cols", "list"]),
} as const;
export type PrefKey = keyof typeof PREFERENCES;
export type PrefValue<K extends PrefKey> = z.infer<(typeof PREFERENCES)[K]>;

export const isPrefKey = (k: string): k is PrefKey => Object.hasOwn(PREFERENCES, k);

/** 讀偏好；沒設定、讀不到或值不認得都回 null（＝預設畫面），不會讓頁面打不開 */
export async function getPreference<K extends PrefKey>(ctx: TenantContext, key: K): Promise<PrefValue<K> | null> {
  const db = await createClient();
  const { data, error } = await db.from("user_preferences").select("value")
    .eq("user_id", ctx.user.id).eq("tenant_id", ctx.tenant.id).eq("key", key).maybeSingle();
  if (error || !data) return null;
  const r = PREFERENCES[key].safeParse(data.value);
  return r.success ? (r.data as PrefValue<K>) : null;
}

/** 存偏好（以使用者自己的身分寫，RLS 只准寫自己的那一列） */
export async function setPreference(ctx: TenantContext, key: string, value: unknown): Promise<boolean> {
  if (!isPrefKey(key)) return false;
  const v = PREFERENCES[key].safeParse(value);
  if (!v.success) return false;
  const db = await createClient();
  const { error } = await db.from("user_preferences").upsert(
    { user_id: ctx.user.id, tenant_id: ctx.tenant.id, key, value: v.data, updated_at: new Date().toISOString() },
    { onConflict: "user_id,tenant_id,key" },
  );
  if (error) console.error(`[preferences] 存 ${key} 失敗：${error.message}`);
  return !error;
}
