import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { generateSync } from "otplib";

export const URL_ = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "http://127.0.0.1:54321";
export const ANON = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
export const SECRET = process.env.SUPABASE_SECRET_KEY!;

export const admin = createClient(URL_, SECRET, { auth: { persistSession: false } });
export const anon = () => createClient(URL_, ANON, { auth: { persistSession: false } });

const RUN = Date.now().toString(36);
export const uniq = (s: string) => `${s}-${RUN}`;

export async function makeUser(label: string, password = "Test-password-123"): Promise<{ id: string; email: string; password: string }> {
  const email = `${label}-${RUN}@example.test`;
  const { data, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  if (error) throw error;
  return { id: data.user.id, email, password };
}

/** 以使用者身分登入；mfa = true 時完成 TOTP 設定與驗證，取得 aal2。 */
export async function signIn(u: { email: string; password: string }, mfa: boolean): Promise<SupabaseClient> {
  const c = createClient(URL_, ANON, { auth: { persistSession: false } });
  const { error } = await c.auth.signInWithPassword({ email: u.email, password: u.password });
  if (error) throw error;
  if (mfa) {
    const { data: f, error: e1 } = await c.auth.mfa.enroll({ factorType: "totp", friendlyName: "test-" + Math.random() });
    if (e1) throw e1;
    const code = generateSync({ secret: f.totp.secret });
    const { error: e2 } = await c.auth.mfa.challengeAndVerify({ factorId: f.id, code });
    if (e2) throw e2;
  }
  return c;
}

export async function roleId(key: string) {
  const { data } = await admin.from("roles").select("id").is("tenant_id", null).eq("key", key).single();
  return data!.id as string;
}

export function taipeiDate(offsetDays: number) {
  const d = new Date(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date()));
  d.setDate(d.getDate() + offsetDays);
  return d.toISOString().slice(0, 10);
}
