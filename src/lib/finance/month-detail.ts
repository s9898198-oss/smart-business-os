import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 一個月的經營數字明細（業主 12/13：「點進去看細項，看你怎麼算的」）。
 * 條件跟資料庫 monthly_pnl 完全一樣，明細加起來就是今日總覽上的數字：
 * - 營業額：這個月「確認入帳」的收款（依確認時間，台北時區）
 * - 成本：這個月記在案件上的花費（作廢不算）
 * - 公司成本：這個月已付的公司費用（儲值、預計扣款、作廢不算）
 * - 案件：這個月簽約的案件（取消不算；沒有簽約日就看建立日）
 * - 毛利＝營業額－成本；利潤＝毛利－公司成本
 * 用登入者的連線讀，RLS 照樣擋（看不到營收的角色讀到的是空的）。
 */

export function shiftMonth(month: string, n: number) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7);
}
export function monthBounds(month: string) {
  const next = shiftMonth(month, 1);
  return { from: `${month}-01`, to: `${next}-01`, fromTs: `${month}-01T00:00:00+08:00`, toTs: `${next}-01T00:00:00+08:00` };
}
export function taipeiDay(iso: string) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date(iso));
}

export type CaseRef = { id: string; title: string; customer: string };
export type MonthDetail = {
  income: { id: string; on: string; amount: number; kind: string; method: string; note: string; order: CaseRef | null }[];
  cost: { id: string; on: string; amount: number; category: string; note: string; order: CaseRef | null }[];
  company: { id: string; on: string; amount: number; kind: string; vendor: string; note: string; allocation: string; order: CaseRef | null }[];
  orders: { id: string; on: string; total: number; paidTotal: number; status: string; order: CaseRef }[];
  totals: { income: number; cost: number; gross: number; company: number; profit: number; orders: number };
};

type OrderRow = { id: string; code: string; title: string; customers: { name: string } | { name: string }[] | null };
const ref = (o: OrderRow): CaseRef => {
  const c = Array.isArray(o.customers) ? o.customers[0] : o.customers;
  return { id: o.id, title: o.title || o.code, customer: c?.name ?? "" };
};
const sum = (xs: { amount: number }[]) => xs.reduce((a, x) => a + Number(x.amount), 0);

export async function loadMonthDetail(db: SupabaseClient, tenantId: string, month: string): Promise<MonthDetail> {
  const b = monthBounds(month);
  const [pay, cst, cmp, ord] = await Promise.all([
    db.from("payments").select("id, amount, kind, method, note, confirmed_at, order_id")
      .eq("tenant_id", tenantId).eq("status", "confirmed").gte("confirmed_at", b.fromTs).lt("confirmed_at", b.toTs)
      .order("confirmed_at").limit(2000),
    db.from("order_costs").select("id, amount, category, note, spent_on, order_id")
      .eq("tenant_id", tenantId).eq("status", "active").gte("spent_on", b.from).lt("spent_on", b.to)
      .order("spent_on").limit(2000),
    db.from("company_expenses").select("id, amount, kind, vendor, note, paid_on, allocation, order_id")
      .eq("tenant_id", tenantId).eq("status", "paid").neq("kind", "topup").gte("paid_on", b.from).lt("paid_on", b.to)
      .order("paid_on").limit(2000),
    db.from("orders").select("id, code, title, total, paid_total, status, signed_on, created_at, customers!orders_tenant_id_customer_id_fkey(name)")
      .eq("tenant_id", tenantId).neq("status", "cancelled")
      .or(`and(signed_on.gte.${b.from},signed_on.lt.${b.to}),and(signed_on.is.null,created_at.gte.${b.fromTs},created_at.lt.${b.toTs})`)
      .order("signed_on", { nullsFirst: false }).limit(2000),
  ]);
  for (const r of [pay, cst, cmp, ord]) if (r.error) throw new Error(r.error.message);

  // 收款、成本、公司費用掛的案件（可能是別的月份簽的），一次讀名字
  const signed = (ord.data ?? []) as (OrderRow & { total: number; paid_total: number; status: string; signed_on: string | null; created_at: string })[];
  const known = new Map(signed.map((o) => [o.id, ref(o)]));
  const need = [...new Set([...(pay.data ?? []), ...(cst.data ?? []), ...(cmp.data ?? [])].map((x) => x.order_id as string | null).filter((x): x is string => !!x && !known.has(x)))];
  if (need.length) {
    const { data, error } = await db.from("orders").select("id, code, title, customers!orders_tenant_id_customer_id_fkey(name)").eq("tenant_id", tenantId).in("id", need);
    if (error) throw new Error(error.message);
    for (const o of (data ?? []) as OrderRow[]) known.set(o.id, ref(o));
  }
  const caseOf = (id: string | null) => (id ? known.get(id) ?? null : null);

  const income = (pay.data ?? []).map((p) => ({ id: p.id, on: taipeiDay(p.confirmed_at as string), amount: Number(p.amount), kind: p.kind, method: p.method, note: p.note ?? "", order: caseOf(p.order_id) }));
  const cost = (cst.data ?? []).map((c) => ({ id: c.id, on: c.spent_on as string, amount: Number(c.amount), category: c.category, note: c.note ?? "", order: caseOf(c.order_id) }));
  const company = (cmp.data ?? []).map((x) => ({ id: x.id, on: x.paid_on as string, amount: Number(x.amount), kind: x.kind, vendor: x.vendor ?? "", note: x.note ?? "", allocation: x.allocation, order: caseOf(x.order_id) }));
  const orders = signed
    .map((o) => ({ id: o.id, on: o.signed_on ?? taipeiDay(o.created_at), total: Number(o.total), paidTotal: Number(o.paid_total), status: o.status, order: ref(o) }))
    .sort((a, b) => a.on.localeCompare(b.on));

  const t = { income: sum(income), cost: sum(cost), company: sum(company) };
  return { income, cost, company, orders, totals: { ...t, gross: t.income - t.cost, profit: t.income - t.cost - t.company, orders: orders.length } };
}

/** 依簽約月份數案件（報價與案件頁「每月案件」）：從最早有案件的月份到這個月，最多 12 個月，新的在前 */
export function casesByMonth(orders: { status: string; signed_on: string | null; created_at: string; total: number }[], thisMonth: string, max = 12) {
  const by = new Map<string, { count: number; total: number }>();
  for (const o of orders) {
    if (o.status === "cancelled") continue;
    const m = (o.signed_on ?? taipeiDay(o.created_at)).slice(0, 7);
    const v = by.get(m) ?? { count: 0, total: 0 };
    v.count += 1; v.total += Number(o.total);
    by.set(m, v);
  }
  const first = [...by.keys()].sort()[0] ?? thisMonth;
  const out: { month: string; count: number; total: number }[] = [];
  for (let m = thisMonth; out.length < max && m >= first; m = shiftMonth(m, -1)) out.push({ month: m, ...(by.get(m) ?? { count: 0, total: 0 }) });
  return out;
}
