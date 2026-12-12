import Link from "next/link";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { moduleGate } from "@/lib/module-gate";
import { EmptyState, PageHeader, Panel, Section, StatStrip, Status, formatDate } from "@/components/ui/misc";
import { BUCKET } from "@/lib/works/files";
import { formatBytes } from "@/lib/works/roles";
import { WorksUpload } from "./works-upload";

export const metadata = { title: "作品檔案" };

type Batch = { id: string; brand: string; folder: string; account: string; made_at: string | null; order_id: string | null; created_at: string; orders: { title: string; code: string; customers: { name: string } | { name: string }[] | null } | null };
type FileRow = { batch_id: string; role: string; seq: number | null; size_bytes: number; status: string; thumb_path: string | null };

/** 作品檔案：社群圖文工作室做好的圖、文案、企劃與客戶參考圖，放在有權限保護的雲端 */
export default async function WorksPage({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<{ order?: string }> }) {
  const { slug } = await params;
  const sp = await searchParams;
  const gate = await moduleGate(slug, "social");
  const base = `/app/${slug}/social/works`;
  const header = (
    <div className="px-5 md:px-0">
      <PageHeader eyebrow={<Link href={`/app/${slug}/social`} className="hover:underline underline-offset-4">社群行銷</Link>} title="作品檔案"
        description="工作室做好的貼文圖、文案、企劃和客戶參考圖。放在有權限保護的雲端，只有能用社群行銷的人看得到；每個檔案都核對過跟原檔一模一樣。" />
    </div>
  );
  if (!gate.ok) return (<>{header}<Panel><EmptyState title={gate.title} body={gate.body} /></Panel></>);
  const { ctx } = gate;
  const t = ctx.tenant.id;
  const supabase = await createClient();
  let q = supabase.from("work_batches").select("id, brand, folder, account, made_at, order_id, created_at, orders(title, code, customers!orders_tenant_id_customer_id_fkey(name))")
    .eq("tenant_id", t).order("made_at", { ascending: false, nullsFirst: false }).order("created_at", { ascending: false }).limit(200);
  const orderFilter = /^[0-9a-f-]{36}$/.test(sp.order ?? "") ? sp.order! : "";
  if (orderFilter) q = q.eq("order_id", orderFilter);
  const { data: batches } = await q;
  const list = (batches ?? []) as unknown as Batch[];
  const { data: files } = list.length
    ? await supabase.from("work_files").select("batch_id, role, seq, size_bytes, status, thumb_path").eq("tenant_id", t).in("batch_id", list.map((b) => b.id)).limit(20000)
    : { data: [] };
  const fs = (files ?? []) as FileRow[];
  // 每批前 4 張貼文縮圖（短效連結，一小時）
  const covers = new Map<string, string[]>();
  for (const b of list) covers.set(b.id, fs.filter((f) => f.batch_id === b.id && f.role === "post" && f.thumb_path).sort((a, c) => (a.seq ?? 0) - (c.seq ?? 0)).slice(0, 4).map((f) => f.thumb_path!));
  const paths = [...covers.values()].flat();
  const signed = paths.length ? (await createAdminClient().storage.from(BUCKET).createSignedUrls(paths, 3600)).data ?? [] : [];
  const url = new Map<string, string>(signed.filter((s) => s.signedUrl && s.path).map((s) => [s.path!, s.signedUrl as string]));
  const used = fs.reduce((a, f) => a + Number(f.size_bytes), 0);
  const orderName = (b: Batch) => { const c = Array.isArray(b.orders?.customers) ? b.orders?.customers[0] : b.orders?.customers; return b.orders ? `${c?.name ?? ""}・${b.orders.title || b.orders.code}` : ""; };

  return (
    <>
      {header}
      <StatStrip stats={[
        { label: "作品", value: `${list.length} 批` },
        { label: "貼文圖", value: fs.filter((f) => f.role === "post").length },
        { label: "雲端已用", value: formatBytes(used), note: "Supabase 免費額度 1 GB" },
      ]} />

      <Section title="作品" aside={orderFilter ? <Link href={base} className="underline underline-offset-4">看全部</Link> : "新的在上面"}>
        <Panel>
          {!list.length ? <EmptyState title={orderFilter ? "這個案件還沒有作品" : "還沒有作品"} body="在下方選工作室的「作品」資料夾上傳；已經傳過的不會重複。" /> : (
            <ul className="m-0 p-0 list-none">
              {list.map((b) => {
                const mine = fs.filter((f) => f.batch_id === b.id);
                const bad = mine.filter((f) => f.status !== "verified").length;
                return (
                  <li key={b.id} className="border-b border-border last:border-b-0">
                    <Link href={`${base}/${b.id}`} className="grid gap-3 px-5 md:px-6 py-4 hover:bg-hover md:grid-cols-[auto_minmax(0,1fr)_auto] md:items-center">
                      <span className="flex gap-1.5">
                        {(covers.get(b.id) ?? []).map((p) => url.get(p)
                          // eslint-disable-next-line @next/next/no-img-element
                          ? <img key={p} src={url.get(p)} alt="" loading="lazy" className="size-14 rounded-[8px] object-cover bg-muted border border-border" />
                          : <span key={p} className="size-14 rounded-[8px] bg-muted border border-border" />)}
                        {!(covers.get(b.id) ?? []).length ? <span className="size-14 rounded-[8px] bg-muted border border-border grid place-items-center text-[11px] text-muted-foreground">沒有圖</span> : null}
                      </span>
                      <span className="flex flex-col gap-0.5 min-w-0">
                        <span className="font-medium truncate">{b.brand || b.account || "（沒有品牌）"}</span>
                        <span className="text-[13px] text-muted-foreground">{b.made_at ? `${formatDate(b.made_at.slice(0, 10))} 製作` : b.folder}・貼文 {mine.filter((f) => f.role === "post").length}{mine.some((f) => f.role === "reference") ? `・參考圖 ${mine.filter((f) => f.role === "reference").length}` : ""}</span>
                      </span>
                      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 md:justify-end text-[13px]">
                        {b.order_id ? <span className="text-muted-foreground">{orderName(b)}</span> : <Status kind="warn">還沒掛案件</Status>}
                        {bad ? <Status kind="danger">{bad} 個檔案沒對上</Status> : <Status kind="ok">已核對</Status>}
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      </Section>

      <Section title="上傳作品資料夾" aside="檔案直接傳到雲端，不經過 BOS 伺服器">
        <Panel className="px-5 md:px-6 py-4 grid gap-3 text-[14px] text-muted-foreground">
          <p className="m-0">選工作室的「作品」資料夾（整個、某個品牌、或某一批都可以）。會先在這台電腦算出每個檔案的指紋（SHA-256）給你預覽，確認後才上傳；上傳後伺服器會讀回來再算一次，一模一樣才算完成。已經傳過的不會重複，中斷了再選一次就會接著傳。原本的資料夾不會被改動。</p>
          <WorksUpload slug={slug} />
        </Panel>
      </Section>
    </>
  );
}
