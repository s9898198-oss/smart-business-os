"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/cn";
import {
  CalendarDays, Calculator, ClipboardList, Home, LayoutGrid, Menu, MessageCircle, MessagesSquare, Megaphone,
  ScrollText, Settings, ShieldCheck, Store, Users, Wallet, type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  home: Home, booking: CalendarDays, quote: Calculator, order: ClipboardList, line_confirm: Wallet, social: Megaphone,
  ai_chat: MessagesSquare, staff: Users, settings: Settings, audit: ScrollText, test: ShieldCheck, more: Menu,
  tenants: Store, grid: LayoutGrid, chat: MessageCircle,
};

export type NavItem = { href: string; label: string; icon: string; exact?: boolean; hint?: string };

function isActive(pathname: string, item: NavItem) {
  return item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(item.href + "/");
}

export function Shell({
  workspace, roleLabel, logoUrl, primaryColor, nav, locked, secondary, mobileTabs, footerNote, children,
}: {
  workspace: string;
  roleLabel: string;
  logoUrl?: string | null;
  primaryColor?: string;
  nav: NavItem[];
  locked?: { label: string; note: string }[];
  secondary: NavItem[];
  mobileTabs: NavItem[];
  footerNote?: string;
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const Mark = (
    <span
      className="size-8 shrink-0 rounded-[6px] overflow-hidden flex items-center justify-center text-white text-[13px] font-semibold"
      style={{ background: primaryColor ?? "#171717" }}
      aria-hidden="true"
    >
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt="" className="size-full object-cover bg-white" />
      ) : (
        workspace.slice(0, 1)
      )}
    </span>
  );

  return (
    <div className="min-h-dvh md:flex">
      {/* 電腦版：左側導覽 */}
      <nav aria-label="主選單" className="hidden md:flex w-[232px] shrink-0 flex-col gap-5 border-r border-border bg-surface px-3 py-4 sticky top-0 h-dvh">
        <Link href="/select" className="flex items-center gap-2.5 px-2.5 py-2 rounded-md border border-border hover:bg-muted">
          {Mark}
          <span className="flex flex-col min-w-0">
            <span className="text-[13px] font-semibold truncate">{workspace}</span>
            <span className="text-[12px] text-muted-foreground">{roleLabel}</span>
          </span>
        </Link>
        <div className="flex flex-col gap-0.5">
          {nav.map((item) => (
            <SideLink key={item.href} item={item} active={isActive(pathname, item)} />
          ))}
        </div>
        {locked && locked.length > 0 ? (
          <div className="flex flex-col gap-0.5 border-t border-border pt-4">
            <span className="px-2.5 pb-1.5 text-[12px] text-muted-foreground">未開通</span>
            {locked.map((l) => (
              <span key={l.label} className="flex justify-between px-2.5 py-2 text-muted-foreground">
                {l.label}
                <span className="text-[12px]">{l.note}</span>
              </span>
            ))}
          </div>
        ) : null}
        <div className="mt-auto flex flex-col gap-0.5 border-t border-border pt-3">
          {secondary.map((item) => (
            <SideLink key={item.href} item={item} active={isActive(pathname, item)} />
          ))}
          <form action="/auth/logout" method="post">
            <button className="w-full text-left px-2.5 py-2 rounded-md text-subtle-foreground hover:bg-muted">登出</button>
          </form>
          {footerNote ? <span className="px-2.5 pt-1 text-[12px] text-muted-foreground">{footerNote}</span> : null}
        </div>
      </nav>

      {/* 手機版：上方商家名稱 */}
      <div className="md:hidden sticky top-0 z-10 bg-surface/95 backdrop-blur-none border-b border-border pt-[env(safe-area-inset-top)]">
        <Link href="/select" className="flex items-center gap-2.5 px-5 h-12">
          <span className="scale-90">{Mark}</span>
          <span className="font-semibold truncate">{workspace}</span>
          <span className="ml-auto text-[13px] text-muted-foreground">{roleLabel}</span>
        </Link>
      </div>

      <main className="flex-1 min-w-0 pb-[calc(76px+env(safe-area-inset-bottom))] md:pb-10">
        <div className="mx-auto max-w-[1120px] py-4 md:px-10 md:py-7 flex flex-col gap-6">{children}</div>
      </main>

      {/* 手機版：底部導覽（拇指可及） */}
      <nav
        aria-label="主選單"
        className="md:hidden fixed inset-x-0 bottom-0 z-10 bg-surface border-t border-border grid pb-[env(safe-area-inset-bottom)]"
        style={{ gridTemplateColumns: `repeat(${mobileTabs.length}, minmax(0, 1fr))` }}
      >
        {mobileTabs.map((item) => {
          const Icon = ICONS[item.icon] ?? LayoutGrid;
          const active = isActive(pathname, item);
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              className={cn("h-[60px] flex flex-col items-center justify-center gap-0.5 text-[11px]", active ? "text-foreground font-semibold" : "text-muted-foreground")}
            >
              <Icon size={20} strokeWidth={1.8} aria-hidden="true" />
              {item.label}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

function SideLink({ item, active }: { item: NavItem; active: boolean }) {
  return (
    <Link
      href={item.href}
      aria-current={active ? "page" : undefined}
      className={cn("flex items-center justify-between gap-2 px-2.5 py-2 rounded-md", active ? "bg-muted font-semibold text-foreground" : "text-[#404040] hover:bg-muted")}
    >
      {item.label}
      {item.hint ? <span className="text-[12px] font-normal text-muted-foreground">{item.hint}</span> : null}
    </Link>
  );
}

/** 手機版「更多」頁使用的大按鈕清單 */
export function MoreList({ items }: { items: NavItem[] }) {
  return (
    <ul className="m-0 p-0 list-none bg-surface border-y border-border">
      {items.map((item) => {
        const Icon = ICONS[item.icon] ?? LayoutGrid;
        return (
          <li key={item.href} className="border-b border-border last:border-b-0">
            <Link href={item.href} className="flex items-center gap-3 px-5 min-h-14">
              <Icon size={20} strokeWidth={1.8} className="text-subtle-foreground" aria-hidden="true" />
              <span className="flex-1">{item.label}</span>
              {item.hint ? <span className="text-[13px] text-muted-foreground">{item.hint}</span> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
