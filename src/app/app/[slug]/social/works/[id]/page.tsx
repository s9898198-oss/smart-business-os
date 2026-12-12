import Link from "next/link";
import { notFound } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, Status, formatDate, formatDateTime } from "@/components/ui/misc";
import { Select } from "@/components/ui/field";
import { ActionForm } from "@/components/ui/action-form";
import { BUCKET } from "@/lib/works/files";
import { ROLE_LABEL, formatBytes, type Role } from "@/lib/works/roles";
import { setBatchOrder } from "../actions";
import { CopyCaption } from "../copy-caption";

export const metadata = { title: "作品檔案" };

type FileRow = { id: string; name: string; role: Role; seq: number | null; mime: string; size_bytes: number; sha256: string; storage_path: string; thumb_path: string | null; status: string; title: string; caption: string; verified_at: string | null };

export default async function WorkBatchPage({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = await params;
  const gate = await moduleGate(slug, "social");
  const base = `/app/${slug}/social/works`;
  if (!gate.ok) return (<><div className="px-5 md:px-0"><PageHeader title="作品檔案" /></div><Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const t = ctx.tenant.id;
  const supabase = await createClient();
  const { data: b } = await supabase.from("work_batches").select("id, brand, folder, account, made_at, order_id, kind, ratio, style, brief, created_at").eq("tenant_id", t).eq("id", id).maybeSingle();
  if (!b) notFound();
  const [{ data: files }, { data: orders }] = await Promise.all([
    supabase.from("work_files").select("id, name, role, seq, mime, size_bytes, sha256, storage_path, thumb_path, status, title, caption, verified_at").eq("tenant_id", t).eq("batch_id", id).order("name"),
    supabase.from("orders").select("id, title, code, customers!orders_tenant_id_customer_id_fkey(name)").eq("tenant_id", t).neq("status", "cancelled").order("signed_on", { ascending: false }).limit(300),
  ]);
  const fs = (files ?? []) as FileRow[];
  // 只替「這個人讀得到的檔案」發短效連結（一小時）：先經過 RLS 讀到紀錄，才用伺服器金鑰簽
  const paths = [...new Set(fs.flatMap((f) => [f.storage_path, f.thumb_path].filter(Boolean) as string[]))];
  const signed = paths.length ? (await createAdminClient().storage.from(BUCKET).createSignedUrls(paths, 3600)).data ?? [] : [];
  const url = new Map<string, string>(signed.filter((s) => s.signedUrl && s.path).map((s) => [s.path!, s.signedUrl as string]));
  const posts = new Map<number, { img?: FileRow; txt?: FileRow }>();
  for (const f of fs) if ((f.role === "post" || f.role === "caption") && f.seq) {
    const p = posts.get(f.seq) ?? {};
    if (f.role === "post") p.img = f; else p.txt = f;
    posts.set(f.seq, p);
  }
  const seqs = [...posts.keys()].sort((a, c) => a - c);
  const refs = fs.filter((f) => f.role === "reference");
  const others = fs.filter((f) => f.role === "plan" || f.role === "other");
  const verified = fs.filter((f) => f.status === "verified").length;
  const orderName = (o: { title: string; code: string; customers: unknown }) => {
    const c = (Array.isArray(o.customers) ? o.customers[0] : o.customers) as { name: string } | null;
    return `${c?.name ?? ""}・${o.title || o.code}`;
  };
  const badge = (f?: FileRow) => !f ? null : f.status === "verified" ? null : <Status kind={f.status === "mismatch" ? "danger" : "warn"}>{f.status === "mismatch" ? "內容不符，請重傳" : "還沒傳完"}</Status>;
  const thumb = (f: FileRow | undefined, alt: string, cls: string) => {
    if (!f) return <span className={`${cls} bg-muted grid place-items-center text-[12px] text-muted-foreground`}>沒有圖</span>;
    const src = f.thumb_path ? url.get(f.thumb_path) : undefined;
    const full = url.get(f.storage_path);
    return (
      <a href={full} target="_blank" rel="noopener noreferrer" className={`${cls} block overflow-hidden bg-muted`} aria-label={`開原圖：${alt}`}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {src ? <img src={src} alt={alt} loading="lazy" className="size-full object-cover" /> : <span className="size-full grid place-items-center text-[12px] text-muted-foreground">點開看原圖</span>}
      </a>
    );
  };

  return (
    <>
      <div className="px-5 md:px-0">
        <PageHeader eyebrow={<Link href={base} className="hover:underline underline-offset-4">作品檔案</Link>} title={b.brand || b.account || "作品"}
          description={[b.made_at ? `${formatDate(b.made_at.slice(0, 10))} 製作` : "", b.ratio ? `比例 ${b.ratio}` : "", `${fs.length} 個檔案、${formatBytes(fs.reduce((a, f) => a + Number(f.size_bytes), 0))}`, b.folder].filter(Boolean).join("・")} />
      </div>

      <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_18rem] md:items-start">
        <Section title="需求與風格">
          <Panel className="px-5 md:px-6 py-4 grid gap-3 text-[14px]">
            {b.brief ? <details><summary className="cursor-pointer font-medium">客戶需求</summary><p className="m-0 mt-2 whitespace-pre-wrap text-muted-foreground">{b.brief}</p></details> : null}
            {b.style ? <details><summary className="cursor-pointer font-medium">風格要求</summary><p className="m-0 mt-2 whitespace-pre-wrap text-muted-foreground">{b.style}</p></details> : null}
            {!b.brief && !b.style ? <p className="m-0 text-muted-foreground">這一批沒有企劃檔。</p> : null}
          </Panel>
        </Section>
        <Section title="案件">
          <Panel className="px-5 py-4 grid gap-3 text-[14px]">
            <ActionForm action={setBatchOrder} hidden={{ slug, id }} submit="儲存" inline>
              <Select name="orderId" defaultValue={b.order_id ?? ""} aria-label="這批作品屬於哪個案件">
                <option value="">（還沒掛案件）</option>
                {(orders ?? []).map((o) => <option key={o.id} value={o.id}>{orderName(o)}</option>)}
              </Select>
            </ActionForm>
            {b.order_id ? <Link href={`/app/${slug}/order/${b.order_id}`} className="underline underline-offset-4 text-[13px]">到案件頁</Link> : null}
            <span className="text-[13px] text-muted-foreground">{verified === fs.length ? `${fs.length} 個檔案都核對過，跟原檔一模一樣` : `已核對 ${verified} / ${fs.length}，其他的再上傳一次同一個資料夾就會補上`}</span>
          </Panel>
        </Section>
      </div>

      <Section title="貼文" aside={`${seqs.length} 則・點圖看原圖`}>
        {!seqs.length ? <Panel><EmptyState title="這一批沒有貼文圖" body="檔名是 01.png、02.png… 的才會列在這裡。" /></Panel> : (
          <ul className="m-0 p-0 list-none grid gap-3 grid-cols-2 lg:grid-cols-3 px-5 md:px-0">
            {seqs.map((n) => {
              const { img, txt } = posts.get(n)!;
              const title = img?.title || txt?.title || "";
              const caption = img?.caption || txt?.caption || "";
              return (
                <li key={n} className="rounded-[16px] border border-border bg-surface overflow-hidden flex flex-col">
                  {thumb(img, title || `第 ${n} 則`, "aspect-[3/4] w-full")}
                  <div className="p-3 sm:p-4 grid gap-2 text-[14px]">
                    <span className="flex items-start justify-between gap-2"><span className="font-medium">{String(n).padStart(2, "0")}・{title || "（沒有標題）"}</span>{badge(img) ?? badge(txt)}</span>
                    {caption ? (
                      <details>
                        <summary className="cursor-pointer text-[13px] text-muted-foreground line-clamp-2">{caption.replace(/\s+/g, " ")}</summary>
                        <p className="m-0 mt-2 whitespace-pre-wrap text-[13px]">{caption}</p>
                      </details>
                    ) : null}
                    <span className="flex flex-wrap items-center gap-3">
                      {caption ? <CopyCaption text={caption} /> : null}
                      {txt && url.get(txt.storage_path) ? <a href={url.get(txt.storage_path)} target="_blank" rel="noopener noreferrer" className="text-[12px] underline underline-offset-4 text-muted-foreground">文案檔</a> : null}
                    </span>
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Section>

      {refs.length ? (
        <Section title="客戶參考圖" aside={`${refs.length} 張`}>
          <ul className="m-0 p-0 list-none grid gap-2 grid-cols-3 sm:grid-cols-4 lg:grid-cols-6 px-5 md:px-0">
            {refs.map((f) => <li key={f.id} className="grid gap-1">{thumb(f, f.name, "aspect-square w-full rounded-[12px] border border-border")}{badge(f)}</li>)}
          </ul>
        </Section>
      ) : null}

      <Section title="全部檔案" aside="SHA-256 是檔案的指紋，跟原檔一樣才算核對過">
        <Panel>
          <ul className="m-0 p-0 list-none">
            {[...others, ...refs, ...fs.filter((f) => f.role === "post" || f.role === "caption")].map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 px-5 md:px-6 py-2.5 border-b border-border last:border-b-0 text-[13px]">
                <span className="min-w-0">
                  {url.get(f.storage_path) ? <a href={url.get(f.storage_path)} target="_blank" rel="noopener noreferrer" className="font-medium hover:underline underline-offset-4">{f.name}</a> : <span className="font-medium">{f.name}</span>}
                  <span className="text-muted-foreground">・{ROLE_LABEL[f.role]}・{formatBytes(Number(f.size_bytes))}・{f.sha256.slice(0, 12)}…</span>
                </span>
                {f.status === "verified" ? <span className="text-muted-foreground">已核對 {f.verified_at ? formatDateTime(f.verified_at) : ""}</span> : badge(f)}
              </li>
            ))}
          </ul>
        </Panel>
      </Section>
    </>
  );
}
