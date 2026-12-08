"use client";
import { useActionState } from "react";
import { resetPassword } from "../actions";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";

export function ResetForm() {
  const [state, action] = useActionState(resetPassword, undefined);
  return (
    <form action={action} className="flex flex-col gap-4">
      <Field label="新密碼" htmlFor="password" hint="至少 10 個字元"><Input id="password" name="password" type="password" autoComplete="new-password" required minLength={10} /></Field>
      <Field label="再輸入一次" htmlFor="confirm"><Input id="confirm" name="confirm" type="password" autoComplete="new-password" required /></Field>
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
      <SubmitButton kind="primary" className="w-full">儲存新密碼</SubmitButton>
    </form>
  );
}
