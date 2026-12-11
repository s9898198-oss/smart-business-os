import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { safeNext } from "@/lib/safe-next";
import { MfaEnroll, MfaVerify } from "./forms";

export const metadata = { title: "兩步驟驗證" };

export default async function MfaPage({ searchParams }: { searchParams: Promise<{ next?: string; setup?: string }> }) {
  const sp = await searchParams;
  const next = safeNext(sp.next);
  const user = await getSessionUser();
  if (!user) redirect(`/login?next=${encodeURIComponent(next)}`);
  // 兩步驟驗證由本人選擇：沒開的人直接進去；要開的人從「帳號安全」頁帶 setup=1 進來
  if (user.aal === "aal2") redirect(next);
  if (!user.hasVerifiedFactor && sp.setup !== "1") redirect(next);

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
      <p className="m-0 text-subtle-foreground">開啟後，每次在新的裝置登入，除了密碼還要輸入手機上的 6 位數字。就算密碼外流，別人也登不進來。只需要設定一次。</p>
      <MfaEnroll next={next} />
    </>
  );
}
