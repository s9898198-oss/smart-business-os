"use client";
import { useState } from "react";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { Input, Select } from "@/components/ui/field";
import { Status } from "@/components/ui/misc";
import { DEV_STATUS, type MenuGroup } from "@/lib/module-catalog";
import { registerModule, updateModuleInfo } from "../actions";

export type CatalogModule = {
  key: string; name: string; description: string; group_key: string; dev_status: string; stage_label: string; depends_on: string[]; sort_order: number;
};

function InfoFields({ m, groups }: { m?: CatalogModule; groups: MenuGroup[] }) {
  return (
    <>
      <div className="grid gap-3 md:grid-cols-2">
        <L label="功能名稱"><Input name="name" required maxLength={40} defaultValue={m?.name} placeholder="例如：客戶追蹤" /></L>
        <L label="預計階段" hint="選填，例如：第三階段"><Input name="stageLabel" maxLength={20} defaultValue={m?.stage_label} /></L>
        <L label="大分類" hint="商家後台選單裡放在哪一類">
          <Select name="group" defaultValue={m?.group_key ?? groups[0]?.key}>
            {groups.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}
          </Select>
        </L>
        <L label="開發狀態" hint="已上架、測試中才能開給商家">
          <Select name="devStatus" defaultValue={m?.dev_status ?? "planned"}>
            {Object.entries(DEV_STATUS).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
          </Select>
        </L>
      </div>
      <L label="說明" hint="商家老闆在「未開通」清單會看到，最多 200 字"><Textarea name="description" maxLength={200} defaultValue={m?.description} /></L>
    </>
  );
}

export function ModuleRow({ module: m, inUse, depNames, groups }: { module: CatalogModule; inUse: number; depNames: string[]; groups: MenuGroup[] }) {
  const [open, setOpen] = useState(false);
  const st = DEV_STATUS[m.dev_status] ?? DEV_STATUS.planned;
  return (
    <div className="px-5 md:px-6 py-4 border-b border-border last:border-b-0 flex flex-col gap-3">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex flex-col gap-0.5 min-w-0">
          <span className="flex flex-wrap items-center gap-2">
            <span className="font-medium">{m.name}</span>
            <Status kind={st.tone}>{st.label}</Status>
          </span>
          <span className="text-[13px] text-subtle-foreground">{m.description || "（沒有說明）"}</span>
          <span className="text-[12px] text-muted-foreground">
            代號 <span className="font-mono">{m.key}</span>
            {m.stage_label ? `・${m.stage_label}` : ""}
            {depNames.length ? `・需要先開通：${depNames.join("、")}` : ""}
            ・{inUse} 家商家使用中
          </span>
        </div>
        <button type="button" onClick={() => setOpen((v) => !v)} className="h-11 md:h-9 px-4 rounded-md border border-border-strong bg-surface hover:bg-hover text-[14px]" aria-expanded={open}>
          {open ? "收起" : "修改"}
        </button>
      </div>
      {open ? (
        <ActionForm action={updateModuleInfo} hidden={{ key: m.key }} submit="儲存">
          <InfoFields m={m} groups={groups} />
          {m.dev_status !== "retired" && inUse > 0 ? <p className="m-0 text-[12px] text-muted-foreground">改成停售後，已開通的 {inUse} 家商家可以繼續使用到到期日，只是不能再開給新商家。</p> : null}
        </ActionForm>
      ) : null}
    </div>
  );
}

export function RegisterModuleForm({ modules, groups }: { modules: { key: string; name: string }[]; groups: MenuGroup[] }) {
  return (
    <ActionForm action={registerModule} hidden={{}} submit="新增功能" kind="primary" resetOnSuccess>
      <L label="功能代號" hint="程式裡用的英文代號，建立後不能修改。只能用小寫英文、數字和底線，例如 case_tracking">
        <Input name="key" required pattern="[a-z][a-z0-9_]{1,29}" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="case_tracking" />
      </L>
      <InfoFields groups={groups} />
      <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
        <legend className="text-[13px] font-medium mb-1.5">需要先開通的功能（選填，建立後不能修改）</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          {modules.map((m) => (
            <label key={m.key} className="flex items-center gap-2 text-[14px] min-h-11 md:min-h-0"><input type="checkbox" name="dependsOn" value={m.key} className="size-4" />{m.name}</label>
          ))}
        </div>
      </fieldset>
      <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
        <legend className="text-[13px] font-medium mb-1.5">預設可以使用的角色</legend>
        <div className="flex flex-wrap gap-x-5 gap-y-2">
          <label className="flex items-center gap-2 text-[14px] min-h-11 md:min-h-0"><input type="checkbox" checked disabled className="size-4" />老闆（一定有）</label>
          <label className="flex items-center gap-2 text-[14px] min-h-11 md:min-h-0"><input type="checkbox" name="roles" value="manager" defaultChecked className="size-4" />店長</label>
          <label className="flex items-center gap-2 text-[14px] min-h-11 md:min-h-0"><input type="checkbox" name="roles" value="staff" className="size-4" />員工</label>
        </div>
      </fieldset>
    </ActionForm>
  );
}
