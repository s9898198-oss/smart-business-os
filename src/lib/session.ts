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
  isPlatformAdmin: boolean; // 平台管理員且已通過兩步驟驗證
  mfaRequired: boolean;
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
  const [{ data: staff }, { data: ownerRows }, { data: factors }] = await Promise.all([
    admin.from("platform_staff").select("platform_role").eq("user_id", userId).maybeSingle(),
    admin.from("memberships").select("id, roles!inner(requires_mfa)").eq("user_id", userId).eq("status", "active").eq("roles.requires_mfa", true).limit(1),
    supabase.auth.mfa.listFactors(),
  ]);
  const hasVerifiedFactor = (factors?.totp ?? []).some((f) => f.status === "verified");
  const isPlatformStaff = !!staff && ["owner", "admin"].includes(staff.platform_role);
  return {
    id: userId,
    email: (claims.email as string) ?? "",
    aal,
    isPlatformStaff,
    isPlatformAdmin: isPlatformStaff && aal === "aal2",
    mfaRequired: isPlatformStaff || (ownerRows?.length ?? 0) > 0 || hasVerifiedFactor,
    hasVerifiedFactor,
  };
});

/** 需要登入；需要兩步驟驗證的身分若尚未通過，導向驗證頁。 */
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
