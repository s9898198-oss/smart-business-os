import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, formatTime, todayTaipei } from "@/components/ui/misc";
import { Input, Select, inputClass } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { SubmitButton } from "@/components/ui/button";
import { formatMoney } from "@/lib/pricing";
import { cn } from "@/lib/cn";
import { addDays, durationText, isDay, nowMs, shortDay } from "@/lib/booking";
import { createBooking } from "../actions";
import { IdemField } from "../client";

export const metadata = { title: "新增預約" };

type Svc = { id: string; name: string; category: string; duration_min: number; buffer_min: number; price: number | null; is_addon: boolean };

/**
 * 新增預約（櫃台、老闆、員工替自己）：選服務 → 選時間 → 填顧客。
 * 每一步都是網址參數，手機上一頁、重新整理都不會亂掉；時段由資料庫算，送出時再重查一次。
 */
export default async function NewBooking({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ s?: string | string[]; st?: string; d?: string; t?: string; cq?: string }>;
}) {
  const [{ slug }, sp] = await Promise.all([params, searchParams]);
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  const head = <div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "預約" }} title="新增預約" /></div>;
  if (!gate.ok) return (<>{head}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const db = await createClient();
  const today = todayTaipei();
  const day = isDay(sp.d) && sp.d >= today ? sp.d : today;
  const picked = (Array.isArray(sp.s) ? sp.s : (sp.s ?? "").split(",")).filter(Boolean);
  const [{ data: svcRows }, { data: staffRows }, { data: mine }] = await Promise.all([
    db.from("booking_services").select(ctx.permissions.has("booking.money") ? "id, name, category, duration_min, buffer_min, price, is_addon" : "id, name, category, duration_min, buffer_min, is_addon")
      .eq("tenant_id", ctx.tenant.id).eq("status", "active").order("is_addon").order("sort_order").order("name"),
    db.from("staff_members").select("id, display_name").eq("tenant_id", ctx.tenant.id).eq("status", "active").order("sort_order").order("display_name"),
    db.rpc("my_staff_ids", { p_tenant: ctx.tenant.id }),
  ]);
  const services = ((svcRows ?? []) as unknown as Svc[]).map((s) => ({ ...s, price: s.price ?? null }));
  const all = ctx.permissions.has("booking.all");
  const myIds = new Set((mine as string[] | null) ?? []);
  const staff = (staffRows ?? []).filter((s) => all || myIds.has(s.id));
  const st = staff.some((s) => s.id === sp.st) ? sp.st! : staff.length === 1 ? staff[0].id : "";
  const chosen = services.filter((s) => picked.includes(s.id));
  const totalMin = chosen.reduce((n, s) => n + s.duration_min, 0);
  const totalPrice = chosen.every((s) => s.price !== null) ? chosen.reduce((n, s) => n + (s.price ?? 0), 0) : null;

  if (!services.length || !staff.length) {
    return (<>{head}<Panel><EmptyState title={!staff.length ? "還沒有可以排的服務人員" : "還沒有服務項目"}
      body={ctx.permissions.has("booking.setup") ? "先到「服務項目」和「人員與班表」設定好，就能開始新增預約。" : "請老闆或店長先設定服務項目、把你加成服務人員。"}
      action={ctx.permissions.has("booking.setup") ? <Link href={`${base}/${!services.length ? "services" : "staff"}`} className="underline underline-offset-4 text-[14px]">去設定</Link> : undefined} /></Panel></>);
  }

  type Slot = { staff_id: string; starts_at: string; ends_at: string };
  let slots: Slot[] = [];
  if (chosen.length && chosen.some((s) => !s.is_addon)) {
    const { data } = await db.rpc("booking_slots", { p_tenant: ctx.tenant.id, p_day: day, p_services: chosen.map((s) => s.id), p_staff: st || null });
    // 今天：已經過去的時間不列（剛開始 15 分鐘內的還留著，方便補登現場客）
    const cut = day === today ? nowMs() - 15 * 60000 : 0;
    slots = ((data ?? []) as Slot[]).filter((x) => new Date(x.starts_at).getTime() >= cut);
  }
  const staffName = new Map(staff.map((s) => [s.id, s.display_name]));
  const keep = (o: Record<string, string | null>) => {
    const p = new URLSearchParams();
    const m = { s: picked.join(","), st, d: day, ...o };
    for (const [k, v] of Object.entries(m)) if (v) p.set(k, v);
    return `${base}/new?${p.toString()}`;
  };
  const chosenSlot = sp.t ? slots.find((x) => x.starts_at === sp.t || new Date(x.starts_at).toISOString() === sp.t) : null;
  const slotStaff = chosenSlot ? (sp.st && slots.some((x) => x.staff_id === sp.st && x.starts_at === chosenSlot.starts_at) ? sp.st : chosenSlot.staff_id) : null;

  // 找既有顧客：看得到誰由資料庫決定（有開顧客管理＝全部顧客；沒開＝有預約過的顧客）
  const cq = (sp.cq ?? "").trim().slice(0, 40);
  let customers: { id: string; name: string; phone: string }[] = [];
  if (chosenSlot && cq) {
    const like = `%${cq.replace(/[\\%_,()]/g, " ")}%`;
    const { data } = await db.from("customers").select("id, name, phone").eq("tenant_id", ctx.tenant.id).eq("status", "active").or(`name.ilike.${like},phone.ilike.${like}`).limit(8);
    customers = data ?? [];
  }

  const mains = services.filter((s) => !s.is_addon), addons = services.filter((s) => s.is_addon);
  const svcLabel = (s: Svc) => `${s.name}・${durationText(s.duration_min)}${s.price !== null ? `・${formatMoney(s.price)}` : ""}`;

  return (
    <>
      {head}
      {/* 第一步：服務、人員、日期（改了就重新查空檔） */}
      <Section title="1. 服務與日期">
        <Panel className="p-5 md:p-6">
          <form action={`${base}/new`} className="flex flex-col gap-4">
            <fieldset className="flex flex-col gap-2 m-0 p-0 border-0">
              <legend className="text-[13px] font-medium mb-1.5">服務</legend>
              <div className="grid gap-2 md:grid-cols-2">
                {mains.map((s) => (
                  <label key={s.id} className="flex items-center gap-3 min-h-11 px-3.5 rounded-[12px] border border-border has-[:checked]:border-foreground has-[:checked]:bg-hover cursor-pointer">
                    <input type="checkbox" name="s" value={s.id} defaultChecked={picked.includes(s.id)} className="size-4 accent-current" />
                    <span className="text-[14px]">{svcLabel(s)}</span>
                  </label>
                ))}
              </div>
              {addons.length ? (
                <>
                  <span className="text-[12px] text-muted-foreground mt-1">加購（要跟主服務一起選）</span>
                  <div className="grid gap-2 md:grid-cols-2">
                    {addons.map((s) => (
                      <label key={s.id} className="flex items-center gap-3 min-h-11 px-3.5 rounded-[12px] border border-dashed border-border has-[:checked]:border-foreground has-[:checked]:bg-hover cursor-pointer">
                        <input type="checkbox" name="s" value={s.id} defaultChecked={picked.includes(s.id)} className="size-4" />
                        <span className="text-[14px]">＋{svcLabel(s)}</span>
                      </label>
                    ))}
                  </div>
                </>
              ) : null}
            </fieldset>
            <div className="grid gap-3 md:grid-cols-[1fr_1fr_auto] md:items-end">
              <L label="服務人員">
                <Select name="st" defaultValue={st}>
                  {staff.length > 1 ? <option value="">不指定（列出所有人的空檔）</option> : null}
                  {staff.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}
                </Select>
              </L>
              <L label="日期"><input type="date" name="d" defaultValue={day} min={today} className={inputClass} /></L>
              <SubmitButton kind={chosen.length ? "secondary" : "primary"}>查空檔</SubmitButton>
            </div>
          </form>
        </Panel>
      </Section>

      {/* 第二步：時間 */}
      {chosen.length ? (
        <Section title="2. 選時間" aside={<>{chosen.map((s) => s.name).join("＋")}・共 {durationText(totalMin)}{totalPrice !== null ? `・${formatMoney(totalPrice)}` : ""}</>}>
          <div className="flex items-center gap-2 px-5 md:px-0 text-[14px]">
            {day > today ? <Link href={keep({ d: addDays(day, -1), t: null })} className="underline underline-offset-4">前一天</Link> : null}
            <span className="font-semibold">{shortDay(day)}</span>
            <Link href={keep({ d: addDays(day, 1), t: null })} className="underline underline-offset-4">後一天</Link>
          </div>
          <Panel className="p-4 md:p-5">
            {!chosen.some((s) => !s.is_addon) ? <p className="m-0 text-[14px] text-muted-foreground">加購要搭配一項主服務，請在上面再選一項服務。</p>
              : !slots.length ? <p className="m-0 text-[14px] text-muted-foreground">這天沒有可以約的時間（可能已約滿、沒有排班或不在服務限定時段）。換一天或換服務人員試試。</p>
                : st ? (
                  <div className="flex flex-wrap gap-2">
                    {slots.map((x) => (
                      <Link key={x.starts_at} href={keep({ t: x.starts_at, st: x.staff_id })} scroll={false}
                        className={cn("inline-flex items-center justify-center h-11 min-w-[4.75rem] px-3 rounded-[12px] border text-[15px] tabular-nums", chosenSlot?.starts_at === x.starts_at ? "bg-foreground text-on-foreground border-foreground" : "border-border bg-surface hover:bg-hover")}>
                        {formatTime(x.starts_at)}
                      </Link>
                    ))}
                  </div>
                ) : (
                  <div className="flex flex-col gap-4">
                    {[...new Set(slots.map((x) => x.staff_id))].map((sid) => (
                      <div key={sid} className="flex flex-col gap-2">
                        <span className="text-[13px] font-semibold">{staffName.get(sid)}</span>
                        <div className="flex flex-wrap gap-2">
                          {slots.filter((x) => x.staff_id === sid).map((x) => (
                            <Link key={x.starts_at} href={keep({ t: x.starts_at, st: sid })} scroll={false}
                              className="inline-flex items-center justify-center h-11 min-w-[4.75rem] px-3 rounded-[12px] border border-border bg-surface hover:bg-hover text-[15px] tabular-nums">{formatTime(x.starts_at)}</Link>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
          </Panel>
        </Section>
      ) : null}

      {/* 第三步：顧客 */}
      {chosenSlot && slotStaff ? (
        <Section title="3. 顧客">
          <Panel className="p-5 md:p-6 flex flex-col gap-4">
            <p className="m-0 text-[14px]"><span className="font-semibold">{shortDay(day)} {formatTime(chosenSlot.starts_at)}–{formatTime(chosenSlot.ends_at)}</span>・{staffName.get(slotStaff)}・{chosen.map((s) => s.name).join("＋")}</p>
            <form action={`${base}/new`} className="flex gap-2">
              {Object.entries({ s: picked.join(","), st: slotStaff, d: day, t: chosenSlot.starts_at }).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
              <Input name="cq" defaultValue={cq} placeholder="找既有顧客：電話或姓名" aria-label="找既有顧客" />
              <SubmitButton kind="secondary">找</SubmitButton>
            </form>
            <ActionForm action={createBooking} hidden={{ slug, services: chosen.map((s) => s.id).join(","), staff: slotStaff, start: chosenSlot.starts_at }} submit="確認預約" kind="primary">
              <IdemField />
              {cq ? (
                customers.length ? (
                  <fieldset className="m-0 p-0 border-0 flex flex-col gap-2">
                    <legend className="text-[13px] font-medium mb-1.5">選既有顧客</legend>
                    {customers.map((c) => (
                      <label key={c.id} className="flex items-center gap-3 min-h-11 px-3.5 rounded-[12px] border border-border has-[:checked]:border-foreground cursor-pointer">
                        <input type="radio" name="customer" value={c.id} className="size-4" />
                        <span className="text-[14px]">{c.name}<span className="text-muted-foreground">{c.phone ? `・${c.phone}` : ""}</span></span>
                      </label>
                    ))}
                    <label className="flex items-center gap-3 min-h-11 px-3.5 rounded-[12px] border border-dashed border-border has-[:checked]:border-foreground cursor-pointer">
                      <input type="radio" name="customer" value="" defaultChecked className="size-4" /><span className="text-[14px]">都不是，新增一位</span>
                    </label>
                  </fieldset>
                ) : <p className="m-0 text-[13px] text-muted-foreground">找不到「{cq}」，請直接填寫新顧客。</p>
              ) : null}
              <div className="grid gap-3 md:grid-cols-2">
                <L label="新顧客姓名" hint="選了既有顧客就不用填"><Input name="name" maxLength={80} autoComplete="off" /></L>
                <L label="手機" hint="同一支電話會接到原本的顧客檔，不重複建立"><Input name="phone" type="tel" inputMode="tel" maxLength={30} autoComplete="off" /></L>
              </div>
              <L label="預約方式">
                <Select name="source" defaultValue="phone">
                  <option value="phone">電話</option><option value="walk_in">現場</option><option value="line">LINE</option>
                  <option value="instagram">Instagram</option><option value="facebook">Facebook</option><option value="staff">店內建立</option><option value="other">其他</option>
                </Select>
              </L>
              <L label="備註（選填）"><Textarea name="note" maxLength={500} placeholder="例如：想做裸色、指甲偏短" /></L>
            </ActionForm>
          </Panel>
        </Section>
      ) : null}
    </>
  );
}
