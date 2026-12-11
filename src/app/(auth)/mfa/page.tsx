import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/safe-next";
import { MfaEnroll, MfaVerify } from "./forms";

export const metadata = { title: "兩步驟驗證" };

export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const next = safeNext((await searchParams).next);
  const user = await getSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  if (user.aal === "aal2" || !user.mfaRequired) redirect(next);

  if (user.hasVerifiedFactor) {
    const supabase = await createClient();
    const { data } = await supabase.auth.mfa.listFactors();
    const factor = data?.totp.find((f) => f.status === "verified");
    return (
      <>
        <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">輸入驗證碼</h1>
        <p className="m-0 text-subtle-foreground">打開手機的驗證器 App（例如 Google Authenticator），輸入「BOS」顯示的 6 位數字（較早設定的帳號會顯示舊名稱 Smart Business OS）。</p>
        <MfaVerify factorId={factor!.id} next={next} />
      </>
    );
  }
  return (
    <>
      <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">設定兩步驟驗證</h1>
      <p className="m-0 text-subtle-foreground">你的身分（平台管理員或商家老闆）需要兩步驟驗證，帳號被盜用時才擋得住。只需要設定一次。</p>
      <MfaEnroll next={next} />
    </>
  );
}
