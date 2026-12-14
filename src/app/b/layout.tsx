import { ThemeToggle } from "@/components/theme-toggle";

/** 顧客線上預約頁：不用登入、單欄、手機優先。只顯示店家資訊，不放平台選單。 */
export default function PublicBookingLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative min-h-dvh flex flex-col items-center px-4 pt-[calc(16px+env(safe-area-inset-top))] pb-28">
      <ThemeToggle className="absolute right-3 top-[calc(10px+env(safe-area-inset-top))]" />
      <div className="w-full max-w-[560px] flex flex-col gap-5">{children}</div>
    </main>
  );
}
