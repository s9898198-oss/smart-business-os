import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { igConfig, igProfile, type IgFetch } from "./instagram";
import { findByAccount, getToken, markError, stopReceiving, verifyGrant, type Integration } from "./store";

/**
 * Instagram 私訊通知（Webhook）。
 *   * 先用 Meta 應用程式密鑰（META_APP_SECRET）核對 X-Hub-Signature-256（對原始內容算 HMAC-SHA256），對不上一律拒絕
 *   * 先放進待處理區、馬上回 200（Meta 要求 5 秒內回覆，連續失敗 1 小時會停用通知），再在背景處理
 *   * 依通知裡的 IG 帳號編號找到「唯一」連著的那一家商家，每一批都先向 Meta 確認授權，才寫進那一家
 *   * 撤銷、IG 轉移後就停止接收；轉移後只收接上之後才發送的私訊（只認訊息本身的發送時間，缺少就不存）
 *   * 同一則訊息（mid）只記一次：Meta 重送、同時送兩次都不會重複
 *   * 新的人傳訊息 → 自動建立客戶（商家可關掉）
 *   * 商家自己在 IG App 回覆的訊息（回聲 is_echo）記成「我們傳的」→ 用來判斷客人是否還在等回覆
 *   * 傳訊人在 IG 收回訊息 → BOS 也把內容刪掉，只留「這則訊息已收回」
 *   * 不在伺服器紀錄（log）裡留下訊息內容或權杖
 */
export function verifySignature(raw: string, header: string | null, secret: string): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", secret).update(raw, "utf8").digest();
  const given = Buffer.from(header.slice(7), "hex");
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export type IgEvent = { accountId: string; contactId: string; mid: string; direction: "in" | "out"; body: string; sentAt: string };

type Messaging = {
  sender?: { id?: string }; recipient?: { id?: string }; timestamp?: number;
  message?: { mid?: string; text?: string; is_echo?: boolean; is_deleted?: boolean; is_unsupported?: boolean; attachments?: { type?: string }[] };
};
const ATTACH: Record<string, string> = { image: "（圖片）", video: "（影片）", audio: "（語音）", file: "（檔案）", share: "（分享貼文）", story_mention: "（在限動提到你）", reel: "（分享 Reels）", ig_reel: "（分享 Reels）", animated_image: "（動態貼圖）", sticker: "（貼圖）" };

/**
 * 私訊的原始發送時間：只認 Meta 放在那一則訊息上的 timestamp（毫秒；若是秒數就換算）。
 * 沒有、不是數字、早於 2010 年、或比現在晚超過 10 分鐘 → 當作「無法確認」回 null。
 * 絕不拿通知送達時間（entry.time）或現在時間代替：IG 轉移後要靠這個時間分辨私訊屬於原商家還是新商家。
 */
const MIN_SENT_MS = Date.UTC(2010, 0, 1);
const MAX_SKEW_MS = 10 * 60_000;
export function messageSentAt(raw: unknown, nowMs = Date.now()): string | null {
  if (typeof raw !== "number" && !(typeof raw === "string" && /^\d{9,16}$/.test(raw))) return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n < 1e12 ? n * 1000 : n;
  if (ms < MIN_SENT_MS || ms > nowMs + MAX_SKEW_MS) return null;
  return new Date(ms).toISOString();
}

/** 收回訊息的通知：只有編號，沒有內容 */
export type IgRecall = { accountId: string; contactId: string; mid: string };
export type ParsedWebhook = { events: IgEvent[]; recalls: IgRecall[]; untimed: { accountId: string; count: number }[] };

/**
 * 把 Meta 的通知整理成一則一則訊息；已讀、按讚等不是訊息的通知略過；收回（is_deleted）另外放在 recalls。
 * 無法確認原始發送時間的私訊不放進 events（不存、不建客戶），只依 IG 帳號計數在 untimed。
 */
