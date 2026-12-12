import { createAdminClient } from "@/lib/supabase/admin";
import { igConfig } from "@/lib/integrations/instagram";
import { processInstagramWebhook, verifySignature } from "@/lib/integrations/ig-webhook";

/**
 * Instagram 私訊通知（Meta 後台的 Callback URL）。
 *   GET ：Meta 按「驗證並儲存」時來確認，驗證字串要和 Vercel 的 INSTAGRAM_WEBHOOK_VERIFY_TOKEN 一樣
 *   POST：有新私訊時 Meta 送來；簽章對不上一律拒絕。寫入失敗回 500 讓 Meta 稍後重送（不會重複記）
 * 不在伺服器紀錄裡印出訊息內容或權杖。
 */
export const dynamic = "force-dynamic";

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
  try {
    const r = await processInstagramWebhook(createAdminClient(), payload);
    return Response.json({ ok: true, saved: r.saved });
  } catch (e) {
    console.error("[instagram webhook] 寫入失敗", e instanceof Error ? e.message.slice(0, 200) : "unknown");
    return new Response("retry", { status: 500 });
  }
}
