import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, formatTime, todayTaipei, dayKey } from "@/components/ui/misc";
import { Select, inputClass } from "@/components/ui/field";
import { ActionForm, L } from "@/components/ui/action-form";
import { SubmitButton } from "@/components/ui/button";
import { addDays, isDay, nowMs, shortDay } from "@/lib/booking";
import { rescheduleBooking } from "../../actions";

export const metadata = { title: "改期" };

/** 改期：查新時段（排除自己這筆），選好才送出；新時段成功才釋出舊時段，失敗時原預約不變。 */
export default async function MovePage({ params, searchParams }: { params: Promise<{ slug: string; id: string }>; searchParams: Promise<{ d?: string; st?: string }> }) {
  const [{ slug, id }, sp] = await Promise.all([params, searchParams]);
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "預約" }} title="改期" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = await createClient();
  const { data: a } = await db.from("appointments").select("id, code, staff_id, starts_at, ends_at, status, customers(name), appointment_items(service_id, name)").eq("tenant_id", ctx.tenant.id).eq("id", id).maybeSingle();
  if (!a) notFound();
  const today = todayTaipei();
  const day = isDay(sp.d) && sp.d >= today ? sp.d : dayKey(a.starts_at) >= today ? dayKey(a.starts_at) : today;
  const [{ data: staffRows }, { data: mine }] = await Promise.all([
    db.from("staff_members").select("id, display_name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order"),
    db.rpc("my_staff_ids", { p_tenant: ctx.tenant.id }),
  ]);
  const all = ctx.permissions.has("booking.all");
  const myIds = new Set((mine as string[] | null) ?? []);
  const staff = (staffRows ?? []).filter((s) => all || myIds.has(s.id));
  const st = staff.some((s) => s.id === sp.st) ? sp.st! : a.staff_id;
  const services = (a.appointment_items ?? []).map((i) => i.service_id).filter(Boolean) as string[];
  const { data: slotRows } = await db.rpc("booking_slots", { p_tenant: ctx.tenant.id, p_day: day, p_services: services, p_staff: st, p_exclude: id });
  const cut = day === today ? nowMs() : 0;
  const slots = ((slotRows ?? []) as { staff_id: string; starts_at: string; ends_at: string }[]).filter((x) => new Date(x.starts_at).getTime() >= cut);
  const cust = (Array.isArray(a.customers) ? a.customers[0] : a.customers) as { name: string } | null;
  const changeable = a.status === "pending" || a.status === "booked";
  const keep = (o: Record<string, string>) => `${base}/${id}/move?${new URLSearchParams({ d: day, st, ...o }).toString()}`;
  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader back={{ href: `${base}/${id}`, label: "預約明細" }} title="改期"
          description={`${cust?.name ?? "顧客"}・${(a.appointment_items ?? []).map((i) => i.name).join("＋")}・原本 ${shortDay(dayKey(a.starts_at))} ${formatTime(a.starts_at)}`} />
      </div>
      {!changeable ? <Panel><EmptyState title="這筆預約目前不能改期" body="已取消、未到或已完成的預約不能改期。" /></Panel> : (
        <>
          <Panel className="p-5 md:p-6">
            <form action={`${base}/${id}/move`} className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
              <L label="服務人員"><Select name="st" defaultValue={st}>{staff.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}</Select></L>
              <L label="日期"><input type="date" name="d" defaultValue={day} min={today} className={inputClass} /></L>
              <SubmitButton kind="secondary">查空檔</SubmitButton>
            </form>
          </Panel>
          <Section title={`${shortDay(day)} 可以改到`} aside={<span className="flex gap-3">{day > today ? <Link href={keep({ d: addDays(day, -1) })} className="underline underline-offset-4">前一天</Link> : null}<Link href={keep({ d: addDays(day, 1) })} className="underline underline-offset-4">後一天</Link></span>}>
            <Panel className="p-4 md:p-5">
              {slots.length ? (
                <div className="flex flex-wrap gap-2">
                  {slots.map((x) => (
                    <ActionForm key={x.starts_at} action={rescheduleBooking} hidden={{ slug, id, staff: x.staff_id, start: x.starts_at }} submit={formatTime(x.starts_at)} kind="secondary" />
                  ))}
                </div>
              ) : <p className="m-0 text-[14px] text-muted-foreground">這天沒有可以改的時間，換一天或換服務人員試試。</p>}
            </Panel>
          </Section>
        </>
      )}
    </>
  );
}
