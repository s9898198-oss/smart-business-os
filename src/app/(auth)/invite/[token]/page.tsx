import Link from "next/link";
import { lookupInvitation } from "@/lib/invitations";
import { getSessionUser } from "@/lib/session";
import { createAdminClient } from "@/lib/supabase/admin";
import { Notice } from "@/components/ui/misc";
import { ExistingUserAccept, NewUserForm } from "./forms";

export const metadata = { title: "接受邀請" };

export default async function InvitePage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const inv = await lookupInvitation(token);
  if (!inv || inv.state !== "valid") {
    return (
      <>
        <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">邀請已使用或已過期</h1>
        <p className="m-0 text-subtle-foreground">每個邀請連結只能使用一次，而且 72 小時後失效。請聯絡邀請你的人重新寄送。</p>
        <Link href="/login" className="text-[14px] underline underline-offset-4">前往登入</Link>
      </>
    );
  }
  const where = inv.tenantName ?? "平台管理後台";
  const role = inv.partnerId ? `合作夥伴（${inv.partnerName ?? ""}），只看得到自己的案件與分潤` : inv.roleName ?? "平台管理員";
  const { data: existing } = await createAdminClient().from("profiles").select("id").ilike("email", inv.email).maybeSingle();
  const user = await getSessionUser();

  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">加入「{where}」</h1>
        <p className="m-0 text-subtle-foreground">身分：{role}・帳號：{inv.email}</p>
      </div>
      {existing ? (
        user && user.email.toLowerCase() === inv.email.toLowerCase() ? (
          <ExistingUserAccept token={token} />
        ) : (
          <>
            <Notice>這個 Email 已經有帳號。請先用 {inv.email} 登入，登入後會回到這一頁。</Notice>
            <Link href={`/login?next=${encodeURIComponent(`/invite/${token}`)}`} className="inline-flex h-11 items-center justify-center rounded-md bg-foreground text-on-foreground font-medium">登入後接受邀請</Link>
          </>
        )
      ) : (
        <NewUserForm token={token} email={inv.email} suggestMfa={!!inv.platformRole || inv.roleName === "老闆"} />
      )}
    </>
  );
}
