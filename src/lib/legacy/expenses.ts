import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 均祐企業的公司費用與訂閱 → BOS（scripts/migrate/export_expenses.py 匯出的檔案）。
 *   * 均祐企業的編號記在 legacy_ref：已經匯過的不動
 *   * 明細加總必須等於總額，對不起來的那筆不匯，列出來
 *   * 歸某案件的支出：用案件的搬遷編號找 BOS 案件；找不到就先歸公司，備註寫明
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const expensesFile = z.object({
  kind: z.literal("junyo-expenses"), version: z.literal(1),
  counts: z.object({ subscriptions: z.number().int(), payments: z.number().int(), paid_amount: z.number().int() }).passthrough(),
  subscriptions: z.array(z.object({
    ref: z.string().min(1).max(100), name: z.string().min(1).max(60), vendor: z.string().max(60), amount: z.number().int().positive().nullable(),
    cycle: z.enum(["monthly", "yearly"]), charge_day: z.number().int().min(1).max(31).nullable(), started_on: day.nullable(),
    status: z.enum(["active", "paused"]), assumed: z.boolean(), note: z.string().max(500),
  })).max(200),
  payments: z.array(z.object({
    ref: z.string().min(1).max(100), kind: z.enum(["ad", "subscription", "topup", "other"]), vendor: z.string().max(60), paid_on: day.nullable(),
    amount: z.number().int().positive().max(100000000000), status: z.enum(["paid", "expected"]), allocation: z.enum(["company", "case", "shared"]),
    case_ref: z.string().max(100).nullable(), subscription_ref: z.string().max(100).nullable(), assumed: z.boolean(), note: z.string().max(500),
    items: z.array(z.object({ label: z.string().min(1).max(40), amount: z.number().int().min(0), note: z.string().max(200) })).max(20),
  })).max(5000),
});
export type ExpensesFile = z.infer<typeof expensesFile>;
export type ExpensesResult = {
  subscriptions: { added: number; existed: number }; payments: { added: number; existed: number; bad: string[]; noDate: number; caseMissing: number };
  bos: { paidAmount: number } | null;
};

const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };

export async function importExpenses(admin: SupabaseClient, tenantId: string, userId: string, file: ExpensesFile, dryRun: boolean): Promise<ExpensesResult> {
  const out: ExpensesResult = { subscriptions: { added: 0, existed: 0 }, payments: { added: 0, existed: 0, bad: [], noDate: 0, caseMissing: 0 }, bos: null };
  const haveSubs = must(await admin.from("company_subscriptions").select("id, legacy_ref").eq("tenant_id", tenantId).neq("legacy_ref", "")) as { id: string; legacy_ref: string }[];
  const subId = new Map(haveSubs.map((s) => [s.legacy_ref, s.id]));
  for (const s of file.subscriptions) {
    if (subId.has(s.ref)) { out.subscriptions.existed++; continue; }
    out.subscriptions.added++;
    if (dryRun) continue;
    const row = must(await admin.from("company_subscriptions").insert({
      tenant_id: tenantId, name: s.name, vendor: s.vendor, amount: s.amount, cycle: s.cycle, charge_day: s.charge_day, started_on: s.started_on,
      status: s.status, assumed: s.assumed, note: s.note, legacy_ref: s.ref, created_by: userId,
    }).select("id").single()) as { id: string };
    subId.set(s.ref, row.id);
  }

  const havePays = new Set((must(await admin.from("company_expenses").select("legacy_ref").eq("tenant_id", tenantId).neq("legacy_ref", "")) as { legacy_ref: string }[]).map((p) => p.legacy_ref));
  const caseRefs = [...new Set(file.payments.map((p) => p.case_ref).filter((x): x is string => !!x))];
  const orders = caseRefs.length ? must(await admin.from("orders").select("id, legacy_ref").eq("tenant_id", tenantId).in("legacy_ref", caseRefs)) as { id: string; legacy_ref: string }[] : [];
  const orderOf = new Map(orders.map((o) => [o.legacy_ref, o.id]));
  for (const p of file.payments) {
    if (havePays.has(p.ref)) { out.payments.existed++; continue; }
    if (!p.paid_on) { out.payments.noDate++; continue; }
    if (p.items.length && p.items.reduce((a, i) => a + i.amount, 0) !== p.amount) { out.payments.bad.push(`${p.vendor || p.kind} ${p.paid_on}`); continue; }
    let allocation = p.allocation, orderId: string | null = null, note = p.note;
    if (allocation === "case") {
      orderId = (p.case_ref && orderOf.get(p.case_ref)) || null;
      if (!orderId) { allocation = "company"; note = `${note ? `${note}；` : ""}原本歸某一案，但案件還沒搬過來`.slice(0, 500); out.payments.caseMissing++; }
    }
    out.payments.added++;
    if (dryRun) continue;
    const e = must(await admin.from("company_expenses").insert({
      tenant_id: tenantId, kind: p.kind, vendor: p.vendor, paid_on: p.paid_on, amount: p.amount, status: p.status, allocation, order_id: orderId,
      subscription_id: (p.subscription_ref && subId.get(p.subscription_ref)) || null, assumed: p.assumed, note, legacy_ref: p.ref, recorded_by: userId,
    }).select("id").single()) as { id: string };
    if (p.items.length) must(await admin.from("company_expense_items").insert(p.items.map((i, n) => ({ tenant_id: tenantId, expense_id: e.id, label: i.label, amount: i.amount, note: i.note, sort_order: n + 1 }))).select("id"));
  }
  if (!dryRun) {
    const rows = must(await admin.from("company_expenses").select("amount").eq("tenant_id", tenantId).neq("legacy_ref", "").eq("status", "paid").neq("kind", "topup")) as { amount: number }[];
    out.bos = { paidAmount: rows.reduce((a, r) => a + Number(r.amount), 0) };
  }
  return out;
}
