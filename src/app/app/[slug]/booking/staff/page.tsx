import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, Status, Tag, todayTaipei } from "@/components/ui/misc";
import { Input, Select, inputClass } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { WEEKDAYS, one, shortDay, taipeiAt } from "@/lib/booking";
import { formatTime, dayKey } from "@/components/ui/misc";
import { addTimeOff, archiveStaff, deleteTimeOff, saveHours, saveSettings, saveShifts, saveStaff } from "../actions";

export const metadata = { title: "人員與班表" };

const ORDER = [1, 2, 3, 4, 5, 6, 0]; // 週一排第一

/** 人員、每週班表、休假／加開、營業時間、預約規則。改這裡不會動到已經約好的預約。 */
export default async function StaffPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  const head = <div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "預約" }} title="人員與班表" description="班表決定每個人哪些時間可以被預約。休假、臨時加開只影響那一天。" /></div>;
  if (!gate.ok) return (<>{head}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("booking.setup")) return (<>{head}<Panel><EmptyState title="你的角色不能修改班表" body="班表由老闆或店長設定；你的預約可以在「我的預約」查看。" /></Panel></>);
  const db = await createClient();
  const t = ctx.tenant.id;
  await db.rpc("ensure_booking_staff", { p_tenant: t });
  const today = todayTaipei();
  const [{ data: staff }, { data: shifts }, { data: offs }, { data: hours }, { data: settings }, { data: members }] = await Promise.all([
    db.from("staff_members").select("id, display_name, title, user_id, accepts_online, status").eq("tenant_id", t).order("status").order("sort_order").order("display_name"),
    db.from("staff_shifts").select("staff_id, weekday, start_time, end_time").eq("tenant_id", t),
    db.from("staff_time_off").select("id, staff_id, kind, starts_at, ends_at, note").eq("tenant_id", t).gte("ends_at", taipeiAt(today, "00:00")).order("starts_at").limit(60),
    db.from("business_hours").select("weekday, open_time, close_time").eq("tenant_id", t),
    db.from("booking_settings").select("*").eq("tenant_id", t).maybeSingle(),
    db.from("memberships").select("user_id, status, profiles:user_id(email, full_name)").eq("tenant_id", t).eq("status", "active"),
  ]);
  const memberLabel = new Map((members ?? []).map((m) => { const p = one(m.profiles as unknown as { email: string; full_name: string | null } | null); return [m.user_id as string, p?.full_name || p?.email || "成員"]; }));
  const active = (staff ?? []).filter((s) => s.status === "active");
  const shiftOf = (sid: string, d: number) => (shifts ?? []).find((x) => x.staff_id === sid && x.weekday === d);
  const hourOf = (d: number) => (hours ?? []).find((x) => x.weekday === d);
  const name = new Map((staff ?? []).map((s) => [s.id, s.display_name]));
  const s5 = (v?: string | null) => (v ? v.slice(0, 5) : "");

  const staffFields = (s?: (typeof active)[number]) => (
    <>
      <div className="grid gap-3 md:grid-cols-3">
        <L label="稱呼"><Input name="display_name" defaultValue={s?.display_name} maxLength={40} required placeholder="例如：安安" /></L>
        <L label="職稱（選填）"><Input name="title" defaultValue={s?.title} maxLength={30} placeholder="例如：美甲師" /></L>
        <L label="對應的登入帳號" hint="連上帳號後，這位員工登入就看得到自己的預約">
          <Select name="user_id" defaultValue={s?.user_id ?? ""}>
            <option value="">不連帳號（只排班）</option>
            {[...memberLabel].map(([id, label]) => <option key={id} value={id}>{label}</option>)}
          </Select>
        </L>
      </div>
      <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="accepts_online" defaultChecked={s ? s.accepts_online : true} className="size-4" />開放顧客線上指定</label>
    </>
  );

  return (
    <>
      {head}
      <Section title="服務人員" aside={`${active.length} 位`}>
        <Panel>
          <ul className="m-0 p-0 list-none">
            {(staff ?? []).map((s) => (
              <li key={s.id} className="border-b border-border last:border-b-0">
                <details>
                  <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer flex items-center justify-between gap-3 px-5 md:px-6 py-3.5 hover:bg-hover">
                    <span className="flex flex-col min-w-0">
                      <span className="font-medium">{s.display_name}{s.title ? <span className="text-muted-foreground font-normal">・{s.title}</span> : null}</span>
                      <span className="text-[13px] text-muted-foreground">
                        {ORDER.map((d) => { const x = shiftOf(s.id, d); return x ? `${WEEKDAYS[d].slice(1)} ${s5(x.start_time)}–${s5(x.end_time)}` : null; }).filter(Boolean).join("・") || "還沒排班"}
                      </span>
                    </span>
                    <span className="flex gap-2 shrink-0">
                      {s.status !== "active" ? <Status kind="muted">已停用</Status> : s.user_id ? <Tag>{memberLabel.get(s.user_id) ?? "已連帳號"}</Tag> : <Tag>未連帳號</Tag>}
                    </span>
                  </summary>
                  <div className="px-5 md:px-6 pb-5 flex flex-col gap-5">
                    <ActionForm action={saveStaff} hidden={{ slug, id: s.id }} submit="儲存" kind="secondary">{staffFields(s)}</ActionForm>
                    {s.status === "active" ? (
                      <ActionForm action={saveShifts} hidden={{ slug, staff: s.id }} submit="儲存班表" kind="primary">
                        <span className="text-[13px] font-medium">每週班表（空白＝休息）</span>
                        <div className="grid gap-2">
                          {ORDER.map((d) => (
                            <div key={d} className="grid grid-cols-[3rem_1fr_auto_1fr] items-center gap-2">
                              <span className="text-[14px]">{WEEKDAYS[d]}</span>
                              <input type="time" name={`s${d}`} defaultValue={s5(shiftOf(s.id, d)?.start_time)} step={900} className={inputClass} aria-label={`${WEEKDAYS[d]}上班`} />
                              <span className="text-muted-foreground">–</span>
                              <input type="time" name={`e${d}`} defaultValue={s5(shiftOf(s.id, d)?.end_time)} step={900} className={inputClass} aria-label={`${WEEKDAYS[d]}下班`} />
                            </div>
                          ))}
                        </div>
                      </ActionForm>
                    ) : null}
                    <ActionForm action={archiveStaff} hidden={{ slug, id: s.id, restore: s.status === "active" ? "0" : "1" }} submit={s.status === "active" ? "停用（離職）" : "重新啟用"} kind={s.status === "active" ? "danger" : "secondary"} />
                  </div>
                </details>
              </li>
            ))}
          </ul>
        </Panel>
        <Panel className="p-5 md:p-6"><ActionForm action={saveStaff} hidden={{ slug }} submit="新增服務人員" kind="secondary" resetOnSuccess>{staffFields()}</ActionForm></Panel>
      </Section>

      <Section title="休假與臨時加開" aside={`${(offs ?? []).length} 筆`}>
        <Panel>
          {(offs ?? []).length ? (
            <ul className="m-0 p-0 list-none">
              {(offs ?? []).map((o) => (
                <li key={o.id} className="flex flex-wrap items-center justify-between gap-3 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                  <span className="text-[14px]">
                    <span className="font-medium">{name.get(o.staff_id)}</span>・{o.kind === "extra" ? "加開" : "休假"}・{shortDay(dayKey(o.starts_at))} {formatTime(o.starts_at)}–{formatTime(o.ends_at)}{o.note ? `・${o.note}` : ""}
                  </span>
                  <ActionForm action={deleteTimeOff} hidden={{ slug, id: o.id }} submit="刪除" kind="ghost" />
                </li>
              ))}
            </ul>
          ) : <p className="m-0 px-5 md:px-6 py-4 text-[14px] text-muted-foreground">接下來沒有休假或加開。</p>}
        </Panel>
        <Panel className="p-5 md:p-6">
          <ActionForm action={addTimeOff} hidden={{ slug }} submit="加入" kind="secondary" resetOnSuccess>
            <div className="grid gap-3 md:grid-cols-[1fr_1fr_1fr_1fr_1fr]">
              <L label="人員"><Select name="staff">{active.map((s) => <option key={s.id} value={s.id}>{s.display_name}</option>)}</Select></L>
              <L label="類型"><Select name="kind"><option value="off">休假／休息</option><option value="extra">臨時加開</option></Select></L>
              <L label="日期"><input type="date" name="day" min={today} defaultValue={today} className={inputClass} /></L>
              <L label="開始" hint="整天休假可以空白"><input type="time" name="start" step={900} className={inputClass} /></L>
              <L label="結束"><input type="time" name="end" step={900} className={inputClass} /></L>
            </div>
            <L label="備註（選填）"><Input name="note" maxLength={60} placeholder="例如：午休、特休" /></L>
          </ActionForm>
        </Panel>
      </Section>

      <Section title="營業時間" fold aside={(hours ?? []).length ? "已設定" : "沒設定＝只看班表"}>
        <Panel className="p-5 md:p-6">
          <ActionForm action={saveHours} hidden={{ slug }} submit="儲存營業時間" kind="secondary">
            <div className="grid gap-2">
              {ORDER.map((d) => (
                <div key={d} className="grid grid-cols-[3rem_1fr_auto_1fr] items-center gap-2">
                  <span className="text-[14px]">{WEEKDAYS[d]}</span>
                  <input type="time" name={`o${d}`} defaultValue={s5(hourOf(d)?.open_time)} step={900} className={inputClass} aria-label={`${WEEKDAYS[d]}開門`} />
                  <span className="text-muted-foreground">–</span>
                  <input type="time" name={`c${d}`} defaultValue={s5(hourOf(d)?.close_time)} step={900} className={inputClass} aria-label={`${WEEKDAYS[d]}打烊`} />
                </div>
              ))}
            </div>
          </ActionForm>
        </Panel>
      </Section>

      <Section title="預約規則" fold>
        <Panel className="p-5 md:p-6">
          <ActionForm action={saveSettings} hidden={{ slug }} submit="儲存規則" kind="secondary">
            <div className="grid gap-3 md:grid-cols-4">
              <L label="時段間隔"><Select name="slot_step_min" defaultValue={String(settings?.slot_step_min ?? 15)}>{[10, 15, 20, 30, 60].map((n) => <option key={n} value={n}>每 {n} 分鐘</option>)}</Select></L>
              <L label="最晚提前（分鐘）" hint="線上預約要提前多久"><Input name="min_notice_min" type="number" min={0} defaultValue={settings?.min_notice_min ?? 60} /></L>
              <L label="可預約天數"><Input name="max_days_ahead" type="number" min={1} max={365} defaultValue={settings?.max_days_ahead ?? 60} /></L>
              <L label="改期／取消期限（小時前）"><Input name="change_cutoff_hours" type="number" min={0} max={168} defaultValue={settings?.change_cutoff_hours ?? 24} /></L>
            </div>
            <label className="flex items-center gap-2 text-[14px]"><input type="checkbox" name="online_requires_confirm" defaultChecked={settings?.online_requires_confirm ?? false} className="size-4" />線上預約要店家確認後才算成立</label>
            <L label="店家地址（線上預約頁顯示）"><Input name="address" defaultValue={settings?.address ?? ""} maxLength={120} /></L>
            <L label="預約須知（線上預約頁顯示）"><Textarea name="rules_text" defaultValue={settings?.rules_text ?? ""} maxLength={1000} placeholder="例如：遲到 15 分鐘以上可能需要改期" /></L>
          </ActionForm>
        </Panel>
      </Section>
    </>
  );
}
