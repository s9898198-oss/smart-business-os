import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/misc";
import { NewTenantForm } from "./form";
import { canGrantModule } from "@/lib/module-catalog";

export const metadata = { title: "新增商家" };

export default async function NewTenantPage() {
  const supabase = await createClient();
  const [{ data: industries }, { data: modules }] = await Promise.all([
    supabase.from("industry_templates").select("key, name").order("sort_order"),
    supabase.from("modules").select("key, name, description, depends_on, dev_status").order("sort_order"),
  ]);
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader back={{ href: "/admin", label: "商家清單" }} title="新增商家" /></div>
      <NewTenantForm industries={industries ?? []} modules={(modules ?? []).filter((m) => canGrantModule(m.dev_status)) as { key: string; name: string; description: string; depends_on: string[]; dev_status: string }[]} />
    </>
  );
}
