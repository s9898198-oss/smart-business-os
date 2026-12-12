export const ORIGIN_LABEL: Record<string, string> = {
  user_decision: "我的決定", user_idea: "我的想法（待驗證）", user_experience: "我的經驗", ai_suggestion: "AI 建議", customer_reaction: "客戶反應",
};
export const STATUS_LABEL: Record<string, string> = { active: "生效中", draft: "待確認", retired: "已停用" };
export const VERIFY_LABEL: Record<string, string> = { verified: "已驗證", observed: "觀察過", unverified: "還沒驗證" };

/** 標籤：逗號、頓號、空白都可以分開；去重、最多 20 個、每個最多 40 字 */
export function parseTags(s: string): string[] {
  return [...new Set(s.split(/[,，、\s]+/).map((x) => x.trim().replace(/^#/, "")).filter(Boolean).map((x) => x.slice(0, 40)))].slice(0, 20);
}

/** 知識類型（D-052）。商家專屬知識之後另外放在有 tenant_id 的表，不在這裡 */
export const KIND_LABEL: Record<string, string> = { own_business: "自有企業", general: "通用商業", industry: "產業" };

/** 列表、標題上顯示的類型文字，例：「自有企業：廣告行銷公司」「產業：汽車美容・包膜」「通用商業」 */
export function kindText(k: { kind: string; business_key: string | null; industry_key: string | null }, names: { businesses: Map<string, string>; industries: Map<string, string> }) {
  if (k.kind === "own_business") return `自有企業：${names.businesses.get(k.business_key ?? "") ?? k.business_key ?? "未指定"}`;
  if (k.kind === "industry") return `產業：${names.industries.get(k.industry_key ?? "") ?? k.industry_key ?? "未指定"}`;
  return KIND_LABEL[k.kind] ?? k.kind;
}
