import { BrandMark } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-toggle";

/** 登入相關頁面：Threads 風格，置中單欄、大標誌、圓角輸入框。 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <main className="relative min-h-dvh flex flex-col items-center px-5 pt-[14vh] pb-10">
      <ThemeToggle withLabel className="absolute right-4 top-[calc(12px+env(safe-area-inset-top))]" />
      <div className="w-full max-w-[370px] flex flex-col gap-6">
        <div className="flex flex-col items-center gap-3 pb-2 text-foreground">
          <BrandMark size={52} />
          <span className="text-[13px] font-semibold tracking-[0.02em] text-subtle-foreground">
            Smart Business <span className="text-muted-foreground">OS</span>
          </span>
        </div>
        {children}
      </div>
      <p className="mt-auto pt-10 m-0 text-[12px] text-muted-foreground">© {new Date().getFullYear()} Smart Business OS</p>
    </main>
  );
}
