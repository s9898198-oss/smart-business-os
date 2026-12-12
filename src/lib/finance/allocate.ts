/**
 * 多案共用的公司費用，按「當月服務天數」攤到各案件（跟均祐企業 allocate.py 同一套）。
 *   * 服務期＝服務開始日（空白＝準備到期日）到服務到期日，頭尾都算
 *   * 還沒有服務期的案件，暫用「簽約隔天到準備到期日」，標成暫定
 *   * 當月沒有任何服務中的案件 → 留在公司費用，不攤
 *   * 最大餘數法：各案加起來一定等於總額，一分不差
 * 全部用整數（分）計算。
 */
export type AllocCase = { id: string; signed_on: string | null; due_on: string | null; service_start_on: string | null; service_end_on: string | null };
export type AllocExpense = { id: string; amount: number; paid_on: string };
export type AllocRow = { expenseId: string; orderId: string; month: string; days: number; totalDays: number; amount: number; provisional: boolean };

const DAY = 86400_000;
const d = (s: string) => Date.UTC(+s.slice(0, 4), +s.slice(5, 7) - 1, +s.slice(8, 10));

export function serviceWindow(c: AllocCase): { start: string; end: string; provisional: boolean } | null {
  const start = c.service_start_on ?? c.due_on;
  if (start && c.service_end_on) return { start, end: c.service_end_on, provisional: false };
  if (c.signed_on && c.due_on) return { start: new Date(d(c.signed_on) + DAY).toISOString().slice(0, 10), end: c.due_on, provisional: true };
  return null;
}

export function daysInMonth(start: string, end: string, month: string): number {
  const first = d(`${month}-01`);
  const last = Date.UTC(+month.slice(0, 4), +month.slice(5, 7), 0);
  const lo = Math.max(d(start), first), hi = Math.min(d(end), last);
  return lo <= hi ? Math.round((hi - lo) / DAY) + 1 : 0;
}

/** 最大餘數法：依權重拆，加總一定等於 total */
export function split(total: number, weights: number[]): number[] {
  const s = weights.reduce((a, b) => a + b, 0);
  if (s <= 0) return weights.map(() => 0);
  const raw = weights.map((w) => total * w);
  const base = raw.map((r) => Math.floor(r / s));
  let rest = total - base.reduce((a, b) => a + b, 0);
  const order = weights.map((_, i) => i).sort((a, b) => (raw[b] % s) - (raw[a] % s) || a - b);
  for (let i = 0; rest > 0; i++, rest--) base[order[i % order.length]] += 1;
  return base;
}

export function allocateShared(expenses: AllocExpense[], cases: AllocCase[]): { rows: AllocRow[]; unallocated: (AllocExpense & { reason: string })[] } {
  const rows: AllocRow[] = [], unallocated: (AllocExpense & { reason: string })[] = [];
  const wins = cases.map((c) => ({ c, w: serviceWindow(c) })).filter((x) => x.w);
  for (const e of expenses) {
    const month = e.paid_on.slice(0, 7);
    const parts = wins.map(({ c, w }) => ({ c, w: w!, days: daysInMonth(w!.start, w!.end, month) })).filter((p) => p.days > 0);
    const total = parts.reduce((a, p) => a + p.days, 0);
    if (!total) { unallocated.push({ ...e, reason: `${month} 當月沒有服務中的案件` }); continue; }
    split(e.amount, parts.map((p) => p.days)).forEach((amount, i) => rows.push({
      expenseId: e.id, orderId: parts[i].c.id, month, days: parts[i].days, totalDays: total, amount, provisional: parts[i].w.provisional,
    }));
  }
  return { rows, unallocated };
}

/** 訂閱下一次扣款日（從 from 那天起算，含當天）；扣款日大於當月天數時用月底 */
export function nextCharge(chargeDay: number | null, cycle: "monthly" | "yearly", startedOn: string | null, from: string): string | null {
  if (!chargeDay) return null;
  const y = +from.slice(0, 4), m = +from.slice(5, 7);
  const at = (yy: number, mm: number) => { const last = new Date(Date.UTC(yy, mm, 0)).getUTCDate(); return new Date(Date.UTC(yy, mm - 1, Math.min(chargeDay, last))).toISOString().slice(0, 10); };
  if (cycle === "yearly") {
    const mm = startedOn ? +startedOn.slice(5, 7) : m;
    const thisYear = at(y, mm);
    return thisYear >= from ? thisYear : at(y + 1, mm);
  }
  const thisMonth = at(y, m);
  return thisMonth >= from ? thisMonth : at(m === 12 ? y + 1 : y, m === 12 ? 1 : m + 1);
}
