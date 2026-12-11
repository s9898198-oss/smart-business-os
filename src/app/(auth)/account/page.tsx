import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { safeNext } from "@/lib/safe-next";
import { Notice } from "@/components/ui/misc";
import { DisableMfaForm } from "./forms";

export const metadata = { title: "帳號安全" };

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ next?: string; done?: string }> }) {
  const sp = await searchParams;
  const back = safeNext(sp.next);
  const user = await requireUser("/account");
  if (!user) redirect("/login");
  const self = `/account?next=${encodeURIComponent(back)}`;
  return (
    <>
      <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">帳號安全</h1>
      <p className="m-0 text-subtle-foreground">{user.email}</p>
      {sp.done === "on" ? <Notice kind="ok">已開啟兩步驟驗證。</Notice> : null}
      {sp.done === "off" ? <Notice kind="ok">已關閉兩步驟驗證。</Notice> : null}
      <section className="flex flex-col gap-3 border border-border bg-surface p-4">
        <div className="flex items-center justify-between gap-3">
          <span className="font-semibold">兩步驟驗證</span>
          <span className={user.hasVerifiedFactor ? "text-ok text-[14px]" : "text-muted-foreground text-[14px]"}>{user.hasVerifiedFactor ? "已開啟" : "未開啟"}</span>
        </div>
        {user.hasVerifiedFactor ? (
          <>
            <p className="m-0 text-[14px] text-subtle-foreground">登入時除了密碼，還要輸入手機驗證器 App 上的 6 位數字。同一台裝置沒有登出就不用重複輸入。</p>
            <DisableMfaForm next={back} isPlatform={user.isPlatformStaff} />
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
