"use client";
import { Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/cn";

/**
 * 深色／淺色切換：按一下就在深色和淺色之間切換。
 * 第一次使用時跟著裝置的系統設定；按過之後記在這台裝置（localStorage），下次打開不會跑掉。
 */
type Theme = "light" | "dark";
const KEY = "sbos-theme";

/** 放在 <head>：畫面出現前就套用，避免閃一下白畫面 */
export const themeScript = `(function(){try{var m=localStorage.getItem('${KEY}');if(m==='light'||m==='dark')document.documentElement.setAttribute('data-theme',m);}catch(e){}})();`;

const listeners = new Set<() => void>();
const DARK_QUERY = "(prefers-color-scheme: dark)";

/** 目前實際顯示的主題：有手動選過就用手動的，否則看系統設定 */
function current(): Theme {
  const v = document.documentElement.getAttribute("data-theme");
  if (v === "light" || v === "dark") return v;
  return window.matchMedia(DARK_QUERY).matches ? "dark" : "light";
}
function subscribe(cb: () => void) {
  listeners.add(cb);
  const mq = window.matchMedia(DARK_QUERY);
  mq.addEventListener("change", cb);
  return () => {
    listeners.delete(cb);
    mq.removeEventListener("change", cb);
  };
}
function set(theme: Theme) {
  document.documentElement.setAttribute("data-theme", theme);
  try { localStorage.setItem(KEY, theme); } catch {}
  listeners.forEach((l) => l());
}

export function ThemeToggle({ withLabel, className }: { withLabel?: boolean; className?: string }) {
  const theme = useSyncExternalStore(subscribe, current, () => "light" as Theme);
  const next: Theme = theme === "dark" ? "light" : "dark";
  const label = next === "dark" ? "切換深色" : "切換淺色";
  const Icon = next === "dark" ? Moon : Sun;
  return (
    <button
      type="button"
      onClick={() => set(next)}
      aria-label={label}
      title={label}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted focus-ring state-transition",
        withLabel ? "h-9 px-3 text-[13px]" : "size-9",
        className,
      )}
    >
      <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
      {withLabel ? <span>{label}</span> : null}
    </button>
  );
}