export function parseInstagramWebhook(payload: unknown, nowMs = Date.now()): ParsedWebhook {
  const p = payload as { object?: string; entry?: { id?: string; time?: number; messaging?: Messaging[] }[] };
  if (!p || p.object !== "instagram" || !Array.isArray(p.entry)) return { events: [], recalls: [], untimed: [] };
  const out: IgEvent[] = [];
  const recalls: IgRecall[] = [];
  const untimed = new Map<string, number>();
  for (const entry of p.entry) {
    const account = String(entry?.id ?? "");
    for (const m of entry?.messaging ?? []) {
      const msg = m.message;
      if (!account || !msg?.mid) continue;
      const echo = !!msg.is_echo || (!!msg.is_deleted && m.sender?.id === account);   // 商家自己收回時可能沒有 is_echo
      const contact = String((echo ? m.recipient?.id : m.sender?.id) ?? "");
      if (!contact || contact === account) continue;
      if (msg.is_deleted) { recalls.push({ accountId: account, contactId: contact, mid: msg.mid }); continue; }
      const sentAt = messageSentAt(m.timestamp, nowMs);
      if (!sentAt) { untimed.set(account, (untimed.get(account) ?? 0) + 1); continue; }
      const text = (msg.text ?? "").trim();
      const extra = (msg.attachments ?? []).map((a) => ATTACH[a.type ?? ""] ?? "（附件）").join("");
      out.push({
        accountId: account, contactId: contact, mid: msg.mid, direction: echo ? "out" : "in",
        body: (text || extra || (msg.is_unsupported ? "（IG 不支援顯示的訊息）" : "")).slice(0, 8000),
        sentAt,
      });
    }
  }
  return { events: out, recalls, untimed: [...untimed].map(([accountId, count]) => ({ accountId, count })) };
}
export const parseInstagramPayload = (payload: unknown, nowMs?: number): IgEvent[] => parseInstagramWebhook(payload, nowMs).events;

/** 缺少發送時間而沒有存入的私訊：只告訴「現在」連著這個 IG 的商家有幾則（不含內容），請他到 IG App 查看 */
export async function noteUntimed(admin: SupabaseClient, untimed: ParsedWebhook["untimed"]): Promise<void> {
  for (const { accountId, count } of untimed) {
    const it = await findByAccount(admin, "instagram", accountId);
    if (it) await markError(admin, it, `有 ${count} 則 IG 私訊缺少原始發送時間，為了避免存錯商家而沒有存入，請到 IG App 查看`);
  }
}

/** 傳訊人收回訊息：把待處理區與已存的內容刪掉，之後重送也不會寫回來。失敗要丟出錯誤，讓 Meta 重送這次收回。 */
export async function recallMessages(admin: SupabaseClient, recalls: IgRecall[]): Promise<number> {
  let n = 0;
  for (const r of recalls) {
    const { data, error } = await admin.rpc("ig_recall_message", { p_account: r.accountId.slice(0, 100), p_contact: r.contactId.slice(0, 100), p_mid: r.mid.slice(0, 300) });
    if (error) throw new Error("無法處理收回的訊息");
    n += Number(data ?? 0);
  }
  return n;
}

/** 放進待處理區（同一個 IG 帳號的同一則 mid 只放一次）。只有這一步失敗才回 500 讓 Meta 重送。 */
export async function enqueueEvents(admin: SupabaseClient, events: IgEvent[]): Promise<number> {
  if (!events.length) return 0;
  const rows = [...new Map(events.map((e) => [`${e.accountId}:${e.mid}`, e])).values()].map((e) => ({
    account_id: e.accountId.slice(0, 100), mid: e.mid.slice(0, 300), contact_id: e.contactId.slice(0, 100),
    direction: e.direction, body: e.body.slice(0, 8000), sent_at: e.sentAt,
  }));
  const { error } = await admin.from("ig_webhook_queue").upsert(rows, { onConflict: "account_id,mid", ignoreDuplicates: true });
  if (error) throw new Error("無法放進待處理區");
  return rows.length;
}

