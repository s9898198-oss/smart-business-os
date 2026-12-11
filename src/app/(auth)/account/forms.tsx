"use client";
import { useActionState } from "react";
import { disableMfa } from "../actions";
import { SubmitButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/misc";

export function DisableMfaForm({ next }: { next: string }) {
  const [state, action] = useActionState(disableMfa, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="next" value={next} />
      <label className="flex items-start gap-2 text-[14px]">
        <input type="checkbox" name="confirm" value="1" required className="mt-1" />
        <span>我了解關閉後只要輸入密碼就能登入。</span>
      </label>
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
      <SubmitButton kind="secondary">關閉兩步驟驗證</SubmitButton>
    </form>
  );
}
