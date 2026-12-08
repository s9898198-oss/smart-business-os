import Link from "next/link";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/session";
import { createClient } from "@/lib/supabase/server";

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

  const count = tenants.length + (user.isPlatformAdmin ? 1 : 0);
  if (count === 1) redirect(user.isPlatformAdmin ? "/admin" : `/app/${tenants[0].t!.slug}`);

  return (
    <main className="min-h-dvh flex flex-col items-center px-5 pt-[12vh] pb-10">
      <div className="w-full max-w-[420px] flex flex-col gap-6">
        <div className="flex flex-col gap-1">
          <p className="m-0 text-[13px] text-muted-foreground">{user.email}</p>
          <h1 className="m-0 text-[22px] font-semibold">選擇工作區</h1>
        </div>
        {count === 0 ? (
          <p className="m-0 text-subtle-foreground">你的帳號目前沒有加入任何商家。請聯絡邀請你的人，或確認是否用正確的 Email 登入。</p>
        ) : (
          <ul className="m-0 p-0 list-none flex flex-col bg-surface border border-border">
            {user.isPlatformAdmin ? (
              <li className="border-b border-border last:border-b-0">
                <Link href="/admin" className="flex items-center justify-between px-4 min-h-14 hover:bg-muted">
                  <span className="font-medium">平台管理後台</span><span className="text-[13px] text-muted-foreground">平台管理員</span>
                </Link>
              </li>
            ) : null}
            {tenants.map(({ t, role }) => (
              <li key={t!.slug} className="border-b border-border last:border-b-0">
                <Link href={`/app/${t!.slug}`} className="flex items-center justify-between px-4 min-h-14 hover:bg-muted">
                  <span className="font-medium">{t!.name}</span><span className="text-[13px] text-muted-foreground">{role.name}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
        <form action="/auth/logout" method="post"><button className="text-[14px] text-subtle-foreground underline underline-offset-4">登出</button></form>
      </div>
    </main>
  );
}
