import { z } from "zod";
import type { SupabaseClient } from "@supabase/supabase-js";

/**
 * 均祐企業的案件與交付逐件紀錄 → BOS（scripts/migrate/export_cases.py 匯出的檔案）。
 * 規則：
 *   * 均祐企業的案件編號記在 orders.legacy_ref：已經匯過的案件一律不動（不蓋掉在 BOS 改過的內容）
 *   * 客戶用品牌名稱找同名客戶，沒有就新增
 *   * BOS 已經有「同一位客戶、同一天簽約」但不是匯入的案件 → 可能是手動建過，略過並列出來讓人確認
 *   * 到期日、提醒日、服務期由 BOS 自己算，再和均祐企業的數字比對，不一樣就標出來
 *   * 交付逐件紀錄：同一案件同一類同一標題只算一件，重複匯入不會多
 *   * 社群帳號對應：只補還沒對應的帳號，不改已經選好的
 */
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const caseRow = z.object({
  ref: z.string().min(1).max(100), brand: z.string().min(1).max(80), signed: day, mode: z.enum(["calendar", "business"]),
  holidays: z.array(day).max(120), work_days: z.number().int().min(1).max(365),
  due: day.nullable(), r7: day.nullable(), r3: day.nullable(), service_start: day.nullable(), service_end: day.nullable(),
  service_manual: z.boolean(), service_months: z.number().int().min(1).max(120).nullable(),
  amount_minor: z.number().int().min(0).max(100000000000).nullable(), title: z.string().min(1).max(80),
  deliverables: z.array(z.object({ label: z.string().min(1).max(30), qty: z.number().int().min(0).max(9999) })).max(10),
  done: z.boolean(), note: z.string().max(2000),
});
const itemRow = z.object({
  ref: z.string().min(1).max(100), case_ref: z.string().min(1).max(100), kind: z.enum(["post", "video", "other"]),
  title: z.string().min(1).max(200), made_on: day.nullable(), delivered_on: day.nullable(), note: z.string().max(500),
});
export const casesFile = z.object({
  kind: z.literal("junyo-cases"), version: z.literal(1),
  counts: z.object({ cases: z.number().int(), items: z.number().int() }).passthrough(),
  cases: z.array(caseRow).max(500),
  skipped: z.array(z.object({ ref: z.string(), brand: z.string().nullable(), why: z.string() })).max(500),
  items: z.array(itemRow).max(5000),
  account_links: z.array(z.object({ account: z.string().min(1).max(200), case_ref: z.string().min(1).max(100) })).max(500),
});
export type CasesFile = z.infer<typeof casesFile>;

export type CaseResult = {
  ref: string; brand: string; action: "create" | "exists" | "duplicate"; customer: "existing" | "new";
  orderId?: string; old: { due: string | null; r7: string | null; r3: string | null; service_end: string | null };
  bos?: { due: string | null; r7: string | null; r3: string | null; service_end: string | null };
  diffs: string[];
};
export type ImportResult = {
  cases: CaseResult[]; created: number; existed: number; duplicates: number; newCustomers: number;
  items: { added: number; existed: number; noCase: number }; links: { linked: number; already: number; notSynced: number };
  payments: number;   // 補記的全額收款筆數
};

const todayTaipei = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Taipei" }).format(new Date());
const must = <T,>(r: { data: T | null; error: { message: string } | null }): T => { if (r.error) throw new Error(r.error.message); return r.data as T; };

