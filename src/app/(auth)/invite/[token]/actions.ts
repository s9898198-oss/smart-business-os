"use server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { consumeInvitation, lookupInvitation, type InvitationView } from "@/lib/invitations";
import { getSessionUser } from "@/lib/session";
import { writeAudit } from "@/lib/audit";
import type { FormState } from "../../actions";

function destination(inv: InvitationView) {
  if (inv.partnerId) return "/partner";
  return inv.tenantSlug ? `/app/${inv.tenantSlug}` : "/admin";
}

async function logAccept(inv: InvitationView, userId: string) {
  await writeAudit({
    tenantId: inv.tenantId, actorId: userId, actorEmail: inv.email, action: "invitation.accept",
    targetType: "invitation", targetId: inv.id,
    summary: `${inv.email} 接受邀請，成為「${inv.partnerId ? `合作夥伴（${inv.partnerName ?? ""}）` : inv.roleName ?? "平台管理員"}」`,
  });
}

/** 新帳號：設定姓名與密碼，接受邀請。 */
export async function acceptAsNewUser(_: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("token") ?? "");
  const name = String(form.get("name") ?? "").trim();
  const p1 = String(form.get("password") ?? "");
  const p2 = String(form.get("confirm") ?? "");
  const inv = await lookupInvitation(token);
  if (!inv || inv.state !== "valid") return { error: "邀請已使用或已過期" };
  if (!name) return { error: "請輸入你的姓名" };
  const pw = z.string().min(10, "密碼至少 10 個字元").max(72).safeParse(p1);
  if (!pw.success) return { error: pw.error.issues[0].message };
  if (p1 !== p2) return { error: "兩次輸入的密碼不一樣" };

  const admin = createAdminClient();
  const { data: created, error } = await admin.auth.admin.createUser({
    email: inv.email, password: p1, email_confirm: true, user_metadata: { full_name: name },
  });
  if (error || !created.user) {
    return { error: error?.code === "email_exists" ? "這個 Email 已經有帳號，請先登入再接受邀請" : "建立帳號失敗，請稍後再試" };
  }
  const ok = await consumeInvitation(inv, created.user.id);
  if (!ok) {
    await admin.auth.admin.deleteUser(created.user.id);
    return { error: "邀請已使用或已過期" };
  }
  await admin.from("profiles").update({ full_name: name }).eq("id", created.user.id);
  await logAccept(inv, created.user.id);

  const supabase = await createClient();
  await supabase.auth.signInWithPassword({ email: inv.email, password: p1 });
  redirect(`/mfa?next=${encodeURIComponent(destination(inv))}`);
}

/** 已有帳號（例如同一人是 A 店老闆又被 B 店邀請）：用同一個 Email 登入後接受。 */
export async function acceptAsExistingUser(_: FormState, form: FormData): Promise<FormState> {
  const token = String(form.get("token") ?? "");
  const inv = await lookupInvitation(token);
  if (!inv || inv.state !== "valid") return { error: "邀請已使用或已過期" };
  const user = await getSessionUser();
  if (!user) return { error: "請先登入" };
  if (user.email.toLowerCase() !== inv.email.toLowerCase()) return { error: `這封邀請是寄給 ${inv.email}，請用那個 Email 登入` };
  const ok = await consumeInvitation(inv, user.id);
  if (!ok) return { error: "邀請已使用或已過期" };
  await logAccept(inv, user.id);
  redirect(`/mfa?next=${encodeURIComponent(destination(inv))}`);
}
