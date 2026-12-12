import "server-only";
import { createClient } from "@/lib/supabase/server";

export type KindOptions = { businesses: { key: string; name: string }[]; industries: { key: string; name: string }[] };

/** 知識類型的選項：我們自己的事業、產業範本（平台管理員才讀得到事業清單） */
export async function loadKindOptions(): Promise<KindOptions> {
  const supabase = await createClient();
  const [{ data: b }, { data: i }] = await Promise.all([
    supabase.from("own_businesses").select("key, name").order("sort_order"),
    supabase.from("industry_templates").select("key, name").neq("key", "other").order("sort_order"),
  ]);
  return { businesses: b ?? [], industries: i ?? [] };
}

export function kindNames(o: KindOptions) {
  return { businesses: new Map(o.businesses.map((x) => [x.key, x.name])), industries: new Map(o.industries.map((x) => [x.key, x.name])) };
}
