"use server";
import { refresh } from "next/cache";
import { getTenantContext } from "@/lib/tenant";
import { setPreference } from "@/lib/preferences";

/** 個人偏好的伺服器動作：只改自己的畫面設定，不影響資料與權限，所以不寫操作紀錄 */
export async function savePreference(slug: string, key: string, value: string): Promise<{ ok: boolean }> {
  const ctx = await getTenantContext(slug);
  if (!ctx) return { ok: false };
  return { ok: await setPreference(ctx, key, value) };
}

/** 首頁「全店／我的工作」切換（表單送出，不開 JavaScript 也能用） */
export async function switchHomeView(form: FormData) {
  const slug = String(form.get("slug") ?? "");
  const ctx = await getTenantContext(slug);
  if (!ctx) return;
  await setPreference(ctx, "home_view", String(form.get("view") ?? ""));
  refresh();
}
