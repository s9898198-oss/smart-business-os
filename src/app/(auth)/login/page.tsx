import Link from "next/link";
import { LoginForm } from "./form";

export const metadata = { title: "登入" };

export default async function LoginPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const { next } = await searchParams;
  return (
    <>
      <h1 className="m-0 text-[22px] font-semibold">登入</h1>
      <LoginForm next={next ?? ""} />
      <Link href="/forgot" className="text-[14px] text-subtle-foreground underline underline-offset-4">忘記密碼</Link>
    </>
  );
}
