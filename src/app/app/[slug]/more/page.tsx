import { notFound } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";
import { buildTenantNav } from "@/lib/tenant-nav";
import { getT } from "@/lib/i18n/server";
import { MoreList } from "@/components/shell";
import { PageHeader } from "@/components/ui/misc";

export default async function MorePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  const t = await getT();
  const { moreItems, locked } = buildTenantNav(ctx);
  return (
    <>
      <div className="px-5 md:px-0"><PageHeader eyebrow={ctx.user.email} title={t("更多")} /></div>
      <MoreList items={moreItems.map((i) => ({ ...i, label: t(i.label), hint: i.hint && t(i.hint) }))} />
      {locked.length ? (
        <div className="px-5 flex flex-col gap-1">
          <span className="text-[12px] text-muted-foreground">{t("未開通")}</span>
          <span className="text-[14px] text-subtle-foreground">{locked.map((l) => t(l.label)).join(t("、"))}</span>
        </div>
      ) : null}
      <form action="/auth/logout" method="post" className="px-5"><button className="h-11 text-danger">{t("登出")}</button></form>
    </>
  );
}
