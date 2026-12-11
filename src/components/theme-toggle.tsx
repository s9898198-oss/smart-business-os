"use client";
import { Monitor, Moon, Sun } from "lucide-react";
import { useSyncExternalStore } from "react";
import { cn } from "@/lib/cn";

/**
 * 深色／淺色切換：跟隨系統 → 淺色 → 深色，依序循環。
 * 選擇記在這台裝置（localStorage），下次打開不會跑掉。
 */
type Mode = "system" | "light" | "dark";
const KEY = "sbos-theme";
const NEXT: Record<Mode, Mode> = { system: "light", light: "dark", dark: "system" };
const LABEL: Record<Mode, string> = { system: "跟隨系統", light: "淺色", dark: "深色" };

/** 放在 <head>：畫面出現前就套用，避免閃一下白畫面 */
export const themeScript = `(function(){try{var m=localStorage.getItem('${KEY}');if(m==='light'||m==='dark')document.documentElement.setAttribute('data-theme',m);}catch(e){}})();`;

const listeners = new Set<() => void>();
function read(): Mode {
  const v = document.documentElement.getAttribute("data-theme");
  return v === "light" || v === "dark" ? v : "system";
}
function apply(mode: Mode) {
  const root = document.documentElement;
  if (mode === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", mode);
  try {
    if (mode === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, mode);
  } catch {}
  listeners.forEach((l) => l());
}

export function ThemeToggle({ withLabel, className }: { withLabel?: boolean; className?: string }) {
  const mode = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    read,
    () => "system" as Mode,
  );
  const Icon = mode === "dark" ? Moon : mode === "light" ? Sun : Monitor;
  return (
    <button
      type="button"
      onClick={() => apply(NEXT[mode])}
      aria-label={`外觀：${LABEL[mode]}（按一下切換）`}
      title={`外觀：${LABEL[mode]}`}
      className={cn(
        "inline-flex items-center justify-center gap-2 rounded-full text-muted-foreground hover:text-foreground hover:bg-muted focus-ring state-transition",
        withLabel ? "h-9 px-3 text-[13px]" : "size-9",
        className,
      )}
    >
      <Icon size={18} strokeWidth={1.9} aria-hidden="true" />
      {withLabel ? <span>{LABEL[mode]}</span> : null}
    </button>
  );
}
