import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";
import { sendMail } from "@/lib/mailer";
import { resolveSiteUrl } from "@/lib/site-url";

const KIND_TITLE: Record<string, string> = { created: "預約成功", rescheduled: "預約時間已更改", cancelled: "預約已取消" };

function when(iso: string) {
  return new Intl.DateTimeFormat("zh-TW", { timeZone: "Asia/Taipei", month: "long", day: "numeric", weekday: "short", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(iso));
}

/**
 * 寄出這家商家「等待寄送」的顧客預約 Email，並把結果寫回通知紀錄（寄出／失敗＋原因）。
 * 沒有設定寄信帳號時記成失敗並寫明原因，不假裝已送達。
 * 查詢連結只有在顧客剛預約、伺服器手上有權杖時才附上（資料庫只存權杖的雜湊）。
 */
export async function sendPendingBookingEmails(tenantId: string, tokens: Record<string, string> = {}) {
  const db = createAdminClient();
  const { data } = await db.from("booking_notifications")
    .select("id, kind, appointment_id, appointments!inner(code, starts_at, status, tenant_id, customers(name, email), staff_members(display_name), tenants(name))")
    .eq("tenant_id", tenantId).eq("audience", "customer").eq("channel", "email").eq("status", "pending")
    .order("created_at").limit(20);
  const site = resolveSiteUrl().url;
  for (const n of (data ?? []) as Record<string, unknown>[]) {
    const a = (Array.isArray(n.appointments) ? n.appointments[0] : n.appointments) as Record<string, unknown>;
    const c = a.customers as { name: string; email: string } | null;
    const shop = (a.tenants as { name: string } | null)?.name ?? "";
    const staff = (a.staff_members as { display_name: string } | null)?.display_name ?? "";
    if (!c?.email) { await db.from("booking_notifications").update({ status: "skipped", detail: "顧客沒有留 Email", updated_at: new Date().toISOString() }).eq("id", n.id); continue; }
    const token = tokens[n.appointment_id as string];
    const lines = [
      `${c.name} 您好，`,
      `${shop}：${KIND_TITLE[n.kind as string] ?? "預約更新"}`,
      `時間：${when(a.starts_at as string)}${staff ? `｜服務人員：${staff}` : ""}`,
      `預約編號：${a.code}`,
      n.kind === "cancelled" ? "如需重新預約，請再次使用店家提供的預約連結。" : "如需改期或取消，請使用下方連結或直接聯絡店家。",
    ];
    const r = await sendMail(c.email, `${shop}｜${KIND_TITLE[n.kind as string] ?? "預約更新"}`, lines,
      token && n.kind !== "cancelled" ? { label: "查看或變更預約", url: `${site}/b/m/${token}` } : undefined);
    await db.from("booking_notifications").update({ status: r.sent ? "sent" : "failed", detail: r.sent ? "" : r.reason.slice(0, 300), updated_at: new Date().toISOString() }).eq("id", n.id);
  }
}
