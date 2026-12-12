import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";
import { ChevronRight } from "lucide-react";
import { WorkspaceMark } from "@/components/shell";
import { UserAvatar } from "@/components/ui/identity";
import { ThemeToggle } from "@/components/theme-toggle";

export const metadata = { title: "選擇工作區" };

export default async function SelectPage() {
  const user = await requireUser("/select");
  const supabase = await createClient();
  const { data: rows } = await supabase
    .from("memberships")
    .select("status, roles(name), tenants(slug, name, status)")
    .eq("user_id", user.id)
    .eq("status", "active");
  const tenants = (rows ?? [])
    .map((r) => ({ t: (Array.isArray(r.tenants) ? r.tenants[0] : r.tenants) as { slug: string; name: string; status: string } | null, role: (Array.isArray(r.roles) ? r.roles[0] : r.roles) as { name: string } }))
    .filter((x) => x.t && ["trial", "active"].includes(x.t.status));

  // 合作夥伴（2-5）：不是商家成員，只能進合作夥伴後台
  const { data: pw } = await supabase.rpc("my_partner_workspaces");
  const partnerOf = (pw ?? []) as { partner_id: string; partner_name: string; tenant_name: string }[];
  const count = tenants.length + (user.isPlatformAdmin ? 1 : 0) + (partnerOf.length ? 1 : 0);
  if (count === 1) redirect(user.isPlatformAdmin ? "/admin" : partnerOf.length ? "/partner" : `/app/${tenants[0].t!.slug}`);

  return (
    <main className="min-h-dvh flex flex-col items-center px-5 pt-[12vh] pb-10">
      <div className="w-full max-w-[420px] flex flex-col gap-6">
        <div className="flex flex-col gap-3">
          <span className="flex items-center gap-2 text-[13px] text-muted-foreground"><UserAvatar email={user.email ?? ""} size="sm" />{user.email}</span>
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em]">選擇工作區</h1>
        </div>
        {count === 0 ? (
          <p className="m-0 text-subtle-foreground">你的帳號目前沒有加入任何商家。請聯絡邀請你的人，或確認是否用正確的 Email 登入。</p>
        ) : (
          <ul className="m-0 p-0 list-none flex flex-col bg-surface border border-border rounded-[20px] overflow-hidden">
            {user.isPlatformAdmin ? (
              <li className="border-b border-border last:border-b-0">
                <Link href="/admin" className="group flex items-center gap-3 px-4 min-h-16 hover:bg-hover focus-ring">
                  <WorkspaceMark name="平台" />
                  <span className="flex flex-col flex-1 min-w-0"><span className="font-medium">平台管理後台</span><span className="text-[13px] text-muted-foreground">平台管理員</span></span>
                  <ChevronRight size={16} className="text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
                </Link>
              </li>
            ) : null}
            {tenants.map(({ t, role }) => (
              <li key={t!.slug} className="border-b border-border last:border-b-0">
                <Link href={`/app/${t!.slug}`} className="group flex items-center gap-3 px-4 min-h-16 hover:bg-hover focus-ring">
                  <WorkspaceMark name={t!.name} color="#404040" />
                  <span className="flex flex-col flex-1 min-w-0"><span className="font-medium truncate">{t!.name}</span><span className="text-[13px] text-muted-foreground">{role.name}</span></span>
                  <ChevronRight size={16} className="text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
                </Link>
              </li>
            ))}
            {partnerOf.length ? (
              <li className="border-b border-border last:border-b-0">
                <Link href="/partner" className="group flex items-center gap-3 px-4 min-h-16 hover:bg-hover focus-ring">
                  <WorkspaceMark name="夥" color="#404040" />
                  <span className="flex flex-col flex-1 min-w-0"><span className="font-medium truncate">合作夥伴分潤</span><span className="text-[13px] text-muted-foreground truncate">{partnerOf.map((p) => p.tenant_name).join("、")}</span></span>
                  <ChevronRight size={16} className="text-muted-foreground group-hover:text-foreground" aria-hidden="true" />
                </Link>
              </li>
            ) : null}
          </ul>
        )}
        <div className="flex items-center justify-between"><form action="/auth/logout" method="post"><button className="text-[14px] text-subtle-foreground underline underline-offset-4">登出</button></form><ThemeToggle withLabel /></div>
      </div>
    </main>
  );
}
