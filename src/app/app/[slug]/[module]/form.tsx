"use client";
import { useActionState, useRef, useEffect } from "react";
import { createTestRecord } from "../actions";
import { Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";

export function TestRecordForm({ slug, module }: { slug: string; module: string }) {
  const [state, action] = useActionState(createTestRecord, undefined);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => { if (state?.ok) ref.current?.reset(); }, [state]);
  return (
    <form ref={ref} action={action} className="flex flex-col gap-2">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="module" value={module} />
      <label htmlFor="content" className="text-[13px] font-medium">新增測試資料</label>
      <div className="flex gap-2">
        <Input id="content" name="content" required maxLength={200} placeholder="到期測試 001" />
        <SubmitButton kind="primary">新增</SubmitButton>
      </div>
      {state ? <p className={`m-0 text-[13px] ${state.ok ? "text-ok" : "text-danger"}`}>{state.message}</p> : null}
    </form>
  );
}
