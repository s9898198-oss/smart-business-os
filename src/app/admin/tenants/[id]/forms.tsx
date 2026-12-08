"use client";
import { useActionState, useState } from "react";
import { inviteToTenant, updateEntitlement } from "../../actions";
import { Input, Select } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice, Status, formatDate } from "@/components/ui/misc";
import Switch from "@/components/smoothui/switch";
import ButtonCopy from "@/components/smoothui/button-copy";

type Ent = { module_key: string; status: string; expires_on: string | null; note: string | null } | null;

export function EntitlementRow({ tenantId, module, ent, today, retained }: { tenantId: string; module: { key: string; name: string }; ent: Ent; today: string; retained: number }) {
  const [state, action] = useActionState(updateEntitlement, undefined);
  const [enabled, setEnabled] = useState(!!ent && ent.status !== "suspended");
  const expired = !!ent && ent.status !== "suspended" && !!ent.expires_on && ent.expires_on < today;
  const status = !ent || ent.status === "suspended" ? <Status kind="muted">未開通</Status> : expired ? <Status kind="warn">已到期（{formatDate(ent.expires_on)}）</Status> : <Status kind="ok">使用中・到期 {formatDate(ent.expires_on)}</Status>;
  return (
    <form action={action} className="grid gap-3 px-5 md:px-6 py-4 border-b border-border last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto_160px_auto] md:items-center">
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="moduleKey" value={module.key} />
      <div className="flex flex-col gap-0.5 min-w-0">
        <span className="font-medium">{module.name}</span>
        <span className="flex flex-wrap gap-x-3">{status}<span className="text-[12px] text-muted-foreground">保留中的測試資料：{retained} 筆</span></span>
        {state?.error ? <span className="text-[13px] text-danger">{state.error}</span> : state?.ok ? <span className="text-[13px] text-ok">{state.ok}</span> : null}
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <Switch aria-label={`${module.name} 開通`} checked={enabled} onCheckedChange={setEnabled} />
        {enabled ? <input type="hidden" name="enabled" value="on" /> : null}
        開通
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        到期日（空白＝不到期）
        <Input type="date" name="expiresOn" defaultValue={ent?.expires_on ?? ""} aria-label={`${module.name} 到期日`} />
      </label>
      <SubmitButton kind="secondary">儲存</SubmitButton>
    </form>
  );
}

export function InviteForm({ tenantId }: { tenantId: string }) {
  const [state, action] = useActionState(inviteToTenant, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="tenantId" value={tenantId} />
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_140px_auto] md:items-end">
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">Email<Input name="email" type="email" required placeholder="name+owner-a@gmail.com" autoCapitalize="off" /></label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">角色
          <Select name="role" defaultValue="owner"><option value="owner">老闆</option><option value="manager">店長</option><option value="staff">員工</option></Select>
        </label>
        <SubmitButton kind="primary">寄出邀請</SubmitButton>
      </div>
      {state?.error ? <Notice kind="error">{state.error}</Notice> : null}
      {state?.ok ? <Notice kind={state.mailed ? "ok" : "warn"}>{state.ok}</Notice> : null}
      {state?.link ? <InviteLink link={state.link} /> : null}
    </form>
  );
}

export function InviteLink({ link }: { link: string }) {
  return (
    <div className="flex items-center gap-2 border border-border rounded-md pl-3 pr-1 py-1 bg-muted">
      <span className="flex-1 min-w-0 truncate text-[13px] font-mono text-subtle-foreground">{link}</span>
      <span className="text-[12px] text-muted-foreground hidden md:inline">複製邀請連結</span>
      <ButtonCopy onCopy={() => navigator.clipboard.writeText(link)} className="size-9 min-h-9 min-w-9 p-2" />
    </div>
  );
}
