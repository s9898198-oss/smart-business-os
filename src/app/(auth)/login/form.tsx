"use client";
import { useActionState, useEffect, useRef } from "react";
import { login } from "../actions";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";
import { useT } from "@/components/lang";

const EMAIL_KEY = "bos:remember-email";

export function LoginForm({ next }: { next: string }) {
  const t = useT();
  const [state, action] = useActionState(login, undefined);
  const emailRef = useRef<HTMLInputElement>(null);
  const rememberRef = useRef<HTMLInputElement>(null);

  // 上次有勾「記住我」→ 自動帶入 Email
  useEffect(() => {
    const saved = window.localStorage.getItem(EMAIL_KEY);
    if (saved && emailRef.current && !emailRef.current.value) emailRef.current.value = saved;
  }, []);

  function onSubmit() {
    const email = emailRef.current?.value.trim() ?? "";
    if (rememberRef.current?.checked && email) window.localStorage.setItem(EMAIL_KEY, email);
    else window.localStorage.removeItem(EMAIL_KEY);
  }

  return (
    <form action={action} onSubmit={onSubmit} className="flex flex-col gap-4">
      <input type="hidden" name="next" value={next} />
      <Field label="Email" htmlFor="email"><Input ref={emailRef} id="email" name="email" type="email" autoComplete="username" required /></Field>
      <Field label={t("密碼")} htmlFor="password"><Input id="password" name="password" type="password" autoComplete="current-password" required /></Field>
      <label className="flex items-center gap-2 text-[14px] text-subtle-foreground">
        <input ref={rememberRef} type="checkbox" name="remember" value="1" defaultChecked className="size-4" />
        {t("記住我（這台裝置保持登入，下次自動登入）")}
      </label>
      {state?.error ? <Notice kind="error">{t(state.error)}</Notice> : null}
      <SubmitButton kind="primary" className="w-full">{t("登入")}</SubmitButton>
    </form>
  );
}
