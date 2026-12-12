/** 企業知識庫的分類建議（業主 12/13：「也要分類」）。可以自己打新的，這裡只是選單建議 */
export const KNOWLEDGE_CATEGORIES = ["定價", "話術", "銷售策略", "產業策略", "客服", "交付", "合約", "內容規則", "廣告", "客戶追蹤", "消費心理", "風險", "決策", "企業資訊", "商業秘訣", "新事業", "其他"];

/** 從標籤挑一個最具代表性的分類（均祐企業搬過來的知識只有標籤）；挑不到回空字串＝未分類 */
export function categoryFromTags(tags: string[]): string {
  return KNOWLEDGE_CATEGORIES.find((c) => c !== "其他" && tags.includes(c)) ?? "";
}

/** 均祐企業搬過來的知識，企業先填這個（之後可以改） */
export const LEGACY_COMPANY = "均祐企業";