type QueueRow = { id: number; account_id: string; mid: string; contact_id: string; direction: "in" | "out"; body: string; sent_at: string; received_at: string; attempts: number };
export type ProcessResult = { saved: number; tooOld: number; discarded: number; pending: number; revoked: number; rerouted: number };

/** 重試時間表：1、5、15 分鐘、1、3、6、12 小時…；超過 MAX_ATTEMPTS 次或放了 3 天還確認不了就放棄（記在商家的串接狀態） */
export const MAX_ATTEMPTS = 10;
const MAX_AGE_MS = 3 * 86400_000;
const BACKOFF_MIN = [1, 5, 15, 60, 180, 360, 720, 720, 720, 720];

/**
 * 處理待處理區（webhook 收完馬上在背景跑一次，每日排程再補跑；之後收到任何一則私訊也會順便處理到期的）：
 *   1. 依 IG 帳號找到「已連結」的那一家（沒有就丟掉）
 *   2. **每一批都**向 Meta 確認那家的授權還能存取這個 IG（不快取）
 *        撤銷／轉移 → 停止接收、這批丟掉；連不到 Meta → 照時間表重試（不寫進任何一家）
 *   3. 寫入時資料庫鎖住那一筆連線、確認還是同一次連結，並只收「接收起點之後發送」的私訊（客戶建檔也一樣）
 *        轉移剛好發生在確認與寫入之間 → 這批不寫，留到下一輪重新判斷歸屬
 */
