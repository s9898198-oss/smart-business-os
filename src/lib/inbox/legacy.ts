import { z } from "zod";
import type { InboxThread } from "./store";

/**
 * 均祐企業匯出檔（scripts/migrate/export_inbox.py）的格式檢查。
 * 瀏覽器把檔案拆成一批一批送上來，每一批都在伺服器重新檢查，不信任瀏覽器。
 */
const time = z.string().max(40).refine((v) => !Number.isNaN(new Date(v).getTime()), "時間格式不對");
const msg = z.tuple([z.string().min(1).max(300), z.enum(["in", "out"]), z.string().max(20000), time, z.union([z.literal(0), z.literal(1)])]);
const thread = z.object({
  ref: z.string().min(1).max(100),
  platform: z.enum(["facebook", "instagram"]),
  psid: z.string().min(1).max(100),
  name: z.string().max(500),
  conv_id: z.string().max(200),
  status: z.enum(["open", "later", "won", "lost", "stop"]),
  quoted_at: time.nullable(),
  handoff_at: time.nullable(),
  followed_up: z.boolean(),
  note: z.string().max(5000),
  messages: z.array(msg).max(20000),
});
export const legacyBatch = z.array(thread).min(1).max(200);
export const legacySummary = z.object({
  kind: z.literal("junyo-inbox"),
  version: z.literal(1),
  cutoff: time.nullable(),
  counts: z.object({ threads: z.number().int().min(0), messages: z.number().int().min(0), in: z.number().int().min(0), out: z.number().int().min(0) }).passthrough(),
});
export type LegacyThread = z.infer<typeof thread>;

export function toInboxThreads(batch: LegacyThread[]): InboxThread[] {
  return batch.map((t) => ({
    platform: t.platform, contactExternalId: t.psid, contactName: t.name.slice(0, 200), conversationId: t.conv_id,
    legacy: { ref: t.ref, stage: t.status, quotedAt: t.quoted_at, handoffAt: t.handoff_at, followedUp: t.followed_up, note: t.note },
    messages: t.messages.map(([externalId, direction, body, sentAt, bySystem]) => ({ externalId, direction, body, sentAt, bySystem: bySystem === 1 })),
  }));
}

/** 拆批：每批最多 maxThreads 串、約 maxMessages 則（一串很長的對話自己一批） */
export function splitBatches<T extends { messages: unknown[] }>(threads: T[], maxThreads = 100, maxMessages = 600): T[][] {
  const out: T[][] = [];
  let cur: T[] = [], n = 0;
  for (const t of threads) {
    if (cur.length && (cur.length >= maxThreads || n + t.messages.length > maxMessages)) { out.push(cur); cur = []; n = 0; }
    cur.push(t); n += t.messages.length;
  }
  if (cur.length) out.push(cur);
  return out;
}
