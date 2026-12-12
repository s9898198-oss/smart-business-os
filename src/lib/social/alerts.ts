/**
 * 社群排程對照案件的提醒（業主 2026-12-12：排超過服務期是失誤，要有提醒才能重排）
 *   1. 排到服務期結束日之後的貼文
 *   2. 到服務期結束日前，排定＋已發布的篇數少於約定數量
 *   3. 發布失敗（整篇或部分帳號）
 * 一篇貼文投多個帳號只算一篇；失敗、草稿不算進「已排」。
 */
export type AlertPost = { id: string; scheduled_at: string | null; status: string };
export type AlertCase = { id: string; service_end_on: string | null; due_on: string | null; target: number | null };
export type CaseAlert = {
  beyond: number;          // 排到服務期之後
  planned: number;         // 服務期結束前已排＋已發布
  published: number;
  failed: number;          // 失敗或部分失敗
  shortfall: number;       // 還差幾篇
  lastAt: string | null;   // 最後一篇排到哪天（台灣日期）
};

export const taipeiDay = (iso: string) => new Date(new Date(iso).getTime() + 8 * 3600_000).toISOString().slice(0, 10);
const COUNTED = new Set(["scheduled", "processing", "published", "partial", "unknown"]);

export function caseAlert(c: AlertCase, posts: AlertPost[]): CaseAlert {
  const uniq = [...new Map(posts.map((p) => [p.id, p])).values()];
  const live = uniq.filter((p) => COUNTED.has(p.status) && p.scheduled_at);
  const end = c.service_end_on;
  const beyond = end ? live.filter((p) => taipeiDay(p.scheduled_at!) > end).length : 0;
  const planned = end ? live.filter((p) => taipeiDay(p.scheduled_at!) <= end).length : live.length;
  const published = uniq.filter((p) => p.status === "published").length;
  const failed = uniq.filter((p) => p.status === "failed" || p.status === "partial").length;
  const days = live.map((p) => taipeiDay(p.scheduled_at!)).sort();
  return { beyond, planned, published, failed, shortfall: c.target ? Math.max(0, c.target - planned) : 0, lastAt: days.at(-1) ?? null };
}

/** 約定篇數：交付項目裡名稱含「圖文」「貼文」「影音」的最大目標數；都沒有就用最大的那一項 */
export function postTarget(ds: { label: string; target_qty: number }[]): number | null {
  if (!ds.length) return null;
  const hit = ds.filter((d) => /圖文|貼文|影音/.test(d.label));
  return Math.max(...(hit.length ? hit : ds).map((d) => d.target_qty)) || null;
}
