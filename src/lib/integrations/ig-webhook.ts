import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { saveThreads, type InboxThread } from "@/lib/inbox/store";
import { igConfig, igProfile, type IgFetch } from "./instagram";
import { ensureFreshGrant, findByAccount, getToken, markError } from "./store";

/**
 * Instagram 私訊通知（Webhook）。
 *   * 先用 Meta 應用程式密鑰（META_APP_SECRET）核對 X-Hub-Signature-256（對原始內容算 HMAC-SHA256），對不上一律拒絕
 *   * 依通知裡的 IG 帳號編號找到「唯一」連著的那一家商家，只寫進那一家
 *   * 寫入前確認那家的授權還在（撤銷、IG 轉移後就停止接收，不會再存進原商家）
 *   * 同一則訊息（mid）只記一次：Meta 重送、同時送兩次都不會重複
 *   * 新的人傳訊息 → 自動建立客戶（商家可關掉）
 *   * 商家自己在 IG App 回覆的訊息（回聲 is_echo）記成「我們傳的」→ 用來判斷客人是否還在等回覆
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

/** 把 Meta 的通知整理成一則一則訊息；已讀、按讚、刪除等不是新訊息的通知略過 */
export function parseInstagramPayload(payload: unknown): IgEvent[] {
  const p = payload as { object?: string; entry?: { id?: string; time?: number; messaging?: Messaging[] }[] };
  if (!p || p.object !== "instagram" || !Array.isArray(p.entry)) return [];
  const out: IgEvent[] = [];
  for (const entry of p.entry) {
    const account = String(entry?.id ?? "");
    for (const m of entry?.messaging ?? []) {
      const msg = m.message;
      if (!account || !msg?.mid || msg.is_deleted) continue;
      const echo = !!msg.is_echo;
      const contact = String((echo ? m.recipient?.id : m.sender?.id) ?? "");
      if (!contact || contact === account) continue;
      const text = (msg.text ?? "").trim();
      const extra = (msg.attachments ?? []).map((a) => ATTACH[a.type ?? ""] ?? "（附件）").join("");
      const ts = Number(m.timestamp ?? entry.time ?? Date.now());
      out.push({
        accountId: account, contactId: contact, mid: msg.mid, direction: echo ? "out" : "in",
        body: (text || extra || (msg.is_unsupported ? "（IG 不支援顯示的訊息）" : "")).slice(0, 8000),
        sentAt: new Date(ts < 1e12 ? ts * 1000 : ts).toISOString(),
      });
    }
  }
  return out;
}

export type WebhookResult = { events: number; saved: number; ignored: number; tenants: number };

export async function processInstagramWebhook(admin: SupabaseClient, payload: unknown, opts: { fetcher?: IgFetch } = {}): Promise<WebhookResult> {
  const events = parseInstagramPayload(payload);
  const res: WebhookResult = { events: events.length, saved: 0, ignored: 0, tenants: 0 };
  const byAccount = new Map<string, IgEvent[]>();
  for (const e of events) byAccount.set(e.accountId, [...(byAccount.get(e.accountId) ?? []), e]);

  for (const [accountId, list] of byAccount) {
    const it = await findByAccount(admin, "instagram", accountId);
    // 沒有商家連著這個帳號（或已中斷）→ 不存
    if (!it) { res.ignored += list.length; continue; }
    // 商家的「客戶」功能沒開通或已到期 → 不存（資料歸屬在客戶功能底下）
    const { data: active, error: moduleError } = await admin.rpc("module_active", { p_tenant: it.tenant_id, p_module: "crm" });
    if (moduleError) throw new Error("無法確認客戶功能授權");
    if (!active) { res.ignored += list.length; continue; }
    // 授權還在嗎（5 分鐘內確認過就不再問）：撤銷或 IG 已轉移 → 停止接收、這批不存；連不到 Meta → 丟錯讓 Meta 稍後重送
    if (!(await ensureFreshGrant(admin, it, opts.fetcher))) { res.ignored += list.length; continue; }
    res.tenants++;

    const contacts = [...new Set(list.map((e) => e.contactId))];
    const { data: known } = await admin.from("inbox_threads").select("contact_external_id, contact_name").eq("tenant_id", it.tenant_id).eq("platform", "instagram").in("contact_external_id", contacts);
    const names = new Map((known ?? []).map((k) => [k.contact_external_id as string, k.contact_name as string]));
    let token: string | null = null;
    try { token = await getToken(admin, it); } catch (e) { await markError(admin, it, e instanceof Error ? e.message : String(e)); }

    const threads: InboxThread[] = [];
    for (const c of contacts) {
      const mine = list.filter((e) => e.contactId === c);
      let name = names.get(c) ?? "";
      let username = "";
      // 第一次出現的人才去問名字（省 API 次數）
      if (!name && token) { const p = await igProfile(token, igConfig().version, c, opts.fetcher); name = p.name || (p.username ? `@${p.username}` : ""); username = p.username; }
      if (it.auto_create_customers && mine.some((e) => e.direction === "in")) {
        const { error } = await admin.rpc("ig_ensure_customer", { p_tenant: it.tenant_id, p_igsid: c, p_name: name.startsWith("@") ? "" : name, p_username: username || (name.startsWith("@") ? name.slice(1) : "") });
        if (error) throw new Error(error.message);
      }
      threads.push({ platform: "instagram", contactExternalId: c, contactName: name, messages: mine.map((e) => ({ externalId: e.mid, direction: e.direction, body: e.body, sentAt: e.sentAt })) });
    }
    const saved = await saveThreads(admin, it.tenant_id, "meta", threads);
    res.saved += saved.added;
    await admin.from("tenant_integrations").update({ last_event_at: new Date().toISOString() }).eq("id", it.id).eq("tenant_id", it.tenant_id);
  }
  return res;
}
