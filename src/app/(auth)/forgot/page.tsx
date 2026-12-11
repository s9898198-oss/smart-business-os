"use client";
import Link from "next/link";
import { useActionState } from "react";
import { requestPasswordReset } from "../actions";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";

export default function ForgotPage() {
  const [state, action] = useActionState(requestPasswordReset, undefined);
  return (
    <>
      <h1 className="m-0 text-[22px] font-bold tracking-[-0.01em]">重設密碼</h1>
      <p className="m-0 text-subtle-foreground">輸入登入用的 Email，我們會寄一封重設密碼的信給你。</p>
      <form action={action} className="flex flex-col gap-4">
        <Field label="Email" htmlFor="email"><Input id="email" name="email" type="email" autoComplete="username" required /></Field>
        {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
        {state?.ok ? <Notice kind="ok">{state.ok}</Notice> : null}
        <SubmitButton kind="primary" className="w-full">寄出重設信</SubmitButton>
      </form>
      <Link href="/login" className="text-[14px] text-subtle-foreground underline underline-offset-4">回到登入</Link>
    </>
  );
}
