import type { SupabaseClient } from "@supabase/supabase-js";
import { caseAlert, postTarget, taipeiDay, type CaseAlert } from "./alerts";

/**
 * 案件追蹤裡的社群發布狀況（業主 2026-12-12：「案件追蹤裡面要有我的社群發布狀況」）。
 * 資料就是社群排程同步回來的那一份，這裡只讀、只整理，不會建立或重排貼文。
 * 用登入者的連線讀：沒開社群行銷或沒有權限時 RLS 讀不到，自然是空的。
 */
export type CaseTarget = { account_id: string; result: string; error: string; platform_url: string; last_synced_at?: string | null; social_post_retries?: { id: string; created_at: string }[] };
export type CasePost = { id: string; provider: string; caption: string; scheduled_at: string | null; status: string; missing_since: string | null; targets: CaseTarget[]; overdue?: boolean };
export type CaseAccount = { id: string; username: string; platform: string; provider: string; order_id: string | null };
export type CaseOrder = { id: string; service_end_on: string | null; due_on: string | null; deliverables: { label: string; target_qty: number }[] };
export type CaseSocial = {
  accounts: CaseAccount[];
  posts: CasePost[];               // 一篇一列（一篇投多個帳號只算一篇），只帶這個案件帳號的投放結果
  alert: CaseAlert;
  target: number | null;
  upcoming: CasePost[];            // 還沒發、時間還沒到的，最早的在前
  past: CasePost[];                // 其他的（已發布、失敗、過期沒發的），最新的在前
  next: CasePost | null;
  lastPublished: CasePost | null;
};

type RawPost = Omit<CasePost, "targets" | "overdue">;
type ItemRow = { order_id: string; delivered_on: string | null };
type TargetRow = CaseTarget & { social_posts: RawPost | RawPost[] | null };

const PAGE = 1000;
const WAITING = new Set(["scheduled", "processing"]);
const at = (p: CasePost) => (p.scheduled_at ? Date.parse(p.scheduled_at) : 0);

/** 把投放結果整理成每個案件的貼文清單與提醒（純函式，方便測試） */
export function buildCaseSocial(order: CaseOrder, accounts: CaseAccount[], rows: TargetRow[], now: Date = new Date(), items: ItemRow[] = []): CaseSocial {
  const mine = new Set(accounts.map((a) => a.id));
  const byPost = new Map<string, CasePost>();
  for (const r of rows) {
    if (!mine.has(r.account_id)) continue;
    const p = Array.isArray(r.social_posts) ? r.social_posts[0] : r.social_posts;
    if (!p) continue;
    const cur = byPost.get(p.id) ?? { ...p, targets: [] };
    cur.targets.push({ account_id: r.account_id, result: r.result, error: r.error, platform_url: r.platform_url,
      last_synced_at: r.last_synced_at, social_post_retries: r.social_post_retries });
    byPost.set(p.id, cur);
  }
  const t = now.getTime();
  const posts = [...byPost.values()].sort((a, b) => at(a) - at(b));
  // 時間過了一小時還是「已排程／發布中」：平台還沒回報結果（或同步暫停了），要去看一下
  for (const p of posts) p.overdue = WAITING.has(p.status) && !p.missing_since && !!p.scheduled_at && at(p) < t - 3600_000;
  const target = postTarget(order.deliverables);
  const handed = items.filter((i) => i.order_id === order.id && i.delivered_on && (!order.service_end_on || i.delivered_on <= order.service_end_on));
  const alert = caseAlert({ id: order.id, service_end_on: order.service_end_on, due_on: order.due_on, target }, posts, {
    planned: handed.length, done: handed.filter((i) => i.delivered_on! <= taipeiDay(now.toISOString())).length,
  });
  const isUpcoming = (p: CasePost) => WAITING.has(p.status) && !p.missing_since && !!p.scheduled_at && at(p) >= t;
  const upcoming = posts.filter(isUpcoming);
  const past = posts.filter((p) => !isUpcoming(p)).reverse();
  return { accounts, posts, alert, target, upcoming, past, next: upcoming[0] ?? null, lastPublished: past.find((p) => p.status === "published") ?? null };
}

/** 讀這些案件綁定帳號的貼文；沒有綁帳號的案件不會出現在結果裡 */
export async function loadCaseSocial(supabase: SupabaseClient, tenantId: string, orders: CaseOrder[], now: Date = new Date()): Promise<Map<string, CaseSocial>> {
  const out = new Map<string, CaseSocial>();
  if (!orders.length) return out;
  const wanted = new Set(orders.map((o) => o.id));
  const { data: accs } = await supabase.from("social_accounts").select("id, username, platform, provider, order_id").eq("tenant_id", tenantId).not("order_id", "is", null).order("username");
  const accounts = ((accs ?? []) as CaseAccount[]).filter((a) => a.order_id && wanted.has(a.order_id));
  if (!accounts.length) return out;
  const rows: TargetRow[] = [];
  const ids = accounts.map((a) => a.id);
  // 資料庫一次最多回 1000 列，要分頁讀完；中途讀不到就停下來，不拿半套資料算篇數
  for (let i = 0; i < ids.length; i += 100) for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("social_post_targets")
      .select("account_id, result, error, platform_url, last_synced_at, social_post_retries(id, created_at), social_posts(id, provider, caption, scheduled_at, status, missing_since)")
      .eq("tenant_id", tenantId).in("account_id", ids.slice(i, i + 100)).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`讀取社群發布狀況失敗：${error.message}`);
    rows.push(...((data ?? []) as unknown as TargetRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  const items: ItemRow[] = [];
  const caseIds = [...new Set(accounts.map((a) => a.order_id!))];
  for (let i = 0; i < caseIds.length; i += 100) for (let from = 0; ; from += PAGE) {
    const { data, error } = await supabase.from("delivery_items").select("order_id, delivered_on")
      .eq("tenant_id", tenantId).eq("kind", "post").not("delivered_on", "is", null).in("order_id", caseIds.slice(i, i + 100)).order("id").range(from, from + PAGE - 1);
    if (error) throw new Error(`讀取交付紀錄失敗：${error.message}`);
    items.push(...((data ?? []) as ItemRow[]));
    if ((data ?? []).length < PAGE) break;
  }
  for (const o of orders) {
    const own = accounts.filter((a) => a.order_id === o.id);
    if (own.length) out.set(o.id, buildCaseSocial(o, own, rows, now, items));
  }
  return out;
}
