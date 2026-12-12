/** 功能目錄共用的分類與開發狀態（總後台、新增商家、商家頁共用）。 */
export const MODULE_CATEGORIES: Record<string, string> = {
  customer: "客戶經營",
  sales: "銷售與案件",
  booking: "預約與收款",
  marketing: "行銷與社群",
  ai: "AI 智慧",
  integration: "串接",
  other: "其他",
};

export const DEV_STATUS: Record<string, { label: string; tone: "ok" | "warn" | "muted" }> = {
  planned: { label: "規劃中", tone: "muted" },
  developing: { label: "開發中", tone: "muted" },
  beta: { label: "測試中", tone: "warn" },
  released: { label: "已上架", tone: "ok" },
  retired: { label: "停售", tone: "muted" },
};

/** 可以「新開」給商家的功能：測試中、已上架。已經開通的不受影響。 */
export function canGrantModule(devStatus: string | null | undefined) {
  return devStatus === "beta" || devStatus === "released";
}
