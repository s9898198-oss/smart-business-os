/** 功能目錄共用的開發狀態（總後台、新增商家、商家頁共用）。大分類存在資料表 menu_groups（D-048）。 */
export type MenuGroup = { key: string; scope: "platform" | "tenant"; name: string; sort_order: number };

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
