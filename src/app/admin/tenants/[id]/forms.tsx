"use client";
import { useActionState, useState } from "react";
import { inviteToTenant, updateEntitlement } from "../../actions";
import { Input, Select } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice, Status, formatDate } from "@/components/ui/misc";
import Switch from "@/components/smoothui/switch";
import ButtonCopy from "@/components/smoothui/button-copy";
import { DEV_STATUS, canGrantModule } from "@/lib/module-catalog";

type Ent = { module_key: string; status: string; expires_on: string | null; note: string | null } | null;

type Source = { id: string; source_type: string; starts_on: string; expires_on: string | null; status: string; note: string };
const SOURCE_LABEL: Record<string, string> = { purchase: "買斷", gift: "贈送", trial: "試用", subscription: "訂閱", bundle: "組合方案", manual: "手動開通" };

export function EntitlementRow({ tenantId, module, ent, today, retained, sources = [] }: { tenantId: string; module: { key: string; name: string; dev_status?: string }; ent: Ent; today: string; retained: number; sources?: Source[] }) {
  const [state, action] = useActionState(updateEntitlement, undefined);
  // 開關與到期日只代表「手動開通」這一筆來源；買斷、訂閱等其他來源另外列出，關掉開關也不會停掉它們
  const manual = sources.find((x) => x.source_type === "manual" && x.status === "active");
  const [enabled, setEnabled] = useState(!!manual);
  // 還沒上架（或停售）的功能不能新開；這家商家以前就有的可以續約、改到期日
  const locked = !canGrantModule(module.dev_status) && !ent && sources.length === 0;
  const expired = !!ent && ent.status !== "suspended" && !!ent.expires_on && ent.expires_on < today;
  const status = !ent || ent.status === "suspended" ? <Status kind="muted">未開通</Status> : expired ? <Status kind="warn">已到期（{formatDate(ent.expires_on)}）</Status> : <Status kind="ok">使用中・到期 {formatDate(ent.expires_on)}</Status>;
  return (
    <form action={action} className="grid gap-3 px-5 md:px-6 py-4 border-b border-border last:border-b-0 md:grid-cols-[minmax(0,1fr)_auto_160px_auto] md:items-center">
      <input type="hidden" name="tenantId" value={tenantId} />
      <input type="hidden" name="moduleKey" value={module.key} />
      <div className="flex flex-col gap-0.5 min-w-0">
        <span className="flex flex-wrap items-center gap-2"><span className="font-medium">{module.name}</span>{module.dev_status && module.dev_status !== "released" ? <span className="text-[12px] text-muted-foreground">{DEV_STATUS[module.dev_status]?.label}</span> : null}</span>
        <span className="flex flex-wrap gap-x-3">{status}<span className="text-[12px] text-muted-foreground">保留中的測試資料：{retained} 筆</span></span>
        {sources.filter((x) => x.status === "active" && x.source_type !== "manual").length ? (
          <span className="text-[12px] text-muted-foreground">其他來源：{sources.filter((x) => x.status === "active" && x.source_type !== "manual").map((x) => `${SOURCE_LABEL[x.source_type] ?? x.source_type}（${formatDate(x.starts_on)}～${x.expires_on ? formatDate(x.expires_on) : "不到期"}${x.expires_on && x.expires_on < today ? "，已過期" : ""}）`).join("、")}</span>
        ) : null}
        {state?.error ? <span className="text-[13px] text-danger">{state.error}</span> : state?.ok ? <span className="text-[13px] text-ok">{state.ok}</span> : null}
      </div>
      <label className="flex items-center gap-2 text-[13px]">
        <Switch aria-label={`${module.name} 開通`} checked={enabled} onCheckedChange={setEnabled} disabled={locked && !enabled} />
        {enabled ? <input type="hidden" name="enabled" value="on" /> : null}
        {locked ? "尚未上架" : "手動開通"}
      </label>
      <label className="flex flex-col gap-1 text-[12px] text-muted-foreground">
        到期日（空白＝不到期）
        <Input type="date" name="expiresOn" defaultValue={manual?.expires_on ?? ""} aria-label={`${module.name} 到期日`} />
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
