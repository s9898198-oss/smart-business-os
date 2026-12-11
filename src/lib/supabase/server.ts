import "server-only";
import { createServerClient } from "@supabase/ssr";
import { cookies } from "next/headers";
import { env } from "@/lib/env";
import { REMEMBER_COOKIE, applyRemember } from "@/lib/remember";

/** 以「目前登入者」身分連線：所有查詢都受資料庫 RLS 規則限制。 */
export async function createClient(opts?: { remember?: boolean }) {
  const cookieStore = await cookies();
  const remember = opts?.remember ?? cookieStore.get(REMEMBER_COOKIE)?.value !== "0";
  return createServerClient(env.supabaseUrl(), env.supabasePublishableKey(), {
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) cookieStore.set(name, value, applyRemember(options, remember));
        } catch {
          // 在 Server Component 中無法寫 cookie；proxy.ts 會負責更新登入狀態。
        }
      },
    },
  });
}
