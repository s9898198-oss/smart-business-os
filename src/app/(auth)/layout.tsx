import { BRAND_NAME, BrandMark } from "@/components/brand";
import { ThemeToggle } from "@/components/theme-toggle";
import { LangProvider, LangToggle } from "@/components/lang";
import { getLang } from "@/lib/i18n/server";

/** 登入相關頁面：Threads 風格，置中單欄、大標誌、圓角輸入框。 */
export default async function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <LangProvider lang={await getLang()}>
    <main className="relative min-h-dvh flex flex-col items-center px-5 pt-[14vh] pb-10">
      <div className="absolute right-4 top-[calc(12px+env(safe-area-inset-top))] flex items-center"><LangToggle /><ThemeToggle withLabel /></div>
      <div className="w-full max-w-[370px] flex flex-col gap-6">
        <div className="flex flex-col items-center gap-3 pb-2 text-foreground">
          <BrandMark height={40} />
          <span className="text-[13px] font-semibold tracking-[0.02em] text-subtle-foreground">{BRAND_NAME}</span>
        </div>
        {children}
      </div>
      <p className="mt-auto pt-10 m-0 text-[12px] text-muted-foreground">© {new Date().getFullYear()} {BRAND_NAME}</p>
    </main>
    </LangProvider>
  );
}
