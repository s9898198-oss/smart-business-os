"use client";
import { createContext, useContext, useEffect, useMemo, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Languages } from "lucide-react";
import { cn } from "@/lib/cn";
import { LANG_COOKIE, translator, type Lang } from "@/lib/i18n";

const LangContext = createContext<Lang>("zh");

/** 把伺服器讀到的語言帶給瀏覽器端元件，並更新 <html lang>（瀏覽器翻譯、朗讀程式會看這個） */
export function LangProvider({ lang, children }: { lang: Lang; children: ReactNode }) {
  useEffect(() => { document.documentElement.lang = lang === "en" ? "en" : "zh-Hant"; }, [lang]);
  return <LangContext.Provider value={lang}>{children}</LangContext.Provider>;
}

export function useT() {
  const lang = useContext(LangContext);
  return useMemo(() => translator(lang), [lang]);
}

/** 中文／English 切換：記在這台裝置一年，不影響其他人 */
export function LangToggle({ className }: { className?: string }) {
  const lang = useContext(LangContext);
  const router = useRouter();
  const next: Lang = lang === "en" ? "zh" : "en";
  return (
    <button
      type="button"
      lang={next === "en" ? "en" : "zh-Hant"}
      onClick={() => {
        document.cookie = `${LANG_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax${location.protocol === "https:" ? "; secure" : ""}`;
        router.refresh();
      }}
      className={cn("inline-flex items-center justify-center gap-2 h-9 px-3 rounded-full text-[13px] text-muted-foreground hover:text-foreground hover:bg-muted focus-ring state-transition", className)}
    >
      <Languages size={18} strokeWidth={1.9} aria-hidden="true" />
      <span>{next === "en" ? "English" : "中文"}</span>
    </button>
  );
}
