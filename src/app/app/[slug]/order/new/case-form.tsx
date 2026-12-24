"use client";
import { startTransition, useActionState, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { Input, Select } from "@/components/ui/field";
import { L } from "@/components/ui/action-form";
import { cn } from "@/lib/cn";
import type { PlanOption } from "@/lib/case-plans";
import { createClosedCase } from "../actions";

/**
 * 不用共用的 ActionForm：它送出後會清空欄位，這張表填錯一格時要保留其他已經填好的內容。
 */
export function CaseForm({ slug, word, today, customers, plans, canCreateCustomer, canConfirm, preset }: {
  slug: string; word: string; today: string; customers: { id: string; label: string }[]; plans: PlanOption[];
  canCreateCustomer: boolean; canConfirm: boolean; preset?: string;
}) {
  const [state, run, pending] = useActionState(createClosedCase, undefined);
  const [mode, setMode] = useState<"new" | "existing">(preset || !canCreateCustomer ? "existing" : "new");
  const [planId, setPlanId] = useState(plans.length ? "" : "other");
  const [amount, setAmount] = useState("");
  const [paid, setPaid] = useState("");
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => run(data));
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-4">
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="customerMode" value={mode} />
      {canCreateCustomer && customers.length ? (
        <div role="group" aria-label={word} className="self-start inline-flex gap-1 p-1 rounded-full border border-border bg-surface">
          {([["new", `新${word}`], ["existing", `已有的${word}`]] as const).map(([k, label]) => (
            <button key={k} type="button" aria-pressed={mode === k} onClick={() => setMode(k)}
              className={cn("inline-flex items-center h-10 md:h-8 px-4 rounded-full text-[14px] md:text-[13px] font-medium state-transition focus-ring", mode === k ? "bg-foreground text-on-foreground" : "text-subtle-foreground hover:bg-hover")}>{label}</button>
          ))}
        </div>
      ) : null}
      <div className="grid gap-3 md:grid-cols-3">
        {mode === "new" ? (
          <>
            <L label={`${word}名稱`} className="md:col-span-2"><Input name="name" required maxLength={80} placeholder="店名或姓名" /></L>
            <L label="電話（選填）"><Input name="phone" maxLength={30} inputMode="tel" /></L>
          </>
        ) : (
          <L label={word} className="md:col-span-3">
            <Select name="customerId" required defaultValue={preset ?? ""}>
              <option value="" disabled>選擇{word}</option>
              {customers.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
            </Select>
          </L>
        )}
        <L label="服務內容" className="md:col-span-2">
          <Select name="planId" required value={planId} onChange={(e) => {
            const plan = plans.find((p) => p.id === e.target.value);
            setPlanId(e.target.value);
            setAmount(plan?.amountValue ?? "");
          }}>
            <option value="" disabled>選擇服務內容</option>
            {plans.map((p) => <option key={p.id} value={p.id}>{p.label}（{p.amountText}）</option>)}
            <option value="other">其他（自己輸入）</option>
          </Select>
        </L>
        <L label="成交金額（元）"><Input name="amount" inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="39990" /></L>
        {planId === "other" ? <L label="案件名稱" className="md:col-span-3"><Input name="title" required maxLength={80} placeholder="品牌網站製作" /></L> : null}
        <L label="簽約日"><Input name="signedOn" type="date" required defaultValue={today} /></L>
        <L label="收款狀況" hint={paid === "full" || paid === "deposit" ? (canConfirm ? "會直接算進這個月的營業額" : "會先登記，等老闆確認入帳") : undefined}>
          <Select name="paid" required value={paid} onChange={(e) => setPaid(e.target.value)}>
            <option value="" disabled>選擇</option>
            <option value="full">已收全額</option>
            <option value="deposit">已收一部分</option>
            <option value="none">還沒收</option>
          </Select>
        </L>
        {paid === "deposit" ? <L label="已收金額（元）"><Input name="received" inputMode="decimal" required placeholder="10000" /></L> : null}
      </div>
      {state && !state.ok ? <p role="alert" className="m-0 text-[14px] text-danger">{state.message}</p> : null}
      <Button type="submit" kind="primary" loading={pending} className="w-full md:w-auto md:self-start">新增成交案件</Button>
    </form>
  );
}
