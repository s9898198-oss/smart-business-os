import "server-only";
import nodemailer from "nodemailer";
import { env } from "@/lib/env";
import { BRAND_NAME, BRAND_SHORT } from "@/components/brand";

export type MailResult = { sent: true } | { sent: false; reason: string };

function escapeHtml(s: string) {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export async function sendMail(to: string, subject: string, lines: string[], action?: { label: string; url: string }): Promise<MailResult> {
  const cfg = env.smtp();
  if (!cfg) return { sent: false, reason: "尚未設定寄信帳號（SMTP）" };
  const transport = nodemailer.createTransport({
    host: cfg.host,
    port: cfg.port,
    secure: cfg.secure,
    auth: cfg.user ? { user: cfg.user, pass: cfg.pass } : undefined,
  });
  const html = `<!doctype html><html><body style="margin:0;background:#fafafa;font-family:-apple-system,'PingFang TC','Microsoft JhengHei',sans-serif;color:#171717">
<div style="max-width:520px;margin:0 auto;padding:32px 24px;background:#ffffff;border:1px solid #e5e5e5">
<p style="margin:0 0 20px;font-size:13px;color:#737373">${BRAND_SHORT}｜${BRAND_NAME}</p>
${lines.map((l) => `<p style="margin:0 0 12px;font-size:15px;line-height:1.6">${escapeHtml(l)}</p>`).join("")}
${action ? `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;padding:12px 20px;background:#171717;color:#ffffff;text-decoration:none;border-radius:6px;font-size:15px">${escapeHtml(action.label)}</a></p>
<p style="margin:0;font-size:12px;color:#737373;word-break:break-all">如果按鈕無法使用，請複製這個網址到瀏覽器：<br>${escapeHtml(action.url)}</p>` : ""}
</div></body></html>`;
  const text = [...lines, action ? `${action.label}：${action.url}` : ""].join("\n\n");
  try {
    await transport.sendMail({ from: `${BRAND_NAME} <${cfg.from}>`, to, subject, html, text });
    return { sent: true };
  } catch (err) {
    console.error("[mail] 寄送失敗", err);
    return { sent: false, reason: "寄信伺服器拒絕或無法連線" };
  }
}
