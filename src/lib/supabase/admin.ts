import "server-only";
import { createClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

/**
 * 高權限連線（略過 RLS）。只能在伺服器使用，而且呼叫前必須已經完成權限檢查。
 * 每一次使用都必須明確帶入 tenant_id。
 */
export function createAdminClient() {
  return createClient(env.supabaseUrl(), env.supabaseSecretKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
