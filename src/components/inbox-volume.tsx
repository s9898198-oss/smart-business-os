import Link from "next/link";
import { Section, StatStrip } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import { periods, type InboxVolume } from "@/lib/inbox/volume";

const format = (n: number) => n.toLocaleString("zh-TW");
function value(n: number | null) {
  if (n === null) return "—";
  const label = `${format(n)} 則`;
  return n < 10_000 ? label : <span className="@max-[6rem]:text-[14px]">{label}</span>;
}

function share(n: number | null, total: number | null, complement = false) {
  if (n === null) return "讀取失敗";
  if (total === null) return "無法計算占比";
  if (!total) return "尚無來訊";
  // 一邊四捨五入，另一邊取餘數，避免顯示 100.1%。
  const tenths = complement ? 1000 - Math.round(1000 * (total - n) / total) : Math.round(1000 * n / total);
  const pct = tenths / 10;
  if (n > 0 && pct === 0) return "占不到 0.1%";
  if (n < total && pct === 100) return "占逾 99.9%";
  return `占 ${pct}%`;
}

function comparison({ facebook, instagram, total }: InboxVolume) {
  if (facebook === null || instagram === null) return "無法加總";
  if (!total) return "尚無來訊";
  if (facebook === instagram) return "兩邊一樣多";
  const diff = Math.abs(facebook - instagram);
  const label = `${facebook > instagram ? "FB" : "IG"} 多 ${format(diff)} 則`;
  return diff < 10_000 ? label : <span className="@max-[6rem]:text-[11px]">{label}</span>;
}

type Props = {
  volume: InboxVolume;
  slug: string;
  canOrders: boolean;
  orderQuery?: Record<string, string>;
  /** 放在粉專訊息頁時帶目前的篩選與搜尋，切換期間不會被清掉 */
  inboxQuery?: Record<string, string>;
};

export function InboxVolumeSection({ volume, slug, canOrders, orderQuery, inboxQuery }: Props) {
  const base = `/app/${slug}`;
  const pathname = orderQuery ? `${base}/order` : inboxQuery ? `${base}/crm/inbox` : base;
  const query = orderQuery ?? inboxQuery;
  const { facebook, instagram, total } = volume;
  const picker = (
    <span role="group" aria-label="訊息統計期間" className="inline-flex items-center bg-muted rounded-full p-0.5">
      {periods.map(([key, label]) => (
        <Link key={key} href={{ pathname, query: { ...query, period: key } }}
          replace scroll={false} prefetch={false} aria-current={volume.period === key ? "page" : undefined}
          className={cn("focus-ring inline-flex items-center justify-center whitespace-nowrap rounded-full h-8 px-2.5 md:px-3.5 state-transition",
            volume.period === key ? "bg-foreground text-on-foreground font-medium" : "text-subtle-foreground hover:bg-hover")}>
          {label}
        </Link>
      ))}
    </span>
  );
  return (
    <Section title="訊息統計" aside={picker} className="[&_dt]:text-subtle-foreground [&_dd+span]:text-subtle-foreground">
      <StatStrip stats={[
        { label: "FB 訊息", value: value(facebook), note: share(facebook, total) },
        { label: "IG 訊息", value: value(instagram), note: share(instagram, total, true) },
        { label: "訊息總數", value: value(total), note: comparison(volume) },
      ]} />
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 px-5 md:px-0 text-[12px] text-subtle-foreground">
        <span>{total === null ? "部分統計讀取失敗，請重新整理。" : "只計入已同步的客人來訊"}</span>
        <span className="flex gap-3">
          {canOrders ? <Link href={`${base}/order?todo=unpaid`} className="focus-ring hover:underline">待收款</Link> : null}
          <Link href={`${base}/crm/inbox?f=waiting`} className="focus-ring hover:underline">待回覆</Link>
          <Link href={`${base}/crm?todo=followup${orderQuery ? "&from=order" : ""}`} className="focus-ring hover:underline">待追蹤</Link>
        </span>
      </div>
    </Section>
  );
}
