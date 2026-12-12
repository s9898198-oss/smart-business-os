"use client";
import { useActionState, useState } from "react";
import { createTenant } from "../../actions";
import { Field, Input, Select } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice, Panel } from "@/components/ui/misc";
import Switch from "@/components/smoothui/switch";

type Mod = { key: string; name: string; description: string; depends_on: string[] };

export function NewTenantForm({ industries, modules }: { industries: { key: string; name: string }[]; modules: Mod[] }) {
  const [state, action] = useActionState(createTenant, undefined);
  const [on, setOn] = useState<Record<string, boolean>>({});
  const [color, setColor] = useState("#171717");
  const [industry, setIndustry] = useState("");

  return (
    <form action={action} className="flex flex-col gap-6 md:max-w-[640px]">
      <Panel className="p-5 md:p-6 flex flex-col gap-4">
        <h2 className="m-0 text-[15px] font-semibold">基本資料</h2>
        <Field label="商家名稱" htmlFor="name"><Input id="name" name="name" required maxLength={80} placeholder="例如：測試汽車美容 A" /></Field>
        <Field label="網址代號" htmlFor="slug" hint="商家後台網址會是 /app/代號。只能用小寫英文、數字和 -，建立後不能修改。">
          <Input id="slug" name="slug" required pattern="[a-z0-9][a-z0-9\-]{1,38}[a-z0-9]" placeholder="test-car-a" autoCapitalize="off" autoCorrect="off" spellCheck={false} />
        </Field>
        <Field label="產業" htmlFor="industry">
          <Select id="industry" name="industry" required value={industry} onChange={(e) => setIndustry(e.target.value)}>
            <option value="" disabled>請選擇</option>
            {industries.map((i) => <option key={i.key} value={i.key}>{i.name}</option>)}
          </Select>
        </Field>
        {industry === "other" ? (
          <Field label="產業名稱" htmlFor="industryCustom" hint="依客戶需求表填寫，例如：寵物美容、補習班。最多 40 個字。">
            <Input id="industryCustom" name="industryCustom" required maxLength={40} autoFocus placeholder="例如：寵物美容" />
          </Field>
        ) : null}
      </Panel>

      <Panel className="p-5 md:p-6 flex flex-col gap-4">
        <h2 className="m-0 text-[15px] font-semibold">品牌</h2>
        <Field label="主色" htmlFor="color" hint="用在商家後台的標誌底色">
          <div className="flex items-center gap-3">
            <input id="color" name="color" type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-11 w-14 md:h-9 rounded-md border border-border-strong bg-surface p-1" />
            <span className="text-[13px] text-subtle-foreground">{color}</span>
          </div>
        </Field>
        <Field label="標誌（選填）" htmlFor="logo" hint="PNG、JPG 或 WebP，500 KB 以內，建議正方形">
          <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="text-[14px] file:mr-3 file:h-9 file:rounded-md file:border file:border-border-strong file:bg-surface file:px-3 file:text-[14px]" />
        </Field>
      </Panel>

      <Panel className="flex flex-col">
        <div className="px-5 md:px-6 pt-5 pb-2">
          <h2 className="m-0 text-[15px] font-semibold">開通功能</h2>
          <p className="m-0 mt-1 text-[13px] text-muted-foreground">預設開通一年，建立後可以在商家頁面調整到期日。這裡只列出「已上架」或「測試中」的功能，其他功能請先到「功能目錄」上架。</p>
        </div>
        <ul className="m-0 p-0 list-none">
          {modules.map((m) => {
            const missing = m.depends_on.filter((d) => !on[d]);
            return (
              <li key={m.key} className="flex items-center justify-between gap-4 px-5 md:px-6 min-h-14 py-3 border-t border-border">
                <label htmlFor={`m-${m.key}`} className="flex flex-col min-w-0">
                  <span className="font-medium">{m.name}</span>
                  <span className="text-[12px] text-muted-foreground">
                    {m.depends_on.length ? `需要先開通：${m.depends_on.map((d) => modules.find((x) => x.key === d)?.name).join("、")}` : m.description}
                  </span>
                </label>
                <Switch
                  id={`m-${m.key}`}
                  aria-label={m.name}
                  checked={!!on[m.key]}
                  disabled={missing.length > 0 && !on[m.key]}
                  onCheckedChange={(v) => setOn((s) => {
                    const n = { ...s, [m.key]: v };
                    if (!v) for (const x of modules) if (x.depends_on.includes(m.key)) n[x.key] = false;
                    return n;
                  })}
                />
                {on[m.key] ? <input type="hidden" name="modules" value={m.key} /> : null}
              </li>
            );
          })}
        </ul>
      </Panel>

      {state?.error ? <div className="px-5 md:px-0"><Notice kind="error">{state.error}</Notice></div> : null}
      <div className="px-5 md:px-0"><SubmitButton kind="primary" className="w-full md:w-auto">建立商家</SubmitButton></div>
    </form>
  );
}
