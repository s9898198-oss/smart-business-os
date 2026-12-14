import { createClient } from "@/lib/supabase/server";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, Status, Tag } from "@/components/ui/misc";
import { Input, Select } from "@/components/ui/field";
import { ActionForm, L, Textarea } from "@/components/ui/action-form";
import { formatMoney } from "@/lib/pricing";
import { durationText } from "@/lib/booking";
import { archiveService, saveResource, saveService } from "../actions";

export const metadata = { title: "服務項目" };

type Svc = { id: string; name: string; category: string; description: string; duration_min: number; buffer_min: number; price: number; is_addon: boolean; online: boolean; status: string };

/** 服務項目：名稱、分類、服務時間、整理時間、價格、加購、開放線上、誰會做、要用的共用設備。 */
export default async function ServicesPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const gate = await moduleGate(slug, "booking");
  const base = `/app/${slug}/booking`;
  const head = <div className="px-5 md:px-0"><PageHeader back={{ href: base, label: "預約" }} title="服務項目" description="服務時間決定可約的空檔；整理時間接在服務後面，期間不能再排人。加購項目要跟主服務一起預約。" /></div>;
  if (!gate.ok) return (<>{head}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  if (!ctx.permissions.has("booking.setup")) return (<>{head}<Panel><EmptyState title="你的角色不能修改服務項目" body="服務與價格由老闆或店長設定。" /></Panel></>);
  const db = await createClient();
  const t = ctx.tenant.id;
  const [{ data: svcs }, { data: staff }, { data: ss }, { data: res }, { data: sr }] = await Promise.all([
    db.from("booking_services").select("id, name, category, description, duration_min, buffer_min, price, is_addon, online, status").eq("tenant_id", t).order("status").order("is_addon").order("sort_order").order("name"),
    db.from("staff_members").select("id, display_name").eq("tenant_id", t).eq("status", "active").order("sort_order"),
    db.from("service_staff").select("service_id, staff_id").eq("tenant_id", t),
    db.from("booking_resources").select("id, name, capacity").eq("tenant_id", t).eq("status", "active").order("name"),
    db.from("service_resources").select("service_id, resource_id").eq("tenant_id", t),
  ]);
  const list = (svcs ?? []) as Svc[];
  const staffOf = (id: string) => (ss ?? []).filter((x) => x.service_id === id).map((x) => x.staff_id);
  const resOf = (id: string) => (sr ?? []).find((x) => x.service_id === id)?.resource_id ?? "";
  const staffName = new Map((staff ?? []).map((s) => [s.id, s.display_name]));

  const fields = (s?: Svc) => (
    <>
      <div className="grid gap-3 md:grid-cols-2">
        <L label="服務名稱"><Input name="name" defaultValue={s?.name} maxLength={60} required placeholder="例如：手部單色" /></L>
        <L label="分類（選填）"><Input name="category" defaultValue={s?.category} maxLength={30} placeholder="例如：美甲、美睫" /></L>
      </div>
      <div className="grid gap-3 grid-cols-3">
        <L label="服務時間（分）"><Input name="duration_min" type="number" min={5} max={720} step={5} defaultValue={s?.duration_min ?? 60} required /></L>
        <L label="整理時間（分）"><Input name="buffer_min" type="number" min={0} max={240} step={5} defaultValue={s?.buffer_min ?? 0} /></L>
        <L label="價格（元）"><Input name="price" inputMode="decimal" defaultValue={s ? String(s.price / 100) : ""} placeholder="1200" /></L>
      </div>
      <L label="說明（選填，線上預約頁會顯示）"><Textarea name="description" defaultValue={s?.description} maxLength={300} /></L>
      <div className="flex flex-wrap gap-x-6 gap-y-2 text-[14px]">
        <label className="flex items-center gap-2"><input type="checkbox" name="is_addon" defaultChecked={s?.is_addon} className="size-4" />這是加購項目（例：卸甲）</label>
        <label className="flex items-center gap-2"><input type="checkbox" name="online" defaultChecked={s ? s.online : true} className="size-4" />開放顧客線上預約</label>
      </div>
      {(staff ?? []).length > 1 ? (
        <fieldset className="m-0 p-0 border-0 flex flex-col gap-1.5">
          <legend className="text-[13px] font-medium mb-1">誰會做（都不勾＝所有人都能做）</legend>
          <div className="flex flex-wrap gap-x-5 gap-y-2 text-[14px]">
            {(staff ?? []).map((m) => <label key={m.id} className="flex items-center gap-2"><input type="checkbox" name="staff" value={m.id} defaultChecked={s ? staffOf(s.id).includes(m.id) : false} className="size-4" />{m.display_name}</label>)}
          </div>
        </fieldset>
      ) : null}
      {(res ?? []).length ? (
        <L label="需要的共用設備（選填）" hint="例如只有一張美睫床：同時段只能排一位。">
          <Select name="resource" defaultValue={s ? resOf(s.id) : ""}>
            <option value="">不需要</option>
            {(res ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}（{r.capacity} 個）</option>)}
          </Select>
        </L>
      ) : null}
    </>
  );

  return (
    <>
      {head}
      <Section title="目前的服務" aside={`${list.filter((s) => s.status === "active").length} 項`}>
        <Panel>
          {!list.length ? <EmptyState title="還沒有服務項目" body="在下面新增第一項服務。" /> : (
            <ul className="m-0 p-0 list-none">
              {list.map((s) => (
                <li key={s.id} className="border-b border-border last:border-b-0">
                  <details className="group">
                    <summary className="list-none [&::-webkit-details-marker]:hidden cursor-pointer grid grid-cols-[minmax(0,1fr)_auto] gap-3 px-5 md:px-6 py-3.5 hover:bg-hover">
                      <span className="flex flex-col min-w-0">
                        <span className="font-medium">{s.is_addon ? "＋" : ""}{s.name}{s.category ? <span className="text-muted-foreground font-normal">・{s.category}</span> : null}</span>
                        <span className="text-[13px] text-muted-foreground">
                          {durationText(s.duration_min)}{s.buffer_min ? `＋整理 ${s.buffer_min} 分` : ""}・{formatMoney(s.price)}
                          {staffOf(s.id).length ? `・${staffOf(s.id).map((x) => staffName.get(x)).filter(Boolean).join("、")}` : ""}
                        </span>
                      </span>
                      <span className="flex flex-col items-end gap-1">
                        {s.status !== "active" ? <Status kind="muted">已下架</Status> : s.online ? <Tag>線上可約</Tag> : <Tag>只限店內</Tag>}
                      </span>
                    </summary>
                    <div className="px-5 md:px-6 pb-5 flex flex-col gap-3">
                      <ActionForm action={saveService} hidden={{ slug, id: s.id }} submit="儲存" kind="primary">{fields(s)}</ActionForm>
                      <ActionForm action={archiveService} hidden={{ slug, id: s.id, restore: s.status === "active" ? "0" : "1" }} submit={s.status === "active" ? "下架這項服務" : "重新上架"} kind={s.status === "active" ? "danger" : "secondary"} />
                    </div>
                  </details>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>
      <Section title="新增服務">
        <Panel className="p-5 md:p-6"><ActionForm action={saveService} hidden={{ slug }} submit="新增服務" kind="primary" resetOnSuccess>{fields()}</ActionForm></Panel>
      </Section>
      <Section title="共用設備" fold aside={(res ?? []).length ? `${(res ?? []).length} 項` : "選填"}>
        <Panel className="p-5 md:p-6 flex flex-col gap-3">
          {(res ?? []).length ? <p className="m-0 text-[14px]">{(res ?? []).map((r) => `${r.name}（${r.capacity}）`).join("、")}</p> : <p className="m-0 text-[14px] text-muted-foreground">床位、包廂、儀器數量有限時才需要設定。</p>}
          <ActionForm action={saveResource} hidden={{ slug }} submit="新增設備" inline resetOnSuccess>
            <L label="名稱"><Input name="name" maxLength={40} placeholder="例如：美睫床" /></L>
            <L label="數量"><Input name="capacity" type="number" min={1} max={20} defaultValue={1} className="w-24" /></L>
          </ActionForm>
        </Panel>
      </Section>
    </>
  );
}
