import Link from "next/link";
import { LoginForm } from "./form";
import { getT } from "@/lib/i18n/server";
import { PasskeyLogin } from "@/components/passkey/passkey-login";

export const metadata = { title: "登入" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const [{ next }, t] = await Promise.all([searchParams, getT()]);
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="m-0 text-[24px] font-bold tracking-[-0.02em]">{t("登入")}</h1>
        <p className="m-0 text-[14px] text-subtle-foreground">{t("用受邀請的 Email 登入你的工作區。")}</p>
      </div>
      <LoginForm next={next ?? ""} />
      <PasskeyLogin next={next ?? ""} />
      <Link href="/forgot" className="text-[14px] text-subtle-foreground underline underline-offset-4">{t("忘記密碼")}</Link>
    </>
  );
}
