import { requireUser } from "@/lib/session";
import { ResetForm } from "./form";

export const metadata = { title: "設定新密碼" };

export default async function ResetPasswordPage() {
  const user = await requireUser("/reset-password");
  return (
    <>
      <h1 className="m-0 text-[22px] font-semibold">設定新密碼</h1>
      <p className="m-0 text-subtle-foreground">帳號：{user.email}</p>
      <ResetForm />
    </>
  );
}
