"use client";
import { useActionState, useState } from "react";
import { updateSettings } from "../../actions";
import { Field, Input } from "@/components/ui/field";
import { SubmitButton } from "@/components/ui/button";
import { Notice, Panel } from "@/components/ui/misc";

type T = { name: string; contactPhone: string | null; contactEmail: string | null; primaryColor: string; logoUrl: string | null; slug: string; industryName: string };

/** showBranding：主色、標誌只給平台自己的工作區改（業主 12/13：商家不需要這個功能）；商家的主色、標誌由平台後台設定 */
export function SettingsForm({ slug, tenant, showBranding }: { slug: string; tenant: T; showBranding: boolean }) {
  const [state, action] = useActionState(updateSettings, undefined);
  const [color, setColor] = useState(tenant.primaryColor);
  return (
    <form action={action} className="flex flex-col gap-6 md:max-w-[640px]">
      <input type="hidden" name="slug" value={slug} />
      <Panel className="p-5 md:p-6 flex flex-col gap-4">
        <Field label="商家名稱" htmlFor="name"><Input id="name" name="name" defaultValue={tenant.name} required maxLength={80} /></Field>
        <Field label="聯絡電話" htmlFor="phone"><Input id="phone" name="phone" type="tel" defaultValue={tenant.contactPhone ?? ""} /></Field>
        <Field label="聯絡 Email" htmlFor="email"><Input id="email" name="email" type="email" defaultValue={tenant.contactEmail ?? ""} /></Field>
        <Field label="網址代號" hint="由平台設定，無法自行修改"><Input value={tenant.slug} disabled readOnly /></Field>
        <Field label="產業" hint="由平台設定"><Input value={tenant.industryName} disabled readOnly /></Field>
      </Panel>
      {showBranding ? (
      <Panel className="p-5 md:p-6 flex flex-col gap-4">
        <Field label="主色" htmlFor="color">
          <div className="flex items-center gap-3">
            <input id="color" name="color" type="color" value={color} onChange={(e) => setColor(e.target.value)} className="h-11 w-14 md:h-9 rounded-md border border-border-strong bg-surface p-1" />
            <span className="text-[13px] text-subtle-foreground">{color}</span>
          </div>
        </Field>
        <Field label="標誌" htmlFor="logo" hint="PNG、JPG 或 WebP，500 KB 以內。不換就留空。">
          <div className="flex items-center gap-3">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            {tenant.logoUrl ? <img src={tenant.logoUrl} alt="目前的標誌" className="size-10 rounded border border-border object-cover" /> : null}
            <input id="logo" name="logo" type="file" accept="image/png,image/jpeg,image/webp" className="text-[14px]" />
          </div>
        </Field>
      </Panel>
      ) : null}
      {state ? <div className="px-5 md:px-0"><Notice kind={state.ok ? "ok" : "error"}>{state.message}</Notice></div> : null}
      <div className="px-5 md:px-0"><SubmitButton kind="primary" className="w-full md:w-auto">儲存</SubmitButton></div>
    </form>
  );
}