export async function processQueue(admin: SupabaseClient, opts: { fetcher?: IgFetch; accounts?: string[]; limit?: number; now?: Date } = {}): Promise<ProcessResult> {
  const res: ProcessResult = { saved: 0, tooOld: 0, discarded: 0, pending: 0, revoked: 0, rerouted: 0 };
  const now = opts.now ?? new Date();
  const { data, error } = await admin.rpc("ig_queue_claim", { p_limit: opts.limit ?? 200, p_accounts: opts.accounts ?? null });
  if (error) throw new Error("讀取待處理區失敗");
  const rows = (data ?? []) as QueueRow[];
  const byAccount = new Map<string, QueueRow[]>();
  for (const r of rows) byAccount.set(r.account_id, [...(byAccount.get(r.account_id) ?? []), r]);

  const drop = async (list: QueueRow[]) => {
    const { error: e } = await admin.from("ig_webhook_queue").delete().in("id", list.map((r) => r.id));
    if (e) throw new Error("清除待處理區失敗");
  };
  // 暫時失敗：照時間表排下一次；超過次數或放太久就放棄，並在那家商家的串接狀態留下提醒（不寫進任何一家）
  const retry = async (list: QueueRow[], reason: string, it?: Integration) => {
    const giveUp = list.filter((r) => r.attempts >= MAX_ATTEMPTS || now.getTime() - new Date(r.received_at).getTime() > MAX_AGE_MS);
    const keep = list.filter((r) => !giveUp.includes(r));
    for (const r of keep) {
      const wait = BACKOFF_MIN[Math.min(r.attempts, BACKOFF_MIN.length) - 1] ?? 720;
      await admin.from("ig_webhook_queue").update({ next_attempt_at: new Date(now.getTime() + wait * 60_000).toISOString(), last_error: reason.slice(0, 300) }).eq("id", r.id);
    }
    if (giveUp.length) {
      await drop(giveUp);
      if (it) await markError(admin, it, `有 ${giveUp.length} 則 IG 私訊因為長時間無法向 Meta 確認授權而沒有存入，請到 IG App 查看`);
    }
    res.pending += keep.length;
    res.discarded += giveUp.length;
  };

  const handle = async (accountId: string, list: QueueRow[]) => {
    const it = await findByAccount(admin, "instagram", accountId);
    // 沒有商家連著這個 IG（從沒連過、已中斷、已失效）→ 丟掉，不寫進任何一家
    if (!it) { await drop(list); res.discarded += list.length; return; }
    const { data: active, error: moduleError } = await admin.rpc("module_active", { p_tenant: it.tenant_id, p_module: "crm" });
    if (moduleError) return retry(list, "無法確認客戶功能授權", it);
    if (!active) { await drop(list); res.discarded += list.length; return; }

    let check: "ok" | "revoked";
    try { check = await verifyGrant(admin, it, opts.fetcher); }
    catch (e) { return retry(list, e instanceof Error ? e.message : "暫時無法確認授權", it); }
    if (check === "revoked") {
      await stopReceiving(admin, it, "expired", "IG 授權已撤銷或帳號已轉移，已停止接收新私訊，請重新授權");
      await drop(list); res.discarded += list.length; res.revoked++;
      return;
    }

    // 第一次出現的人才去問名字（省 API 次數）；問不到不影響寫入
    const contacts = [...new Set(list.map((r) => r.contact_id))];
    const { data: known } = await admin.from("inbox_threads").select("contact_external_id, contact_name").eq("tenant_id", it.tenant_id).eq("platform", "instagram").in("contact_external_id", contacts);
    const named = new Set((known ?? []).filter((k) => k.contact_name).map((k) => k.contact_external_id as string));
    const profiles = new Map<string, { name: string; username: string }>();
    const token = contacts.some((c) => !named.has(c)) ? await getToken(admin, it).catch(() => null) : null;
    if (token) for (const c of contacts) if (!named.has(c)) profiles.set(c, await igProfile(token, igConfig().version, c, opts.fetcher));

    const { data: out, error: ingestError } = await admin.rpc("ig_ingest_events", {
      p_integration: it.id, p_tenant: it.tenant_id, p_connected_at: it.connected_at,
      p_events: list.map((r) => ({ contact: r.contact_id, mid: r.mid, direction: r.direction, body: r.body, sent_at: r.sent_at, name: profiles.get(r.contact_id)?.name ?? "", username: profiles.get(r.contact_id)?.username ?? "" })),
    });
    if (ingestError) return retry(list, "寫入失敗", it);
    const o = (out ?? {}) as { stale?: boolean; added?: number; too_old?: number };
    // 確認後、寫入前連線變了（中斷、轉移）→ 什麼都沒寫，馬上放回去，下一輪重新判斷歸屬（仍受接收起點限制）
    if (o.stale) {
      const { error: e } = await admin.from("ig_webhook_queue").update({ next_attempt_at: now.toISOString() }).in("id", list.map((r) => r.id));
      if (e) throw new Error("放回待處理區失敗");
      res.pending += list.length; res.rerouted += list.length;
      return;
    }
    res.saved += o.added ?? 0;
    res.tooOld += o.too_old ?? 0;
    await drop(list);
  };

  // 一個 IG 帳號出錯不影響其他帳號；出錯的這批照時間表重試
  for (const [accountId, list] of byAccount) {
    try { await handle(accountId, list); }
    catch { await retry(list, "處理失敗").catch(() => undefined); }
  }
  return res;
}

export type WebhookResult = { events: number; queued: number; recalled: number; untimed: number } & ProcessResult;

/** 收到通知：解析 → 放進待處理區 → 處理這幾個 IG 帳號的待處理私訊（測試與排程共用） */
export async function processInstagramWebhook(admin: SupabaseClient, payload: unknown, opts: { fetcher?: IgFetch; now?: Date } = {}): Promise<WebhookResult> {
  const { events, recalls, untimed } = parseInstagramWebhook(payload);
  const queued = await enqueueEvents(admin, events);
  const recalled = await recallMessages(admin, recalls);
  await noteUntimed(admin, untimed);
  const accounts = [...new Set(events.map((e) => e.accountId))];
  const r = accounts.length ? await processQueue(admin, { ...opts, accounts }) : { saved: 0, tooOld: 0, discarded: 0, pending: 0, revoked: 0, rerouted: 0 };
  return { events: events.length, queued, recalled, untimed: untimed.reduce((n, u) => n + u.count, 0), ...r };
}
