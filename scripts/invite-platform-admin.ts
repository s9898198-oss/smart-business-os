/**
 * 建立第一位平台管理員的邀請（只需要執行一次）。
 * 用法：npx tsx --env-file=.env.local scripts/invite-platform-admin.ts 你的Email
 * 會印出邀請連結；若已設定 SMTP 也會寄信。連結 72 小時內有效、只能使用一次。
 */
import { createHash, randomBytes } from "node:crypto";
import { createClient } from "@supabase/supabase-js";
import nodemailer from "nodemailer";

async function main() {
  const email = (process.argv[2] ?? "").trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("請提供 Email：npx tsx scripts/invite-platform-admin.ts you@example.com");
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL!;
  const key = process.env.SUPABASE_SECRET_KEY!;
  const site = (process.env.NEXT_PUBLIC_SITE_URL ?? "http://localhost:3000").replace(/\/$/, "");
  const admin = createClient(url, key, { auth: { persistSession: false } });
  const token = randomBytes(32).toString("base64url");
  const { error } = await admin.from("invitations").insert({
    tenant_id: null, email, platform_role: "owner",
    token_hash: createHash("sha256").update(token).digest("hex"),
    expires_at: new Date(Date.now() + 72 * 3600 * 1000).toISOString(),
  });
  if (error) throw error;
  await admin.from("audit_logs").insert({ action: "invitation.create", summary: `建立平台擁有者邀請：${email}`, source: "script" });
  const link = `${site}/invite/${token}`;
  console.log("平台管理員邀請連結（72 小時內有效、只能用一次）：\n" + link);
  if (process.env.SMTP_HOST) {
    const t = nodemailer.createTransport({
      host: process.env.SMTP_HOST, port: Number(process.env.SMTP_PORT ?? 465),
      secure: (process.env.SMTP_SECURE ?? "true") === "true",
      auth: process.env.SMTP_USER ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS } : undefined,
    });
    await t.sendMail({
      from: `Business Operating System <${process.env.MAIL_FROM ?? process.env.SMTP_USER}>`, to: email,
      subject: "【BOS】邀請你成為平台管理員",
      text: `你被設定為 BOS（Business Operating System）的平台擁有者。\n請在 72 小時內打開以下連結設定密碼與兩步驟驗證：\n${link}`,
    });
    console.log("邀請信已寄出到 " + email);
  }
}
main().catch((e) => { console.error(e.message ?? e); process.exit(1); });
