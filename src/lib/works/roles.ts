/** 作品檔案：檔名判斷用途（瀏覽器和伺服器共用，不能引用伺服器專用的東西） */
export type Role = "post" | "caption" | "plan" | "reference" | "other";

/** 01.png 是第 1 則貼文圖、01.txt 是它的文案、plan.json 是企劃、ref-003.jpg 是客戶參考圖 */
export function fileRole(name: string): { role: Role; seq: number | null } {
  const n = name.toLowerCase();
  let m = /^(\d{1,3})\.(png|jpe?g|webp|gif|mp4|mov)$/.exec(n);
  if (m && Number(m[1]) >= 1) return { role: "post", seq: Number(m[1]) };
  m = /^(\d{1,3})\.txt$/.exec(n);
  if (m && Number(m[1]) >= 1) return { role: "caption", seq: Number(m[1]) };
  if (n === "plan.json") return { role: "plan", seq: null };
  if (/^ref-\d+\.[a-z0-9]+$/.test(n)) return { role: "reference", seq: null };
  return { role: "other", seq: null };
}

/** 要不要產生縮圖（貼文圖、參考圖裡的圖片） */
export const isImage = (role: Role, name: string) => (role === "post" || role === "reference") && /\.(png|jpe?g|webp|gif)$/i.test(name);

export const ROLE_LABEL: Record<Role, string> = { post: "貼文圖", caption: "文案", plan: "企劃檔", reference: "參考圖", other: "其他" };

export const MAX_FILE = 50 * 1024 * 1024;

export function formatBytes(n: number) {
  if (n >= 1024 * 1024 * 1024) return `${(n / 1024 / 1024 / 1024).toFixed(2)} GB`;
  if (n >= 1024 * 1024) return `${(n / 1024 / 1024).toFixed(1)} MB`;
  if (n >= 1024) return `${Math.round(n / 1024)} KB`;
  return `${n} B`;
}
