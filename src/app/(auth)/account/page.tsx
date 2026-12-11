import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { safeNext } from "@/lib/safe-next";
import { Notice } from "@/components/ui/misc";
import { DisableMfaForm } from "./forms";
import { AddPasskeyButton, RemovePasskeyForm } from "@/components/passkey/passkey-manage";
import { createAdminClient } from "@/lib/supabase/admin";
import { formatDateTime } from "@/components/ui/misc";

export const metadata = { title: "帳號安全" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ next?: string; done?: string }> }) {
  const sp = await searchParams;
  const back = safeNext(sp.next);
  const user = await requireUser("/account");
  if (!user) redirect("/login");
  const self = `/account?next=${encodeURIComponent(back)}`;
  // 只列出「自己」帳號底下的 Face ID／指紋裝置
  const { data: passkeyData } = await createAdminClient().auth.admin.passkey.listPasskeys({ userId: user.id });
  const passkeys = [...(passkeyData ?? [])].sort((a, b) => a.created_at.localeCompare(b.created_at));
  return (
    <>
      <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">帳號安全</h1>
      <p className="m-0 text-subtle-foreground">{user.email}</p>
      {sp.done === "on" ? <Notice kind="ok">已開啟兩步驟驗證。</Notice> : null}
      {sp.done === "off" ? <Notice kind="ok">已關閉兩步驟驗證。</Notice> : null}
      {sp.done === "passkey-off" ? <Notice kind="ok">已移除這台裝置的 Face ID／指紋登入。</Notice> : null}
      <section className="flex flex-col gap-3 border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="font-semibold">Face ID／指紋登入</span>
          <span className={passkeys.length ? "text-ok text-[14px]" : "text-muted-foreground text-[14px]"}>{passkeys.length ? `已新增 ${passkeys.length} 台` : "未新增"}</span>
        </div>
        <p className="m-0 text-[14px] text-subtle-foreground">新增後，在這台裝置的登入頁按「用 Face ID／指紋登入」，刷臉或按指紋就能登入，不用打密碼。每台手機、電腦要各自新增一次。{user.hasVerifiedFactor ? "你有開兩步驟驗證，刷臉後仍要輸入 6 位數驗證碼。" : ""}</p>
        {passkeys.length ? (
          <ul className="m-0 flex list-none flex-col divide-y divide-border p-0">
            {passkeys.map((p) => (
              <li key={p.id} className="flex items-start justify-between gap-3 py-2">
                <div className="flex flex-col">
                  <span className="text-[15px]">{p.friendly_name || "未命名裝置"}</span>
                  <span className="text-[13px] text-muted-foreground">新增於 {formatDateTime(p.created_at)}{p.last_used_at ? `，上次使用 ${formatDateTime(p.last_used_at)}` : ""}</span>
                </div>
                <RemovePasskeyForm passkeyId={p.id} next={back} />
              </li>
            ))}
          </ul>
        ) : null}
        <AddPasskeyButton />
      </section>
      <section className="flex flex-col gap-3 border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="font-semibold">兩步驟驗證</span>
          <span className={user.hasVerifiedFactor ? "text-ok text-[14px]" : "text-muted-foreground text-[14px]"}>{user.hasVerifiedFactor ? "已開啟" : "未開啟"}</span>
        </div>
        {user.hasVerifiedFactor ? (
          <>
            <p className="m-0 text-[14px] text-subtle-foreground">登入時除了密碼，還要輸入手機驗證器 App 上的 6 位數字。同一台裝置沒有登出就不用重複輸入。</p>
            <DisableMfaForm next={back} />
          </>
        ) : (
          <>
            <p className="m-0 text-[14px] text-subtle-foreground">目前只用密碼登入。如果密碼外流，別人就能登入並看到、修改你的資料。{user.isPlatformStaff ? "你是平台管理員，可以管理所有商家，強烈建議開啟。" : "老闆帳號可以管理整家店，建議開啟。"}</p>
            <Link href={`/mfa?setup=1&next=${encodeURIComponent(self + "&done=on")}`} className="inline-flex h-11 items-center justify-center bg-foreground text-on-foreground text-[15px] font-medium rounded-[6px]">開啟兩步驟驗證</Link>
          </>
        )}
      </section>
      <Link href={back} className="text-[14px] text-subtle-foreground underline underline-offset-4">返回</Link>
    </>
  );
}
