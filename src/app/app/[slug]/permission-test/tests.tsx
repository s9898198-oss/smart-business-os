"use client";
import { useActionState } from "react";
import { readStaffList, readTestRecords, updateContactPhone, type ActionResult } from "../actions";
import { Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Panel } from "@/components/ui/misc";

function Result({ state }: { state: ActionResult }) {
  if (!state) return null;
  return (
    <p role="status" className={`m-0 text-[15px] font-medium ${state.ok ? "text-ok" : "text-danger"}`}>
      {state.ok ? "✓ " : "✕ "}{state.message}
    </p>
  );
}

function Test({ title, need, children }: { title: string; need: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 px-5 md:px-6 py-4 border-b border-border last:border-b-0">
      <div className="flex flex-col"><span className="font-medium">{title}</span><span className="text-[13px] text-muted-foreground">需要：{need}</span></div>
      {children}
    </div>
  );
}

export function PermissionTests({ slug, defaultPhone, currentPhone }: { slug: string; defaultPhone: string; currentPhone: string | null }) {
  const [phoneState, phoneAction] = useActionState(updateContactPhone, undefined);
  const [recState, recAction] = useActionState(readTestRecords, undefined);
  const [staffState, staffAction] = useActionState(readStaffList, undefined);
  return (
    <Panel>
      <Test title="1. 修改商家聯絡電話" need="商家設定管理（只有老闆）">
        <form action={phoneAction} className="flex flex-col gap-2">
          <input type="hidden" name="slug" value={slug} />
          <div className="flex gap-2 md:max-w-[420px]">
            <Input name="phone" defaultValue={defaultPhone} aria-label="要改成的電話" />
            <SubmitButton kind="primary">執行</SubmitButton>
          </div>
          <span className="text-[12px] text-muted-foreground">目前的聯絡電話：{currentPhone ?? "未設定"}</span>
        </form>
        <Result state={phoneState} />
      </Test>
      <Test title="2. 讀取預約測試資料" need="線上預約已開通且未到期">
        <form action={recAction}>
          <input type="hidden" name="slug" value={slug} />
          <input type="hidden" name="module" value="booking" />
          <SubmitButton kind="primary">執行</SubmitButton>
        </form>
        <Result state={recState} />
        {recState?.ok && Array.isArray(recState.data) && recState.data.length ? (
          <ul className="m-0 pl-5 text-[13px] text-subtle-foreground">
            {(recState.data as { public_code: string; content: string }[]).map((r) => <li key={r.public_code}>{r.public_code}・{r.content}</li>)}
          </ul>
        ) : null}
      </Test>
      <Test title="3. 讀取員工名單" need="員工與權限管理（只有老闆）">
        <form action={staffAction}>
          <input type="hidden" name="slug" value={slug} />
          <SubmitButton kind="primary">執行</SubmitButton>
        </form>
        <Result state={staffState} />
      </Test>
    </Panel>
  );
}
