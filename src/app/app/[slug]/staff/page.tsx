import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, Panel, Section, EmptyState, Status, formatDateTime } from "@/components/ui/misc";
import { InviteStaffForm, MemberRow } from "./forms";

export const metadata = { title: "員工" };

export default async function StaffPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const header = <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.tenant.name} title="員工" /></div>;
  if (!ctx.permissions.has("staff.manage")) {
    return (<>{header}<Panel><EmptyState title="沒有權限" body="只有商家老闆可以管理員工與權限。" /></Panel></>);
  }
  const supabase = await createClient();
  const [{ data: members }, { data: invites }] = await Promise.all([
    supabase.from("memberships").select("id, status, user_id, roles(key, name, rank), profiles:user_id(email, full_name)").eq("tenant_id", ctx.tenant.id).order("created_at"),
    supabase.from("invitations").select("id, email, expires_at, accepted_at, revoked_at, created_at, roles(name)").eq("tenant_id", ctx.tenant.id).is("accepted_at", null).is("revoked_at", null).order("created_at", { ascending: false }),
  ]);
  const one = <T,>(x: T | T[] | null): T | null => (Array.isArray(x) ? x[0] ?? null : x);
  const pending = (invites ?? []).filter((i) => new Date(i.expires_at) > new Date());

  return (
    <>
      {header}
      <Section title="邀請員工">
        <Panel className="p-5 md:p-6"><InviteStaffForm slug={slug} canInviteOwner={ctx.role.key === "owner"} /></Panel>
      </Section>
      <Section title="成員" aside="老闆：全部權限｜店長：營運功能＋操作紀錄｜員工：只能使用營運功能">
        <Panel>
          {(members ?? []).map((m) => {
            const p = one(m.profiles as { email: string; full_name: string | null } | { email: string; full_name: string | null }[] | null);
            const r = one(m.roles as { key: string; name: string; rank: number } | { key: string; name: string; rank: number }[] | null)!;
            return <MemberRow key={m.id} slug={slug} membershipId={m.id} name={p?.full_name ?? "—"} email={p?.email ?? ""} roleKey={r.key} status={m.status} isSelf={m.user_id === ctx.user.id} />;
          })}
        </Panel>
      </Section>
      {pending.length ? (
        <Section title="等待接受的邀請">
          <Panel>
            <ul className="m-0 p-0 list-none">
              {pending.map((i) => (
                <li key={i.id} className="flex flex-wrap justify-between gap-2 px-5 md:px-6 py-3 border-b border-border last:border-b-0">
                  <span className="flex flex-col"><span className="break-all">{i.email}</span><span className="text-[12px] text-muted-foreground">{one(i.roles as { name: string } | { name: string }[] | null)?.name}・{formatDateTime(i.created_at)} 寄出</span></span>
                  <Status kind="warn">等待接受</Status>
                </li>
              ))}
            </ul>
          </Panel>
        </Section>
      ) : null}
    </>
  );
}
