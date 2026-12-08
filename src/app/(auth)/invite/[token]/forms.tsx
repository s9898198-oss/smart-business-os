"use client";
import { useActionState } from "react";
import { acceptAsExistingUser, acceptAsNewUser } from "./actions";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";

export function NewUserForm({ token, needsMfa }: { token: string; needsMfa: boolean }) {
  const [state, action] = useActionState(acceptAsNewUser, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <input type="hidden" name="token" value={token} />
      <Field label="你的姓名" htmlFor="name"><Input id="name" name="name" autoComplete="name" required maxLength={40} /></Field>
      <Field label="設定密碼" htmlFor="password" hint="至少 10 個字元"><Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} /></Field>
      <Field label="再輸入一次密碼" htmlFor="confirm"><Input id="confirm" name="confirm" type="password" autoComplete="new-password" required /></Field>
      {needsMfa ? <p className="m-0 text-[13px] text-muted-foreground">下一步會請你用手機的驗證器 App 設定兩步驟驗證。</p> : null}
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
