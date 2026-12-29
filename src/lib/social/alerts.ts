/**
 * 社群排程對照案件的提醒（業主 2026-12-12：排超過服務期是失誤，要有提醒才能重排）
 *   1. 排到服務期結束日之後的貼文
 *   2. 到服務期結束日前，排定＋已發布的篇數少於約定數量
 *   3. 發布失敗（整篇或部分帳號）
 * 一篇貼文投多個帳號只算一篇；失敗、草稿不算進「已排」。
 *
 * 篇數算法跟資料庫的 refresh_order_delivery（交付進度）是同一套，兩邊要一起改（tests/social-missing.test.ts 會逐一比對）：
 *   - 平台確認過發布成功 → 算已發布，之後平台上找不到（例：客人自己刪文）也照算
 *   - 還沒發布、平台上找不到 → 待核對，不算已排
 */
export type AlertPost = { id: string; scheduled_at: string | null; status: string; missing_since?: string | null; targets?: { result: string }[] };   // targets 只放這個案件帳號的結果
export type AlertCase = { id: string; service_end_on: string | null; due_on: string | null; target: number | null };
export type CaseAlert = {
  beyond: number;          // 排到服務期之後
  planned: number;         // 服務期結束前已排＋已發布（含其他方式交付的圖文）
  published: number;       // 服務期結束前已發布（含其他方式交付的圖文）
  missing: number;         // 還沒發布、平台上找不到（待核對，不算已排）
  failed: number;          // 失敗或部分失敗
  shortfall: number;       // 還差幾篇
  lastAt: string | null;   // 最後一篇排到哪天（台灣日期）
};

export const taipeiDay = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 10);

/** 沒帶逐帳號結果時，從整篇狀態推回去 */
const resultsOf = (p: AlertPost): string[] => p.targets?.length ? p.targets.map((t) => t.result)
  : p.status === "published" ? ["success"] : p.status === "failed" ? ["failed"] : p.status === "partial" ? ["unknown", "failed"] : ["pending"];

/** 一篇貼文算哪一種：done 已發布、planned 已排、missing 待核對（平台上找不到）、null 不算 */
export function postState(p: AlertPost): "done" | "planned" | "missing" | null {
  const results = resultsOf(p);
  if (results.includes("success")) return "done";
  if (p.status === "draft" || p.status === "failed" || results.every((r) => r === "failed")) return null;
  return p.missing_since ? "missing" : "planned";
}

/** items：用其他方式交付的圖文（逐件紀錄），跟交付進度一樣加進去 */
export function caseAlert(c: AlertCase, posts: AlertPost[], items: { planned: number; done: number } = { planned: 0, done: 0 }): CaseAlert {
  const uniq = [...new Map(posts.map((p) => [p.id, p])).values()];
  const end = c.service_end_on;
  const within = (p: AlertPost) => !end || taipeiDay(p.scheduled_at!) <= end;
  const dated = uniq.filter((p) => p.scheduled_at).map((p) => ({ p, state: postState(p) }));
  const live = dated.filter((x) => x.state === "done" || x.state === "planned");
  const beyond = live.filter((x) => !within(x.p)).length;
  const planned = live.filter((x) => within(x.p)).length + items.planned;
  const published = live.filter((x) => x.state === "done" && within(x.p)).length + items.done;
  const missing = dated.filter((x) => x.state === "missing" && within(x.p)).length;
  const failed = uniq.filter((p) => resultsOf(p).includes("failed")).length;
  const days = live.map((x) => taipeiDay(x.p.scheduled_at!)).sort();
  return { beyond, planned, published, missing, failed, shortfall: c.target ? Math.max(0, c.target - planned) : 0, lastAt: days.at(-1) ?? null };
}

/** 約定篇數：交付項目裡名稱含「圖文」「貼文」「影音」的最大目標數；都沒有就用最大的那一項 */
export function postTarget(ds: { label: string; target_qty: number }[]): number | null {
  if (!ds.length) return null;
  const hit = ds.filter((d) => /圖文|貼文|影音/.test(d.label));
  return Math.max(...(hit.length ? hit : ds).map((d) => d.target_qty)) || null;
}
