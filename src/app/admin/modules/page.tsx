import { createClient } from "@/lib/supabase/server";
import { PageHeader, Panel, Section, StatStrip, todayTaipei } from "@/components/ui/misc";
import { DEV_STATUS, type MenuGroup } from "@/lib/module-catalog";
import { ModuleRow, RegisterModuleForm, type CatalogModule } from "./forms";

export const metadata = { title: "功能目錄" };

/** 功能目錄：平台先上架功能，才能在商家頁替個別商家開通。 */
export default async function ModuleCatalogPage() {
  const supabase = await createClient();
  const [{ data: modules }, { data: ents }, { data: menuGroups }] = await Promise.all([
    supabase.from("modules").select("key, name, description, group_key, dev_status, stage_label, depends_on, sort_order").order("sort_order"),
    supabase.from("tenant_entitlements").select("module_key, status, starts_on, expires_on"),
    supabase.from("menu_groups").select("key, scope, name, sort_order").eq("scope", "tenant").order("sort_order"),
  ]);
  const today = todayTaipei();
  const list = (modules ?? []) as CatalogModule[];
  const inUse = (key: string) =>
    (ents ?? []).filter((e) => e.module_key === key && e.status !== "suspended" && e.starts_on <= today && (!e.expires_on || e.expires_on >= today)).length;
  const count = (s: string) => list.filter((m) => m.dev_status === s).length;
  const tenantGroups = (menuGroups ?? []) as MenuGroup[];
  // 依商家後台的大分類列出；沒有子功能的大分類也顯示，方便看出哪裡還空著
  const groups = tenantGroups.map((g) => ({ ...g, items: list.filter((m) => m.group_key === g.key) }));

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader
          eyebrow="平台管理後台"
          title="功能目錄"
          description="平台所有功能都在這裡，依商家後台的大分類排列。改成「已上架」或「測試中」之後，才能在商家頁替商家開通；改成停售不會關掉已經開通的商家。"
        />
      </div>
      <StatStrip stats={[
        { label: "功能總數", value: list.length },
        { label: DEV_STATUS.released.label, value: count("released"), tone: "ok" },
        { label: `${DEV_STATUS.beta.label}`, value: count("beta") },
        { label: "規劃／開發中", value: count("planned") + count("developing"), note: "還不能開給商家" },
      ]} />
      {groups.map((g) => (
        <Section key={g.key} title={g.name} aside={g.items.length ? `${g.items.length} 個功能` : "還沒有子功能"}>
          <Panel>
            {g.items.length === 0 ? <p className="m-0 px-5 md:px-6 py-4 text-[13px] text-muted-foreground">目前沒有子功能。商家選單會自動隱藏這一類（之後上線）。</p> : null}
            {g.items.map((m) => (
              <ModuleRow key={m.key} module={m} inUse={inUse(m.key)} depNames={m.depends_on.map((d) => list.find((x) => x.key === d)?.name ?? d)} groups={tenantGroups} />
            ))}
          </Panel>
        </Section>
      ))}
      <Section title="新增功能" aside="新功能的程式做好後，在這裡登記；預設為「規劃中」">
        <Panel className="p-5 md:p-6">
          <RegisterModuleForm modules={list.map((m) => ({ key: m.key, name: m.name }))} groups={tenantGroups} />
        </Panel>
      </Section>
    </>
  );
}
