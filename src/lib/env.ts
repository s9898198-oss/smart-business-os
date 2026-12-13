import "server-only";
import { resolveSiteUrl } from "@/lib/site-url";

function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`缺少環境變數 ${name}（請到 Vercel 專案設定的 Environment Variables 填入）`);
  return v;
}

export const env = {
  supabaseUrl: () => required("NEXT_PUBLIC_SUPABASE_URL"),
  supabasePublishableKey: () => required("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"),
  supabaseSecretKey: () => required("SUPABASE_SECRET_KEY"),
  // 判斷方式寫在 site-url.ts（和平台的串接設定診斷共用同一套）
  siteUrl: () => resolveSiteUrl().url,
  smtp: () =>
    process.env.SMTP_HOST
      ? {
          host: process.env.SMTP_HOST,
          port: Number(process.env.SMTP_PORT ?? 465),
          secure: (process.env.SMTP_SECURE ?? (process.env.SMTP_PORT === "587" || process.env.SMTP_PORT === "54325" ? "false" : "true")) === "true",
          user: process.env.SMTP_USER,
          pass: process.env.SMTP_PASS,
          from: process.env.MAIL_FROM ?? process.env.SMTP_USER ?? "no-reply@localhost",
        }
      : null,
};
