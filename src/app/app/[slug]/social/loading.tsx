import { PageSkeleton } from "@/components/ui/page-skeleton";

// 每一層都要有自己的載入畫面：外層的只在換「大類」時出現，同一類裡換頁（例：客戶 → 粉專訊息）不會用到它，
// 少了這個檔案，按下去畫面會停在原頁等伺服器，看起來像按鈕沒反應。
export default function Loading() {
  return <PageSkeleton />;
}
