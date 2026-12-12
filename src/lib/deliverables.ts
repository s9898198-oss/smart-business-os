/** 交付內容：「短影音 30、圖文 30」或每行一項 ⇄ [{label, qty}] */
export type DeliverableSpec = { label: string; qty: number };

export function parseDeliverables(raw: string): DeliverableSpec[] | null {
  const parts = raw.split(/[\n,，、]/).map((s) => s.trim()).filter(Boolean);
  const out: DeliverableSpec[] = [];
  for (const p of parts) {
    const m = p.match(/^(.+?)\s*[x×*]?\s*(\d{1,4})\s*(支|篇|則|張|個|次|份)?$/);
    if (!m) return null;
    out.push({ label: m[1].trim().slice(0, 30), qty: Number(m[2]) });
  }
  return out.slice(0, 20);
}

export function formatDeliverables(list: DeliverableSpec[] | null | undefined): string {
  return (list ?? []).map((d) => `${d.label} ${d.qty}`).join("、");
}
