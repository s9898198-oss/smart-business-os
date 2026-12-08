import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui/misc";
import { NewTenantForm } from "./form";

export const metadata = { title: "新增商家" };

export default async function NewTenantPage() {
  const supabase = await createClient();
  const [{ data: industries }, { data: modules }] = await Promise.all([
    supabase.from("industry_templates").select("key, name").order("sort_order"),
    supabase.from("modules").select("key, name, description, depends_on").order("sort_order"),
  ]);
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow="商家清單" title="新增商家" /></div>
      <NewTenantForm industries={industries ?? []} modules={(modules ?? []) as { key: string; name: string; description: string; depends_on: string[] }[]} />
    </>
  );
}
