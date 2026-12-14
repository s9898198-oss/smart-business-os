import { z } from "zod";

/**
 * 產業設定檔（industry_template_versions.config）的格式與合併規則（D-055、D-056）。
 * 資料庫有同樣的檢查（public.industry_config_errors），兩邊要一起改。
 * 這個檔案不碰資料庫，伺服器與之後的開通精靈預覽共用。
 *
 * 設定格式錯誤時退回空設定＝預設畫面（不會整頁打不開），並在伺服器記錄錯誤。
 *
 * 目前的設定項目：
 *   customer_label／resource_label／service_label：稱呼（顧客、服務人員、服務項目）
 *   home、mobile_tabs：既有的美業首頁與手機分頁（F2 改成選單與首頁卡片設定）
 *   subcategories：細類；scales：適用的經營規模；modules：推薦功能（必要／建議／可選）
 */

export const SCALES = { solo: "一人工作室", individual: "個人業務", team: "多人團隊" } as const;
export type Scale = keyof typeof SCALES;

const key = z.string().regex(/^[a-z][a-z0-9_]{0,29}$/, "代號只能用小寫英文、數字、底線，英文開頭");
const label = z.string().trim().min(1).max(10);

export const IndustryConfigSchema = z.object({
  customer_label: label.optional(),
  resource_label: label.optional(),
  service_label: label.optional(),
  home: z.literal("beauty").optional(),
  mobile_tabs: z.array(z.string().regex(/^[a-z][a-z0-9_.]{0,29}$/)).min(2).max(5).optional(),
  subcategories: z.array(z.object({ key, name: z.string().trim().min(1).max(20), note: z.string().max(80).optional() }).strict()).max(30).optional(),
  scales: z.array(z.enum(["solo", "individual", "team"])).min(1).max(3).optional(),
  /** 推薦功能：只決定開通精靈預先勾哪些，不會自己開通任何付費功能 */
  modules: z.object({
    required: z.array(key).max(30).optional(),
    recommended: z.array(key).max(30).optional(),
    optional: z.array(key).max(30).optional(),
  }).strict().optional(),
}).strict().superRefine((c, ctx) => {
  const subs = (c.subcategories ?? []).map((s) => s.key);
  if (new Set(subs).size !== subs.length) ctx.addIssue({ code: "custom", message: "細分類代號重複" });
  if (c.scales && new Set(c.scales).size !== c.scales.length) ctx.addIssue({ code: "custom", message: "經營規模重複" });
  const m = c.modules;
  if (m) {
    const all = [...(m.required ?? []), ...(m.recommended ?? []), ...(m.optional ?? [])];
    if (new Set(all).size !== all.length) ctx.addIssue({ code: "custom", message: "同一個功能不能同時列在必要、建議、可選兩處" });
  }
});
export type IndustryConfig = z.infer<typeof IndustryConfigSchema>;

export type ParsedConfig = { ok: true; config: IndustryConfig } | { ok: false; config: IndustryConfig; error: string };

/** 讀設定：格式錯誤時回傳空設定（＝預設畫面）並附上錯誤原因 */
export function parseIndustryConfig(raw: unknown): ParsedConfig {
  const r = IndustryConfigSchema.safeParse(raw ?? {});
  if (r.success) return { ok: true, config: r.data };
  return { ok: false, config: {}, error: r.error.issues.map((i) => `${i.path.join(".") || "(設定)"}：${i.message}`).join("；") };
}

export type TenantIndustry = { key: string; name: string; kind: "primary" | "secondary"; subcategory: string | null; version: number; config: IndustryConfig };

/**
 * 主行業＋兼營合併（D-056）：
 *   稱呼、首頁、手機分頁以主行業為準（兼營不會改掉主行業的畫面）；
 *   推薦功能取聯集（任一產業必要＝必要，其次建議，其餘可選）。
 *   細類各產業自己的，不合併（看 TenantIndustry.subcategory）。
 */
export function mergeIndustryConfigs(list: TenantIndustry[]): IndustryConfig {
  const primary = list.find((i) => i.kind === "primary") ?? list[0];
  if (!primary) return {};
  const merged: IndustryConfig = { ...primary.config };
  if (list.length > 1) {
    const advice = mergeModuleAdvice(list.map((i) => i.config));
    merged.modules = advice;
  }
  return merged;
}

/** 推薦功能合併（開通精靈）：任一產業列為必要＝必要；否則任一列為建議＝建議；其餘可選 */
export function mergeModuleAdvice(configs: IndustryConfig[]) {
  const req = new Set<string>(), rec = new Set<string>(), opt = new Set<string>();
  for (const c of configs) for (const k of c.modules?.required ?? []) req.add(k);
  for (const c of configs) for (const k of c.modules?.recommended ?? []) if (!req.has(k)) rec.add(k);
  for (const c of configs) for (const k of c.modules?.optional ?? []) if (!req.has(k) && !rec.has(k)) opt.add(k);
  return { required: [...req], recommended: [...rec], optional: [...opt] };
}

const ITEM_NAMES: Record<keyof IndustryConfig, string> = {
  customer_label: "顧客稱呼", resource_label: "人員稱呼", service_label: "服務稱呼", home: "首頁", mobile_tabs: "手機分頁",
  subcategories: "細分類", scales: "經營規模", modules: "推薦功能",
};

/** 兩版設定的差異（升級前預覽，D-062）：回傳有變動的項目名稱 */
export function diffConfigs(a: IndustryConfig, b: IndustryConfig): string[] {
  return (Object.keys(ITEM_NAMES) as (keyof IndustryConfig)[])
    .filter((k) => JSON.stringify(a[k] ?? null) !== JSON.stringify(b[k] ?? null))
    .map((k) => ITEM_NAMES[k]);
}
