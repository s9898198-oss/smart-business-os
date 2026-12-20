import "server-only";
import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { PROVIDERS, enabledProviders, socialConfig, syncEnabled } from "./sync";

/**
 * 開「社群排程／報價與案件／案件」頁時，打開同步的平台距離上次超過 10 分鐘就在背景更新。
 * 不擋畫面；只開給設定的那一家；關掉的平台不打 API（業主 2026-12-19：已發布、排程了，案件都沒更新）。
 */
export function syncSocialOnOpen(tenant: { id: string; slug: string }): void {
  const cfg = socialConfig();
  if (cfg.tenantSlug !== tenant.slug || !PROVIDERS.some((p) => cfg.keys[p])) return;
  after(async () => {
    const admin = createAdminClient();
    if (!(await enabledProviders(admin, tenant.id)).size) return;
    await syncEnabled(admin, tenant.id, "auto", { staleMinutes: 10 });
  });
}
