import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel } from "@/components/ui/misc";
import { dayKey } from "@/components/ui/misc";
import { loadAmounts, mapAppts } from "../data";
import { ApptDetail } from "../ui";

export const metadata = { title: "預約明細" };

/** 預約明細（手機點清單進來；電腦版在總表右側直接看） */
export default async function ApptPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "預約" }} title="預約明細" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = await createClient();
  const { data: row } = await db.from("appointments")
    .select("id, code, staff_id, customer_id, starts_at, ends_at, block_end, status, note, source_channel, source_link_id, created_by_type, customer_match, customers(name, phone), appointment_items(name, duration_min, is_addon, sort_order)")
    .eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
  if (!row) notFound();
  const [a] = mapAppts([row], await loadAmounts(ctx, [id]));
  const [{ data: staff }, { data: ev }, link] = await Promise.all([
    db.from("staff_members").select("display_name").eq("id", a.staff_id).maybeSingle(),
    db.from("appointment_events").select("kind, summary, created_at").eq("appointment_id", id).order("id", { ascending: false }).limit(30),
    a.source_link_id ? db.from("booking_links").select("label").eq("id", a.source_link_id).maybeSingle() : null,
  ]);
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader back={{ href: `${base}?d=${dayKey(a.starts_at)}`, label: "預約" }} title="預約明細" /></div>
      <Panel className="p-5 md:p-6 md:max-w-xl">
        <ApptDetail a={a} slug={slug} staffName={staff?.display_name ?? ""} linkLabel={link?.data?.label ?? null} canAll={ctx.permissions.has("booking.all")} events={ev ?? []} />
      </Panel>
    </>
  );
}
