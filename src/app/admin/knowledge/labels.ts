export const ORIGIN_LABEL: Record<string, string> = {
  user_decision: "我的決定", user_idea: "我的想法（待驗證）", user_experience: "我的經驗", ai_suggestion: "AI 建議", customer_reaction: "客戶反應",
};
export const STATUS_LABEL: Record<string, string> = { active: "生效中", draft: "待確認", retired: "已停用" };
export const VERIFY_LABEL: Record<string, string> = { verified: "已驗證", observed: "觀察過", unverified: "還沒驗證" };

/** 標籤：逗號、頓號、空白都可以分開；去重、最多 20 個、每個最多 40 字 */
export function parseTags(s: string): string[] {
  return [...new Set(s.split(/[,，、\s]+/).map((x) => x.trim().replace(/^#/, "")).filter(Boolean).map((x) => x.slice(0, 40)))].slice(0, 20);
}
