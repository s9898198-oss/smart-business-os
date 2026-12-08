import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { buildTenantNav } from "@/lib/tenant-nav";
import { MoreList } from "@/components/shell";
import { PageHeader } from "@/components/ui/misc";

export default async function MorePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const { moreItems, locked } = buildTenantNav(ctx);
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.user.email} title="更多" /></div>
      <MoreList items={moreItems} />
      {locked.length ? (
        <div className="px-5 flex flex-col gap-1">
          <span className="text-[12px] text-muted-foreground">未開通</span>
          <span className="text-[14px] text-subtle-foreground">{locked.map((l) => l.label).join("、")}</span>
        </div>
      ) : null}
      <form action="/auth/logout" method="post" className="px-5"><button className="h-11 text-danger">登出</button></form>
    </>
  );
}
