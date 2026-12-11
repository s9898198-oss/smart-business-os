"use client";
import { useActionState } from "react";
import { acceptAsExistingUser, acceptAsNewUser } from "./actions";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";

export function NewUserForm({ token, email, suggestMfa }: { token: string; email: string; suggestMfa: boolean }) {
  const [state, action] = useActionState(acceptAsNewUser, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      {/* 讓瀏覽器／密碼管理工具把「帳號＋密碼」一起記住 */}
      <Field label="帳號（Email）" htmlFor="username"><Input id="username" type="email" value={email} readOnly autoComplete="username" /></Field>
      <Field label="你的姓名" htmlFor="name"><Input id="name" name="name" autoComplete="name" required maxLength={40} /></Field>
      <Field label="設定密碼" htmlFor="password" hint="至少 10 個字元"><Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} /></Field>
      <Field label="再輸入一次密碼" htmlFor="confirm"><Input id="confirm" name="confirm" type="password" autoComplete="new-password" required /></Field>
      {suggestMfa ? <p className="m-0 text-[13px] text-muted-foreground">建立後，建議到「帳號安全」開啟兩步驟驗證，帳號更安全（可自行選擇）。</p> : null}
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
      <SubmitButton kind="primary" className="w-full">接受邀請並建立帳號</SubmitButton>
    </form>
  );
}

export function ExistingUserAccept({ token }: { token: string }) {
  const [state, action] = useActionState(acceptAsExistingUser, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
      <SubmitButton kind="primary" className="w-full">接受邀請</SubmitButton>
    </form>
  );
}
