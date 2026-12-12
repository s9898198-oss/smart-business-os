"use client";
import { useState } from "react";
import { Input, Select } from "@/components/ui/field";
import { L } from "@/components/ui/action-form";

export type PlanOption = { id: string; label: string; amountText: string; amountValue: string };

/**
 * 方案＋成交金額：選了方案，成交金額自動填入方案價格（有折扣再自己改）；
 * 選回「先不建案件」就清空。
 */
export function PlanFields({ plans }: { plans: PlanOption[] }) {
  const [planId, setPlanId] = useState("");
  const [amount, setAmount] = useState("");
  return (
    <>
      <L label="方案" className="md:col-span-2" hint="選了會自動帶入成交金額">
        <Select
          name="planId"
          value={planId}
          onChange={(e) => {
            const id = e.target.value;
            setPlanId(id);
            setAmount(plans.find((p) => p.id === id)?.amountValue ?? "");
          }}
        >
          <option value="">還沒成交，先不建案件</option>
          {plans.map((p) => <option key={p.id} value={p.id}>{p.label}（{p.amountText}）</option>)}
        </Select>
      </L>
      <L label="成交金額（元）" hint={planId ? "已帶入方案價格；有折扣再改" : "沒有選方案時才需要自己填"}>
        <Input name="amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </L>
    </>
  );
}
