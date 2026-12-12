import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { hashToken, newToken } from "@/lib/tokens";
import { sendMail } from "@/lib/mailer";
import { env } from "@/lib/env";
import { BRAND_SHORT } from "@/components/brand";

export const INVITE_TTL_HOURS = 72;

export type InviteResult = { link: string; mailed: boolean; mailError?: string };

/**
 * 建立邀請並寄信。呼叫前必須已完成權限檢查。
 * 產生一次性 token，資料庫只存雜湊值；完整連結只會出現在信裡與這次的回傳值。
 */
export async function createInvitation(args: {
  tenantId: string | null;
  tenantName: string | null;
  email: string;
  roleId?: string;
  roleName?: string;
  platformRole?: "owner" | "admin";
  /** 合作夥伴邀請：接受後把帳號綁到這位合作夥伴（只能看自己的分潤） */
  partnerId?: string;
  invitedBy: string | null;
}): Promise<InviteResult & { invitationId: string }> {
  const admin = createAdminClient();
  const token = newToken();
  const { data, error } = await admin
    .from("invitations")
    .insert({
      tenant_id: args.tenantId,
      email: args.email,
      role_id: args.roleId ?? null,
      platform_role: args.platformRole ?? null,
      partner_id: args.partnerId ?? null,
      token_hash: hashToken(token),
      expires_at: new Date(Date.now() + INVITE_TTL_HOURS * 3600 * 1000).toISOString(),
      invited_by: args.invitedBy,
    })
    .select("id")
    .single();
  if (error || !data) throw new Error("建立邀請失敗：" + (error?.message ?? ""));
  const link = `${env.siteUrl()}/invite/${token}`;
  const where = args.tenantName ?? `${BRAND_SHORT} 平台管理後台`;
  const who = args.partnerId ? "合作夥伴" : args.roleName ?? (args.platformRole ? "平台管理員" : "成員");
  const mail = await sendMail(
    args.email,
    `【${BRAND_SHORT}】邀請你加入 ${where}`,
    [`你被邀請以「${who}」身分加入「${where}」。`, `請在 ${INVITE_TTL_HOURS} 小時內按下面的按鈕，設定密碼${args.platformRole || args.roleName === "老闆" ? "和兩步驟驗證" : ""}後就能登入。`, "這個連結只能使用一次。如果你不認識寄件者，請直接刪除這封信。"],
    { label: "接受邀請", url: link },
  );
  return { invitationId: data.id, link, mailed: mail.sent, mailError: mail.sent ? undefined : mail.reason };
}

export type InvitationView = {
  id: string;
  email: string;
  tenantId: string | null;
  tenantName: string | null;
  tenantSlug: string | null;
  roleId: string | null;
  roleName: string | null;
  platformRole: string | null;
  partnerId: string | null;
  partnerName: string | null;
  state: "valid" | "used" | "expired" | "revoked" | "tenant_inactive";
};

export async function lookupInvitation(token: string): Promise<InvitationView | null> {
  if (!/^[A-Za-z0-9_-]{20,100}$/.test(token)) return null;
  const admin = createAdminClient();
  const { data } = await admin
    .from("invitations")
    .select("id, email, tenant_id, role_id, platform_role, partner_id, expires_at, accepted_at, revoked_at, tenants(name, slug, status), roles(name), partners(name, status)")
    .eq("token_hash", hashToken(token))
    .maybeSingle();
  if (!data) return null;
  const t = (Array.isArray(data.tenants) ? data.tenants[0] : data.tenants) as { name: string; slug: string; status: string } | null;
  const r = (Array.isArray(data.roles) ? data.roles[0] : data.roles) as { name: string } | null;
  const pa = (Array.isArray(data.partners) ? data.partners[0] : data.partners) as { name: string; status: string } | null;
  let state: InvitationView["state"] = "valid";
  if (data.accepted_at) state = "used";
  else if (data.revoked_at) state = "revoked";
  else if (new Date(data.expires_at) < new Date()) state = "expired";
  else if (t && !["trial", "active"].includes(t.status)) state = "tenant_inactive";
  else if (data.partner_id && pa?.status !== "active") state = "revoked";
  return {
    id: data.id, email: data.email, tenantId: data.tenant_id, tenantName: t?.name ?? null, tenantSlug: t?.slug ?? null,
    roleId: data.role_id, roleName: r?.name ?? null, platformRole: data.platform_role,
    partnerId: data.partner_id, partnerName: pa?.name ?? null, state,
  };
}

/** 一次性：只有第一個成功把 accepted_at 從空白改掉的人能用。 */
export async function consumeInvitation(inv: InvitationView, userId: string): Promise<boolean> {
  const admin = createAdminClient();
  const { data } = await admin
    .from("invitations")
    .update({ accepted_at: new Date().toISOString(), accepted_by: userId })
    .eq("id", inv.id)
    .is("accepted_at", null)
    .is("revoked_at", null)
    .gt("expires_at", new Date().toISOString())
    .select("id");
  if (!data?.length) return false;
  if (inv.tenantId && inv.partnerId) {
    const { error } = await admin.from("partners").update({ user_id: userId }).eq("id", inv.partnerId).eq("tenant_id", inv.tenantId);
    if (error) throw new Error("綁定合作夥伴失敗");
  } else if (inv.tenantId && inv.roleId) {
    const { error } = await admin
      .from("memberships")
      .upsert({ tenant_id: inv.tenantId, user_id: userId, role_id: inv.roleId, status: "active" }, { onConflict: "tenant_id,user_id" });
    if (error) throw new Error("建立成員資格失敗");
  } else if (inv.platformRole) {
    const { error } = await admin.from("platform_staff").upsert({ user_id: userId, platform_role: inv.platformRole });
    if (error) throw new Error("建立平台管理員失敗");
  }
  return true;
}
