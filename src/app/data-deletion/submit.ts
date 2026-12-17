"use server";

import { createHash } from "node:crypto";
import { headers } from "next/headers";
import { z } from "zod";
import { sendMail } from "@/lib/mailer";

const fields = z.object({
  email: z.email().max(254),
  merchant: z.string().trim().min(1).max(120),
  details: z.string().trim().min(1).max(1500),
});

// A short per-instance cooldown limits repeat submissions to the support inbox.
const cooldown = new Map<string, number>();
const minute = 60_000;
type Result = { ok: true; error?: never } | { ok: false; error: string } | null;

export async function submitPrivacyRequest(_: Result, form: FormData): Promise<Result> {
  const data = fields.safeParse({
    email: String(form.get("email") ?? "").trim(),
    merchant: form.get("merchant"),
    details: form.get("details"),
  });
  if (!data.success || form.get("website")) return { ok: false, error: "請確認回覆信箱、商家名稱及申請內容。" };

  const recipient = process.env.BOS_PRIVACY_RECIPIENT?.trim();
  const unavailable = { ok: false as const, error: "這次申請尚未寄出。請稍後再試，或從原對話向商家提出申請。" };
  if (!recipient || !z.email().safeParse(recipient).success) return unavailable;

  const now = Date.now();
  for (const [key, timestamp] of cooldown) if (timestamp + minute <= now) cooldown.delete(key);
  const requestHeaders = await headers();
  const address = requestHeaders.get("x-vercel-forwarded-for")?.split(",")[0]?.trim();
  const key = createHash("sha256").update(address || data.data.email.toLowerCase()).digest("hex");
  if (cooldown.has(key) || cooldown.size >= 2048) return { ok: false, error: "請稍候一分鐘再送出。" };
  cooldown.set(key, now);

  const result = await sendMail(recipient, "BOS 資料權利申請", [
    "新的申請。請核對申請人身分與資料所屬商家後再處理。",
    `回覆信箱：${data.data.email}`,
    `商家或社群帳號：${data.data.merchant}`,
    data.data.details,
  ]);
  return result.sent ? { ok: true } : unavailable;
}
