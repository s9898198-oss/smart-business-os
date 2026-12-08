import { notFound, redirect } from "next/navigation";
import { getTenantContext } from "@/lib/tenant";

export default async function SettingsRedirect({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ctx = await getTenantContext(slug);
  if (!ctx) notFound();
  redirect(`/app/${slug}/settings/${ctx.tenant.id}`);
}
