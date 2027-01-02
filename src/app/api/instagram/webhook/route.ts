import { after } from "next/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { igConfig } from "@/lib/integrations/instagram";
import { enqueueEvents, noteUntimed, parseInstagramWebhook, processQueue, recallMessages, verifySignature } from "@/lib/integrations/ig-webhook";

/**
 * Instagram 私訊通知（Meta 後台的 Callback URL）。
 *   GET ：Meta 按「驗證並儲存」時來確認，驗證字串要和 Vercel 的 INSTAGRAM_WEBHOOK_VERIFY_TOKEN 一樣
 *   POST：有新私訊時 Meta 送來；簽章對不上一律拒絕。
 *         簽章對 → 放進待處理區、馬上回 200（Meta 要求 5 秒內回覆，連續失敗 1 小時會停用通知），
 *         再在背景向 Meta 確認授權後寫進商家；暫時確認不了就留在待處理區照時間表重試。
 *         收回訊息的通知直接刪掉已存的內容。
 *         只有「放進待處理區」或「收回」失敗才回 500 讓 Meta 重送（同一則不會重複記）。
 * 不在伺服器紀錄裡印出訊息內容或權杖。
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  const sp = new URL(req.url).searchParams;
  const want = igConfig().verifyToken;
  if (want && sp.get("hub.mode") === "subscribe" && sp.get("hub.verify_token") === want) {
    return new Response(sp.get("hub.challenge") ?? "", { status: 200, headers: { "content-type": "text/plain" } });
  }
  return new Response("forbidden", { status: 403 });
}

export async function POST(req: Request) {
  const raw = await req.text();
  if (!verifySignature(raw, req.headers.get("x-hub-signature-256"), igConfig().appSecret)) return new Response("bad signature", { status: 401 });
  let payload: unknown;
  try { payload = JSON.parse(raw); } catch { return new Response("ok", { status: 200 }); }
  const admin = createAdminClient();
  // 缺少原始發送時間的私訊不放進待處理區（不存、不建客戶），只提醒現在連著的商家去 IG 查看
  const { events, recalls, untimed } = parseInstagramWebhook(payload);
  let queued = 0;
  try {
    queued = await enqueueEvents(admin, events);
    await recallMessages(admin, recalls);
  } catch {
    console.error("[instagram webhook] 放進待處理區或收回訊息失敗");
    return new Response("retry", { status: 500 });
  }
  // 背景處理所有到期的待處理私訊（包含之前暫時失敗、到了重試時間的）
  const work = async () => {
    try { await noteUntimed(admin, untimed); } catch { console.error("[instagram webhook] 無法記錄缺少發送時間的私訊數"); }
    try { await processQueue(admin); } catch { console.error("[instagram webhook] 背景處理失敗，稍後重試"); }
  };
  try { after(work); } catch { await work(); }
  return Response.json({ ok: true, queued });
}
