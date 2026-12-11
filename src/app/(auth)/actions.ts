"use server";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { REMEMBER_COOKIE } from "@/lib/remember";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMail } from "@/lib/mailer";
import { env } from "@/lib/env";
import { BRAND_SHORT } from "@/components/brand";
import { safeNext } from "@/lib/safe-next";
import { getSessionUser } from "@/lib/session";
import { writeAudit } from "@/lib/audit";

export type FormState = { error?: string; ok?: string } | undefined;

export async function login(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  const password = String(form.get("password") ?? "");
  const next = safeNext(String(form.get("next") ?? ""));
  if (!email || !password) return { error: "請輸入 Email 和密碼" };
  const remember = form.get("remember") === "1";
  const cookieStore = await cookies();
  // 勾「記住我」：保持登入約一年；沒勾：關掉瀏覽器就登出
  cookieStore.set(REMEMBER_COOKIE, remember ? "1" : "0", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", ...(remember ? { maxAge: 60 * 60 * 24 * 365 } : {}) });
  const supabase = await createClient({ remember });
  const { error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) return { error: "Email 或密碼不正確，或嘗試次數太多，請稍後再試" };
  redirect(`/mfa?next=${encodeURIComponent(next)}`);
}

export async function requestPasswordReset(_: FormState, form: FormData): Promise<FormState> {
  const email = String(form.get("email") ?? "").trim().toLowerCase();
  if (!z.email().safeParse(email).success) return { error: "Email 格式不正確" };
  const generic = { ok: "如果這個 Email 有帳號，我們已寄出重設密碼的信，請在 1 小時內點信中的按鈕。" };
  const admin = createAdminClient();
  const { data, error } = await admin.auth.admin.generateLink({ type: "recovery", email });
  if (error || !data?.properties?.hashed_token) return generic; // 不透露帳號是否存在
  const url = `${env.siteUrl()}/auth/confirm?token_hash=${data.properties.hashed_token}&type=recovery&next=/reset-password`;
  await sendMail(email, `【${BRAND_SHORT}】重設密碼`, ["我們收到重設密碼的要求。", "如果不是你本人操作，請忽略這封信，你的密碼不會改變。"], { label: "重設密碼", url });
  return generic;
}

const passwordSchema = z.string().min(10, "密碼至少 10 個字元").max(72, "密碼最多 72 個字元");

export async function resetPassword(_: FormState, form: FormData): Promise<FormState> {
  const user = await getSessionUser();
  if (!user) return { error: "重設連結已失效，請重新申請" };
  const p1 = String(form.get("password") ?? "");
  const p2 = String(form.get("confirm") ?? "");
  const parsed = passwordSchema.safeParse(p1);
  if (!parsed.success) return { error: parsed.error.issues[0].message };
  if (p1 !== p2) return { error: "兩次輸入的密碼不一樣" };
  const supabase = await createClient();
  const { error } = await supabase.auth.updateUser({ password: p1 });
  if (error) return { error: "密碼更新失敗：" + (error.code === "same_password" ? "新密碼不能和舊密碼相同" : "請重新申請重設連結") };
  redirect("/select");
}

export async function startMfaEnroll(): Promise<{ factorId: string; qr: string; secret: string } | { error: string }> {
  const supabase = await createClient();
  const { data: claims } = await supabase.auth.getClaims();
  if (!claims?.claims) return { error: "請先登入" };
  // 清掉之前沒完成的設定
  const { data: factors } = await supabase.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    if (f.status === "unverified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const { data, error } = await supabase.auth.mfa.enroll({ factorType: "totp", friendlyName: `${BRAND_SHORT}-${Date.now()}`, issuer: BRAND_SHORT });
  if (error || !data) return { error: "無法開始設定兩步驟驗證，請重新整理再試" };
  return { factorId: data.id, qr: data.totp.qr_code, secret: data.totp.secret };
}

export async function verifyMfa(_: FormState, form: FormData): Promise<FormState> {
  const code = String(form.get("code") ?? "").replace(/\s/g, "");
  const factorId = String(form.get("factorId") ?? "");
  const enrolling = form.get("enrolling") === "1";
  const next = safeNext(String(form.get("next") ?? ""));
  if (!/^\d{6}$/.test(code)) return { error: "請輸入驗證器 App 上的 6 位數字" };
  const supabase = await createClient();
  const { error } = await supabase.auth.mfa.challengeAndVerify({ factorId, code });
  if (error) return { error: "驗證碼不正確或已過期，請輸入 App 上最新的數字" };
  if (enrolling) {
    const user = await getSessionUser();
    await writeAudit({ tenantId: null, actorId: user?.id ?? null, actorEmail: user?.email ?? null, action: "auth.mfa_enrolled", summary: "完成兩步驟驗證設定" });
  }
  redirect(next);
}

/** 本人關閉兩步驟驗證（D-036）。需要這次登入已通過驗證，避免只拿到密碼的人把它關掉。 */
export async function disableMfa(_: FormState, form: FormData): Promise<FormState> {
  const next = safeNext(String(form.get("next") ?? ""));
  if (form.get("confirm") !== "1") return { error: "請先勾選確認" };
  const user = await getSessionUser();
  if (!user) return { error: "請先登入" };
  if (user.aal !== "aal2") return { error: "請先登出再登入並輸入驗證碼，才能關閉兩步驟驗證" };
  const supabase = await createClient();
  const { data: factors } = await supabase.auth.mfa.listFactors();
  for (const f of factors?.all ?? []) {
    const { error } = await supabase.auth.mfa.unenroll({ factorId: f.id });
    if (error) return { error: "關閉失敗，請重新整理再試" };
  }
  await writeAudit({ tenantId: null, actorId: user.id, actorEmail: user.email, action: "auth.mfa_disabled", summary: "關閉兩步驟驗證" });
  redirect(`/account?next=${encodeURIComponent(next)}&done=off`);
}

/** 用 Face ID／指紋（通行密鑰）登入成功後：記住這台裝置，再交給兩步驟驗證頁判斷要不要輸入驗證碼。 */
export async function afterPasskeyLogin(nextRaw: string): Promise<string> {
  const next = safeNext(nextRaw);
  const cookieStore = await cookies();
  cookieStore.set(REMEMBER_COOKIE, "1", { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: 60 * 60 * 24 * 365 });
  const user = await getSessionUser();
  if (user) await writeAudit({ tenantId: null, actorId: user.id, actorEmail: user.email, action: "auth.passkey_login", summary: "用 Face ID／指紋登入" });
  return `/mfa?next=${encodeURIComponent(next)}`;
}

/** 新增 Face ID／指紋裝置後：向 Supabase 查最新加入的裝置，寫入稽核紀錄。 */
export async function passkeyAdded(): Promise<void> {
  const user = await getSessionUser();
  if (!user || (user.mfaRequired && user.aal !== "aal2")) return;
  const { data } = await createAdminClient().auth.admin.passkey.listPasskeys({ userId: user.id });
  const newest = [...(data ?? [])].sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
  if (!newest) return;
  await writeAudit({ tenantId: null, actorId: user.id, actorEmail: user.email, action: "auth.passkey_added", targetType: "passkey", targetId: newest.id, summary: `新增 Face ID／指紋裝置：${newest.friendly_name ?? "未命名裝置"}` });
}

/** 移除自己的一台 Face ID／指紋裝置。只能移除自己帳號底下的裝置。 */
export async function removePasskey(_: FormState, form: FormData): Promise<FormState> {
  const user = await getSessionUser();
  if (!user || (user.mfaRequired && user.aal !== "aal2")) return { error: "請重新登入" };
  const passkeyId = String(form.get("passkeyId") ?? "");
  const next = safeNext(String(form.get("next") ?? ""));
  const admin = createAdminClient();
  const { data } = await admin.auth.admin.passkey.listPasskeys({ userId: user.id });
  const target = (data ?? []).find((p) => p.id === passkeyId);
  if (!target) return { error: "找不到這台裝置，可能已經移除了" };
  const { error } = await admin.auth.admin.passkey.deletePasskey({ userId: user.id, passkeyId });
  if (error) return { error: "移除失敗，請稍後再試" };
  await writeAudit({ tenantId: null, actorId: user.id, actorEmail: user.email, action: "auth.passkey_removed", targetType: "passkey", targetId: passkeyId, summary: `移除 Face ID／指紋裝置：${target.friendly_name ?? "未命名裝置"}` });
  redirect(`/account?next=${encodeURIComponent(next)}&done=passkey-off`);
}
