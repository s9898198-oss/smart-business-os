import "server-only";
import { cache } from "react";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

export type SessionUser = {
  id: string;
  email: string;
  aal: "aal1" | "aal2";
  isPlatformStaff: boolean;
  isPlatformAdmin: boolean; // 平台管理員，且這次登入滿足他自己的兩步驟設定
  mfaRequired: boolean; // 本人有開兩步驟 → 這次登入要輸入驗證碼
  hasVerifiedFactor: boolean;
};

/** 讀取並驗證目前登入者（同一個請求只查一次）。 */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const supabase = await createClient();
  const { data } = await supabase.auth.getClaims();
  const claims = data?.claims;
  if (!claims?.sub) return null;
  const userId = claims.sub as string;
  const aal = (claims.aal as "aal1" | "aal2") ?? "aal1";

  // 用高權限連線讀「自己的」身分資訊（只帶入自己的 user id）
  const admin = createAdminClient();
  const [{ data: staff }, { data: factors }] = await Promise.all([
    admin.from("platform_staff").select("platform_role").eq("user_id", userId).maybeSingle(),
    supabase.auth.mfa.listFactors(),
  ]);
  const hasVerifiedFactor = (factors?.totp ?? []).some((f) => f.status === "verified");
  const isPlatformStaff = !!staff && ["owner", "admin"].includes(staff.platform_role);
  // 兩步驟驗證由本人選擇（D-036）：有開才要求，沒開只用密碼即可
  const mfaOk = !hasVerifiedFactor || aal === "aal2";
  return {
    id: userId,
    email: (claims.email as string) ?? "",
    aal,
    isPlatformStaff,
    isPlatformAdmin: isPlatformStaff && mfaOk,
    mfaRequired: hasVerifiedFactor,
    hasVerifiedFactor,
  };
});

/** 需要登入；本人有開兩步驟驗證但這次還沒輸入驗證碼，導向驗證頁。 */
export async function requireUser(next?: string): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect(`/login${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  if (user.mfaRequired && user.aal !== "aal2") {
    redirect(`/mfa${next ? `?next=${encodeURIComponent(next)}` : ""}`);
  }
  return user;
}

export async function requirePlatformAdmin(): Promise<SessionUser> {
  const user = await requireUser("/admin");
  if (!user.isPlatformAdmin) redirect("/select");
  return user;
}
