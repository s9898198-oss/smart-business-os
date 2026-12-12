"use client";
import { useState } from "react";
import { Input, Select } from "@/components/ui/field";
import { L } from "@/components/ui/action-form";
export { ActionForm, L, Textarea } from "@/components/ui/action-form";

/** 計費方式＋服務期間：只有「一次付清」才需要填服務期間 */
export function BillingFields({ billing = "one_time", serviceMonths }: { billing?: string; serviceMonths?: number | null }) {
  const [b, setB] = useState(billing);
  return (
    <>
      <L label="計費方式" className="md:w-40">
        <Select name="billing" value={b} onChange={(e) => setB(e.target.value)}>
          <option value="one_time">一次付清</option>
          <option value="monthly">月費</option>
          <option value="yearly">年費</option>
        </Select>
      </L>
      {b === "one_time" ? (
        <L label="服務期間（月）" className="md:w-36">
          <Input name="serviceMonths" inputMode="numeric" defaultValue={serviceMonths ?? ""} placeholder="空白＝不限期" />
        </L>
      ) : null}
    </>
  );
}

/** 優惠方式：打折輸入百分比，其他輸入金額 */
export function PromotionValueFields({ kind = "fixed_price", value }: { kind?: string; value?: string }) {
  const [k, setK] = useState(kind);
  return (
    <>
      <L label="優惠方式" className="md:w-44">
        <Select name="kind" value={k} onChange={(e) => setK(e.target.value)}>
          <option value="fixed_price">直接設定優惠價</option>
          <option value="percent">打折</option>
          <option value="amount">折抵金額</option>
        </Select>
      </L>
      <L label={k === "percent" ? "折扣（%）" : k === "amount" ? "折抵（元）" : "優惠價（元）"} className="md:w-36">
        <Input name="value" required inputMode="decimal" defaultValue={value ?? ""} placeholder={k === "percent" ? "例：10" : "例：39990"} />
      </L>
    </>
  );
}

export function ShareValueFields({ shareType = "percent", value }: { shareType?: string; value?: string }) {
  const [t, setT] = useState(shareType);
  return (
    <>
      <L label="分潤方式" className="md:w-32">
        <Select name="shareType" value={t} onChange={(e) => setT(e.target.value)}>
          <option value="percent">比例</option>
          <option value="fixed">固定金額</option>
        </Select>
      </L>
      <L label={t === "percent" ? "比例（%）" : "金額（元）"} className="md:w-32">
        <Input name="value" required inputMode="decimal" defaultValue={value ?? ""} placeholder={t === "percent" ? "例：50" : "例：19900"} />
      </L>
    </>
  );
}
