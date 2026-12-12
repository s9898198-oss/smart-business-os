import { createClient } from "@/lib/supabase/server";
import { PageHeader, Panel, Section, StatStrip, todayTaipei } from "@/components/ui/misc";
import { DEV_STATUS, MODULE_CATEGORIES } from "@/lib/module-catalog";
import { ModuleRow, RegisterModuleForm, type CatalogModule } from "./forms";

export const metadata = { title: "功能目錄" };

/** 功能目錄：平台先上架功能，才能在商家頁替個別商家開通。 */
export default async function ModuleCatalogPage() {
  const supabase = await createClient();
  const [{ data: modules }, { data: ents }] = await Promise.all([
    supabase.from("modules").select("key, name, description, category, dev_status, stage_label, depends_on, sort_order").order("sort_order"),
    supabase.from("tenant_entitlements").select("module_key, status, starts_on, expires_on"),
  ]);
  const today = todayTaipei();
  const list = (modules ?? []) as CatalogModule[];
  const inUse = (key: string) =>
    (ents ?? []).filter((e) => e.module_key === key && e.status !== "suspended" && e.starts_on <= today && (!e.expires_on || e.expires_on >= today)).length;
  const count = (s: string) => list.filter((m) => m.dev_status === s).length;
  const groups = Object.keys(MODULE_CATEGORIES).map((c) => ({ key: c, items: list.filter((m) => m.category === c) })).filter((g) => g.items.length);

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader
          eyebrow="平台管理後台"
          title="功能目錄"
          description="平台所有功能都在這裡。改成「已上架」或「測試中」之後，才能在商家頁替商家開通；改成停售不會關掉已經開通的商家。"
        />
      </div>
      <StatStrip stats={[
        { label: "功能總數", value: list.length },
        { label: DEV_STATUS.released.label, value: count("released"), tone: "ok" },
        { label: `${DEV_STATUS.beta.label}`, value: count("beta") },
        { label: "規劃／開發中", value: count("planned") + count("developing"), note: "還不能開給商家" },
      ]} />
      {groups.map((g) => (
        <Section key={g.key} title={MODULE_CATEGORIES[g.key]} aside={`${g.items.length} 個功能`}>
          <Panel>
            {g.items.map((m) => (
              <ModuleRow key={m.key} module={m} inUse={inUse(m.key)} depNames={m.depends_on.map((d) => list.find((x) => x.key === d)?.name ?? d)} />
            ))}
          </Panel>
        </Section>
      ))}
      <Section title="新增功能" aside="新功能的程式做好後，在這裡登記；預設為「規劃中」">
        <Panel className="p-5 md:p-6">
          <RegisterModuleForm modules={list.map((m) => ({ key: m.key, name: m.name }))} />
        </Panel>
      </Section>
    </>
  );
}
