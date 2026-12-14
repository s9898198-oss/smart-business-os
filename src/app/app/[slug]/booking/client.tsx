"use client";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/cn";
import { savePreference } from "../preferences";

/**
 * 預約總表的檢視切換（人員分欄／當日清單）。選擇記在帳號上（F2），換裝置也記得。
 * 以前記在這台瀏覽器（localStorage）：帳號上還沒有記錄時，把舊的設定搬上去一次，之後就不再用。
 */
export function ViewToggle({ slug, legacyKey, current, saved, hrefs }: { slug: string; legacyKey: string; current: string | null; saved: string | null; hrefs: { cols: string; list: string } }) {
  const router = useRouter();
  const sp = useSearchParams();
  useEffect(() => {
    const legacy = window.localStorage.getItem(legacyKey);
    if (!legacy) return;
    window.localStorage.removeItem(legacyKey);
    if (saved || (legacy !== "list" && legacy !== "cols")) return;
    savePreference(slug, "booking_view", legacy).then(() => {
      if (!sp.get("view") && legacy !== (current ?? "cols")) router.replace(hrefs[legacy as "cols" | "list"], { scroll: false });
    });
  }, [slug, legacyKey, saved, current, hrefs, router, sp]);
  const item = (v: "cols" | "list", label: string) => (
    <Link
      href={hrefs[v]}
      scroll={false}
      onClick={() => { void savePreference(slug, "booking_view", v); }}
      aria-current={(current ?? "cols") === v ? "page" : undefined}
      className={cn("inline-flex items-center h-8 px-3 rounded-full text-[13px] font-medium state-transition",
        (current ?? "cols") === v ? "bg-foreground text-on-foreground" : "text-subtle-foreground hover:bg-hover")}
    >{label}</Link>
  );
  return <div className="inline-flex gap-1 p-1 rounded-full border border-border bg-surface">{item("cols", "人員分欄")}{item("list", "當日清單")}</div>;
}

/** 電腦版：按 / 直接跳到搜尋框（用電話或姓名找預約） */
export function SearchBox({ action, defaultValue, hidden }: { action: string; defaultValue: string; hidden: Record<string, string> }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (e.key === "/" && !["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName) && !t.isContentEditable) { e.preventDefault(); ref.current?.focus(); }
    };
    window.addEventListener("keydown", on);
    return () => window.removeEventListener("keydown", on);
  }, []);
  return (
    <form action={action} className="relative w-full md:w-72">
      {Object.entries(hidden).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <input ref={ref} name="q" defaultValue={defaultValue} placeholder="找預約：電話或姓名" aria-label="用電話或姓名找預約"
        className="w-full h-10 rounded-[12px] border border-border bg-surface pl-3.5 pr-9 text-[16px] md:text-sm placeholder:text-muted-foreground focus:outline-none focus:border-foreground" />
      <kbd className="hidden md:flex absolute right-2.5 top-1/2 -translate-y-1/2 h-5 px-1.5 items-center rounded border border-border text-[11px] text-muted-foreground">/</kbd>
    </form>
  );
}

export function CopyButton({ text, label = "複製", className }: { text: string; label?: string; className?: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      type="button"
      onClick={async () => { try { await navigator.clipboard.writeText(text); setOk(true); setTimeout(() => setOk(false), 1600); } catch { /* 不支援時讓使用者自己選取 */ } }}
      className={cn("inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border border-border bg-surface text-[13px] font-medium hover:bg-hover state-transition focus-ring", className)}
    >
      {ok ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}{ok ? "已複製" : label}
    </button>
  );
}

/** 每一次打開新增預約表單就產生一組送出編號：斷線重送、連按都只會建立一筆 */
export function IdemField() {
  const [v] = useState(() => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`));
  return <input type="hidden" name="idem" value={v} />;
}