/** dryRun＝只預覽，不寫入任何東西 */
export async function importCases(admin: SupabaseClient, tenantId: string, userId: string, file: CasesFile, dryRun: boolean, opts: { recordPayments?: boolean } = {}): Promise<ImportResult> {
  const out: ImportResult = { cases: [], created: 0, existed: 0, duplicates: 0, newCustomers: 0, items: { added: 0, existed: 0, noCase: 0 }, links: { linked: 0, already: 0, notSynced: 0 }, payments: 0 };
  const today = todayTaipei();
  const existing = must(await admin.from("orders").select("id, legacy_ref, due_on, prep_r7_on, prep_r3_on, service_end_on").eq("tenant_id", tenantId).in("legacy_ref", file.cases.map((c) => c.ref))) as { id: string; legacy_ref: string; due_on: string | null; prep_r7_on: string | null; prep_r3_on: string | null; service_end_on: string | null }[];
  const byRef = new Map(existing.map((o) => [o.legacy_ref, o]));
  const orderOf = new Map<string, string>();

  for (const c of file.cases) {
    const old = { due: c.due, r7: c.r7, r3: c.r3, service_end: c.service_end };
    const have = byRef.get(c.ref);
    const { data: cust } = await admin.from("customers").select("id").eq("tenant_id", tenantId).eq("name", c.brand).eq("status", "active").order("created_at").limit(1).maybeSingle();
    const row: CaseResult = { ref: c.ref, brand: c.brand, action: "create", customer: cust ? "existing" : "new", old, diffs: [] };
    if (have) {
      row.action = "exists"; row.orderId = have.id; orderOf.set(c.ref, have.id);
      row.bos = { due: have.due_on, r7: have.prep_r7_on, r3: have.prep_r3_on, service_end: have.service_end_on };
      out.existed++;
    } else if (cust && ((await admin.from("orders").select("id", { count: "exact", head: true }).eq("tenant_id", tenantId).eq("customer_id", cust.id).eq("signed_on", c.signed).eq("legacy_ref", "")).count ?? 0) > 0) {
      row.action = "duplicate"; out.duplicates++;
    } else if (!dryRun) {
      let customerId = cust?.id as string | undefined;
      if (!customerId) {
        const nc = must(await admin.from("customers").insert({ tenant_id: tenantId, name: c.brand, source: "均祐企業搬遷", owner_id: userId }).select("id").single()) as { id: string };
        customerId = nc.id;
        out.newCustomers++;
      }
      const started = c.service_start && c.service_start <= today ? c.service_start : null;
      const o = must(await admin.from("orders").insert({
        tenant_id: tenantId, customer_id: customerId, title: c.title, list_total: c.amount_minor ?? 0, total: c.amount_minor ?? 0, source: "legacy", legacy_ref: c.ref,
        signed_on: c.signed, work_days: c.work_days, day_mode: c.mode, holidays: c.mode === "business" ? c.holidays : [], service_months: c.service_months,
        service_start_on: c.service_manual ? c.service_start : null, started_on: started, started_note: started ? "從均祐企業搬過來" : "",
        delivered_at: c.done ? new Date().toISOString() : null, note: c.note, created_by: userId,
      }).select("id, due_on, prep_r7_on, prep_r3_on, service_end_on").single()) as { id: string; due_on: string | null; prep_r7_on: string | null; prep_r3_on: string | null; service_end_on: string | null };
      must(await admin.from("order_items").insert({ tenant_id: tenantId, order_id: o.id, name: c.title, billing: "one_time", unit_amount: c.amount_minor ?? 0, line_total: c.amount_minor ?? 0, allocations: [], deliverables: c.deliverables, service_months: c.service_months }).select("id"));
      if (c.deliverables.length) must(await admin.from("order_deliverables").insert(c.deliverables.map((d, i) => ({ tenant_id: tenantId, order_id: o.id, label: d.label, target_qty: d.qty, sort_order: i + 1 }))).select("id"));
      row.orderId = o.id; orderOf.set(c.ref, o.id);
      row.bos = { due: o.due_on, r7: o.prep_r7_on, r3: o.prep_r3_on, service_end: o.service_end_on };
      out.created++;
    } else {
      out.created++;
      if (!cust) out.newCustomers++;
    }
    if (row.bos) {
      const label = { due: "準備到期", r7: "剩 7 天", r3: "剩 3 天", service_end: "服務到" } as const;
      for (const k of Object.keys(label) as (keyof typeof label)[]) if ((old[k] ?? null) !== (row.bos[k] ?? null)) row.diffs.push(`${label[k]}：均祐企業 ${old[k] ?? "—"}／BOS ${row.bos[k] ?? "—"}`);
    }
    out.cases.push(row);
  }

  // 交付逐件紀錄
  const orderIds = [...new Set(orderOf.values())];
  const have = orderIds.length ? must(await admin.from("delivery_items").select("order_id, kind, title, legacy_ref").eq("tenant_id", tenantId).in("order_id", orderIds)) as { order_id: string; kind: string; title: string; legacy_ref: string }[] : [];
  const key = (o: string, k: string, t: string) => `${o}|${k}|${t.trim().toLowerCase()}`;
  const seen = new Set(have.map((h) => key(h.order_id, h.kind, h.title)));
  const rows: Record<string, unknown>[] = [];
  for (const it of file.items) {
    const orderId = orderOf.get(it.case_ref);
    if (!orderId) { if (dryRun && file.cases.some((c) => c.ref === it.case_ref)) out.items.added++; else out.items.noCase++; continue; }
    const k = key(orderId, it.kind, it.title);
    if (seen.has(k)) { out.items.existed++; continue; }
    seen.add(k);
    rows.push({ tenant_id: tenantId, order_id: orderId, kind: it.kind, title: it.title, made_on: it.made_on, delivered_on: it.delivered_on, how: it.delivered_on ? "other" : "", note: it.note, legacy_ref: it.ref, created_by: userId });
  }
  if (!dryRun && rows.length) must(await admin.from("delivery_items").insert(rows).select("id"));
  out.items.added += rows.length;

  // 社群帳號對應到案件（只補還沒選的）
  for (const l of file.account_links) {
    const { data: acc } = await admin.from("social_accounts").select("id, order_id").eq("tenant_id", tenantId).eq("provider", "postforme").eq("external_id", l.account).maybeSingle();
    if (!acc) { out.links.notSynced++; continue; }
    if (acc.order_id) { out.links.already++; continue; }
    const orderId = orderOf.get(l.case_ref);
    if (!orderId) {
      // 預覽時案件還沒建：帳號已經同步進來、案件也會新增 → 算「會對應」
      if (dryRun && out.cases.some((c) => c.ref === l.case_ref && c.action === "create")) out.links.linked++; else out.links.notSynced++;
      continue;
    }
    if (!dryRun) must(await admin.from("social_accounts").update({ order_id: orderId }).eq("id", acc.id).select("id"));
    out.links.linked++;
  }
  // 均祐企業的規則：收了款才建案件（舊系統沒有收款明細）。勾選時，替還沒有任何收款紀錄的案件補一筆全額、已確認的收款，日期＝簽約日
  if (opts.recordPayments) {
    for (const c of file.cases) {
      if (!c.amount_minor) continue;
      const orderId = orderOf.get(c.ref);
      if (!orderId) { if (dryRun && out.cases.some((x) => x.ref === c.ref && x.action === "create")) out.payments++; continue; }
      const { count } = await admin.from("payments").select("id", { count: "exact", head: true }).eq("order_id", orderId);
      if (count) continue;
      out.payments++;
      if (dryRun) continue;
      const at = `${c.signed}T12:00:00+08:00`;
      const pay = must(await admin.from("payments").insert({ tenant_id: tenantId, order_id: orderId, kind: "full", method: "other", amount: c.amount_minor, paid_on: c.signed,
        note: "從均祐企業搬過來：均祐企業的規則是收了款才建案件", recorded_by: userId }).select("id").single()) as { id: string };
      must(await admin.from("payments").update({ status: "confirmed" }).eq("id", pay.id).select("id"));
      must(await admin.from("payments").update({ confirmed_at: at, confirmed_by: userId }).eq("id", pay.id).select("id"));
      must(await admin.from("orders").update({ paid_at: at }).eq("id", orderId).select("id"));
    }
  }
  return out;
}
