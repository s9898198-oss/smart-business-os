"use client";
import { useActionState } from "react";
import { changeMemberRole, inviteStaff, setMemberStatus } from "../actions";
import { Input, Select } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice, Status } from "@/components/ui/misc";
import { InviteLink } from "@/app/admin/tenants/[id]/forms";

export function InviteStaffForm({ slug, canInviteOwner }: { slug: string; canInviteOwner: boolean }) {
  const [state, action] = useActionState(inviteStaff, undefined);
  return (
    <form action={action} className="flex flex-col gap-3">
      <input type="hidden" name="slug" value={slug} />
      <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_140px_auto] md:items-end">
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">Email<Input name="email" type="email" required autoCapitalize="off" placeholder="name+staff-a@gmail.com" /></label>
        <label className="flex flex-col gap-1.5 text-[13px] font-medium">角色
          <Select name="role" defaultValue="staff">
            <option value="staff">員工</option><option value="manager">店長</option>{canInviteOwner ? <option value="owner">老闆</option> : null}
          </Select>
        </label>
        <SubmitButton kind="primary">寄出邀請</SubmitButton>
      </div>
      {state ? <Notice kind={state.ok ? (state.mailed ? "ok" : "warn") : "error"}>{state.message}</Notice> : null}
      {state?.link ? <InviteLink link={state.link} /> : null}
    </form>
  );
}

export function MemberRow({ slug, membershipId, name, email, roleKey, status, isSelf }: { slug: string; membershipId: string; name: string; email: string; roleKey: string; status: string; isSelf: boolean }) {
  const [roleState, roleAction] = useActionState(changeMemberRole, undefined);
  const [statusState, statusAction] = useActionState(setMemberStatus, undefined);
  const msg = roleState ?? statusState;
  return (
    <div className="flex flex-col gap-2 px-5 md:px-6 py-3.5 border-b border-border last:border-b-0">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <span className="flex flex-col min-w-0">
          <span className="font-medium">{name}{isSelf ? <span className="ml-2 text-[12px] font-normal text-muted-foreground">（你）</span> : null}</span>
          <span className="text-[13px] text-muted-foreground break-all">{email}</span>
        </span>
        {isSelf ? (
          <span className="text-[14px]">{({ owner: "老闆", manager: "店長", staff: "員工" } as Record<string, string>)[roleKey]}</span>
        ) : (
          <span className="flex items-center gap-2">
            {status !== "active" ? <Status kind="muted">已停用</Status> : null}
            <form action={roleAction} className="flex gap-2">
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="membershipId" value={membershipId} />
              <Select name="role" defaultValue={roleKey} aria-label={`${email} 的角色`} className="w-[96px]">
                <option value="owner">老闆</option><option value="manager">店長</option><option value="staff">員工</option>
              </Select>
              <SubmitButton kind="secondary">變更</SubmitButton>
            </form>
            <form action={statusAction}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="membershipId" value={membershipId} />
              <input type="hidden" name="status" value={status === "active" ? "disabled" : "active"} />
              <SubmitButton kind={status === "active" ? "danger" : "secondary"}>{status === "active" ? "停用" : "恢復"}</SubmitButton>
            </form>
          </span>
        )}
      </div>
      {msg ? <p className={`m-0 text-[13px] ${msg.ok ? "text-ok" : "text-danger"}`}>{msg.message}</p> : null}
    </div>
  );
}
