"use server";
import { createHash } from "node:crypto";
import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendPendingBookingEmails } from "@/lib/booking-mail";
import type { FormResult } from "@/components/ui/action-form";

/**
 * 顧客線上預約的伺服器動作。全部經過資料庫公開函式（只認有效連結、重算空檔、防重送、防洗單），
 * 這裡不直接讀寫資料表。Email 寄送用伺服器權限，只寄給這筆預約自己的顧客。
 */
const str = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const zh = (m?: string) => (m && /[一-鿿]/.test(m) ? m : "送出失敗，請重新整理後再試一次");
const tokenOk = (t: string) => /^[0-9a-f]{48}$/.test(t);

async function mailFor(token: string) {
  const admin = createAdminClient();
  const { data } = await admin.from("appointments").select("id, tenant_id").eq("manage_token_hash", createHash("sha256").update(token).digest("hex")).maybeSingle();
  if (data) await sendPendingBookingEmails(data.tenant_id, { [data.id]: token });
}

export async function publicBook(_: FormResult, form: FormData): Promise<FormResult> {
  const db = await createClient();
  const { data, error } = await db.rpc("public_book", {
    p_code: str(form, "code"), p_name: str(form, "name"), p_phone: str(form, "phone"), p_email: str(form, "email"),
    p_services: str(form, "services").split(",").filter(Boolean), p_staff: str(form, "staff") || null, p_starts_at: str(form, "start"),
    p_note: str(form, "note").slice(0, 500), p_idem: str(form, "idem"),
  });
  if (error) return { ok: false, message: zh(error.message) };
  const token = (data as { token: string }).token;
  try { await mailFor(token); } catch (e) { console.error("[booking] 寄信失敗", e); }
  redirect(`/b/m/${token}?new=1`);
}

export async function publicCancel(_: FormResult, form: FormData): Promise<FormResult> {
  const token = str(form, "token");
  if (!tokenOk(token)) return { ok: false, message: "連結不正確" };
  if (form.get("sure") !== "on") return { ok: false, message: "請先勾選確認取消" };
  const db = await createClient();
  const { error } = await db.rpc("public_cancel", { p_token: token });
  if (error) return { ok: false, message: zh(error.message) };
  try { await mailFor(token); } catch (e) { console.error("[booking] 寄信失敗", e); }
  revalidatePath(`/b/m/${token}`);
  // 換成乾淨的網址：拿掉上一個動作（?new、?moved）留下的提示，畫面只依目前狀態顯示「已取消」
  redirect(`/b/m/${token}?cancelled=1`);
}

export async function publicReschedule(_: FormResult, form: FormData): Promise<FormResult> {
  const token = str(form, "token");
  if (!tokenOk(token)) return { ok: false, message: "連結不正確" };
  const db = await createClient();
  const { error } = await db.rpc("public_reschedule", { p_token: token, p_starts_at: str(form, "start"), p_staff: str(form, "staff") || null });
  if (error) return { ok: false, message: zh(error.message) };
  try { await mailFor(token); } catch (e) { console.error("[booking] 寄信失敗", e); }
  redirect(`/b/m/${token}?moved=1`);
}
