"use client";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Suspense, useCallback, useEffect, useRef, useState, useTransition } from "react";
import { motion } from "motion/react";
import { cn } from "@/lib/cn";
import {
  CalendarDays, Calculator, ChevronDown, ChevronsUpDown, ClipboardList, Home, LayoutGrid, Lock, LogOut, Menu, MessageCircle,
  MessagesSquare, Megaphone, Plus, ScrollText, Settings, ShieldCheck, Store, Users, Wallet, Tag as TagIcon, Contact, BookOpen, type LucideIcon,
} from "lucide-react";
import { useFluidHover, useRegisterFluidHoverItem } from "@/components/smoothui/hooks/use-fluid-hover";
import { FluidHoverHighlight } from "@/components/smoothui/fluid-hover-highlight";
import { UserAvatar } from "@/components/ui/identity";
import { ThemeToggle } from "@/components/theme-toggle";
import { BrandMark } from "@/components/brand";
import { NavTrail } from "@/components/ui/back";
import { useT } from "@/components/lang";

const ICONS: Record<string, LucideIcon> = {
  home: Home, booking: CalendarDays, quote: Calculator, order: ClipboardList, line_confirm: Wallet, social: Megaphone, catalog: TagIcon, crm: Contact, knowledge: BookOpen,
  ai_chat: MessagesSquare, staff: Users, settings: Settings, audit: ScrollText, test: ShieldCheck, more: Menu,
  tenants: Store, grid: LayoutGrid, chat: MessageCircle, add: Plus,
};

/** 依功能代號顯示對應圖示（側邊欄、首頁功能格共用） */
export function NavIcon({ name, size = 18, className }: { name: string; size?: number; className?: string }) {
  const Icon = ICONS[name] ?? LayoutGrid;
  return <Icon size={size} strokeWidth={1.8} className={className} aria-hidden="true" />;
}

export type NavItem = {
  href: string; label: string; icon: string; exact?: boolean; hint?: string;
  /** 子選單（例：客戶 → 客戶名單、粉專訊息）。在這一類的頁面裡會自動展開。 */
  children?: NavItem[];
};

function isActive(pathname: string, item: NavItem) {
  return item.exact ? pathname === item.href : pathname === item.href || pathname.startsWith(item.href + "/");
}

/** 商家標誌：有上傳就顯示圖片，沒有就用品牌色＋名稱第一個字 */
export function WorkspaceMark({ name, logoUrl, color, size = 32 }: { name: string; logoUrl?: string | null; color?: string; size?: number }) {
  return (
    <span
      className={cn(
        "shrink-0 rounded-full overflow-hidden flex items-center justify-center font-semibold ring-1 ring-border",
        !color || color === "#171717" ? "bg-foreground text-on-foreground" : "text-white",
      )}
      style={{ background: color && color !== "#171717" ? color : undefined, width: size, height: size, fontSize: Math.round(size * 0.42) }}
      aria-hidden="true"
    >
      {logoUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={logoUrl} alt="" className="size-full object-cover bg-white" />
      ) : (
        name.slice(0, 1)
      )}
    </span>
  );
}

type RefreshPhase = "idle" | "loading" | "reveal";

/**
 * 商家名稱（重新整理時會流動，參考 Threads）：每個字是一個小區塊，
 * 載入中一個字接一個字亮暗流動（像波浪），載入完成後每個字依序從模糊、偏下的位置浮上來變清楚。
 * 名字越長，每個字之間的間隔越短，整段動畫控制在 1 秒內。
 */
function FlowName({ text, className }: { text: string; className?: string }) {
  const chars = Array.from(text);
  const step = Math.min(55, Math.round(520 / Math.max(chars.length, 1)));
  return (
    <span className={cn("ws-name", className)}>
      <span className="sr-only">{text}</span>
      {chars.map((ch, i) => (
        <span key={i} aria-hidden="true" className="ws-ch" style={{ "--d": `${i * step}ms`, "--w": `${i * 90}ms` } as React.CSSProperties}>
          {ch === " " ? "\u00a0" : ch}
        </span>
      ))}
    </span>
  );
}

/**
 * 重新整理（參考 Threads）：再按一次目前所在頁面的底部按鈕時使用。
 * loading：捲回最上面、商家名稱變灰、標誌外圈轉圈，同時向伺服器重新拿最新資料（至少停留一下，動畫才看得到）。
 * reveal：資料回來後，商家名稱從左到右重新亮起來，再回到平常狀態。
 */
function useRefresh() {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [phase, setPhase] = useState<RefreshPhase>("idle");
  const holdUntil = useRef(0);

  useEffect(() => {
    if (phase !== "loading" || isPending) return;
    const t = setTimeout(() => setPhase("reveal"), Math.max(0, holdUntil.current - Date.now()));
    return () => clearTimeout(t);
  }, [phase, isPending]);

  useEffect(() => {
    if (phase !== "reveal") return;
    const t = setTimeout(() => setPhase("idle"), 1000);
    return () => clearTimeout(t);
  }, [phase]);

  const refresh = useCallback(() => {
    if (phase !== "idle") return;
    holdUntil.current = Date.now() + 700;
    setPhase("loading");
    window.scrollTo({ top: 0, behavior: "smooth" });
    startTransition(() => router.refresh());
  }, [phase, router]);

  return { phase, refresh };
}

export function Shell({
  workspace, roleLabel, logoUrl, primaryColor, nav, locked, secondary, mobileTabs, footerNote, navLabel = "功能", canSwitch = false, children,
}: {
  workspace: string;
  roleLabel: string;
  logoUrl?: string | null;
  primaryColor?: string;
  nav: NavItem[];
  locked?: { label: string; note: string }[];
  secondary: NavItem[];
  mobileTabs: NavItem[];
  /** 目前登入者的 Email（顯示在左下角帳號區） */
  footerNote?: string;
  navLabel?: string;
  /** 能切換工作區（我們團隊）。一般商家只有自己一間，不顯示切換按鈕。 */
  canSwitch?: boolean;
  children: React.ReactNode;
}) {
  const t = useT();
  const pathname = usePathname();
  const { phase, refresh } = useRefresh();

  return (
    <div className="min-h-dvh md:flex" data-phase={phase}>
      <Suspense fallback={null}><NavTrail /></Suspense>
      {/* 電腦版：左側導覽 */}
      <nav aria-label={t("主選單")} className="hidden md:flex w-[248px] shrink-0 flex-col bg-sidebar sticky top-0 h-dvh">
        <div className="px-3 pt-3 pb-2">
          {/* 左上角 BOS 標誌：點一下＝重新整理（像 Threads）。載入中字母變灰、一個接一個起伏；資料回來後依序從模糊浮上來變清楚 */}
          <motion.button
            type="button"
            onClick={refresh}
            whileTap={{ scale: 0.9 }}
            transition={{ type: "spring", stiffness: 700, damping: 20, mass: 0.6 }}
            className="flex items-center h-14 px-3 rounded-[14px] hover:bg-hover state-transition focus-ring"
            title={`${workspace}・${roleLabel}${t("（點一下重新整理）")}`}
            aria-label={t("重新整理（{name}）", { name: workspace })}
          >
            <span className="ws-name flex">
              <BrandMark
                height={24}
                letterClassName="ws-ch"
                letterStyle={(i) => ({ "--d": `${i * 110}ms`, "--w": `${i * 160}ms` }) as React.CSSProperties}
              />
            </span>
          </motion.button>
        </div>

        <div className="flex-1 min-h-0 overflow-y-auto px-3 pb-3 flex flex-col gap-5">
          <NavGroup label={navLabel} items={nav} pathname={pathname} onRefresh={refresh} />
          {secondary.length ? <NavGroup label={t("管理")} items={secondary} pathname={pathname} onRefresh={refresh} /> : null}
          {locked && locked.length > 0 ? (
            <div className="flex flex-col gap-0.5">
              <span className="label-caps px-3 pb-1">{t("未開通")}</span>
              {locked.map((l) => <LockedItem key={l.label} label={l.label} note={l.note} />)}
            </div>
          ) : null}
        </div>

        {/* 左下角：商家標誌＋完整名稱一行顯示；切換、深淺、登出放在名稱下面。不顯示 Email（滑鼠移上去才看得到登入帳號） */}
        <div className="mx-3 mb-3 px-2.5 py-2.5 rounded-[14px] flex items-start gap-3">
          <span className="pt-0.5" title={footerNote ? t("登入帳號：{email}", { email: footerNote }) : undefined}>
            <WorkspaceMark name={workspace} logoUrl={logoUrl} color={primaryColor} size={36} />
          </span>
          <span className="flex flex-col min-w-0 flex-1">
            <span className="text-[15px] font-semibold leading-tight whitespace-nowrap overflow-hidden text-ellipsis" title={workspace}>{workspace}</span>
            <span className="text-[12px] text-muted-foreground leading-tight mt-0.5 truncate">{roleLabel}</span>
            <span className="flex items-center gap-1 mt-1.5 -ml-1.5">
              {canSwitch ? (
                <Link href="/select" className="size-8 inline-flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-ring state-transition" aria-label={t("切換工作區")} title={t("切換工作區")}>
                  <ChevronsUpDown size={16} strokeWidth={1.8} aria-hidden="true" />
                </Link>
              ) : null}
              <ThemeToggle className="size-8" />
              <form action="/auth/logout" method="post" className="flex">
                <button className="size-8 inline-flex items-center justify-center rounded-full text-muted-foreground hover:bg-muted hover:text-foreground focus-ring state-transition" aria-label={t("登出")} title={t("登出")}>
                  <LogOut size={16} strokeWidth={1.8} aria-hidden="true" />
                </button>
              </form>
            </span>
          </span>
        </div>
      </nav>

      {/* 手機版：上方商家名稱 */}
      <div
        data-topbar=""
        className="md:hidden sticky top-0 z-10 bg-background/85 backdrop-blur-xl pt-[env(safe-area-inset-top)] no-callout"
      >
        <div className="flex items-center gap-2.5 px-4 h-13 min-h-[52px]">
          <Link href="/select" className="flex items-center gap-2.5 min-w-0 flex-1">
            <span className="relative shrink-0 flex">
              <span className="ws-mark flex">
                <WorkspaceMark name={workspace} logoUrl={logoUrl} color={primaryColor} size={28} />
              </span>
              {/* 重新整理時，標誌外圈轉圈 */}
              <svg className="ws-ring" viewBox="0 0 36 36" aria-hidden="true">
                <circle cx="18" cy="18" r="16.5" pathLength={100} />
              </svg>
            </span>
            <span className="flex flex-col min-w-0">
              <FlowName text={workspace} className="font-semibold truncate leading-tight text-[15px]" />
              <span className="text-[12px] text-muted-foreground leading-tight">{roleLabel}</span>
            </span>
          </Link>
          <ThemeToggle />
          {footerNote ? <UserAvatar email={footerNote} size="md" /> : null}
        </div>
      </div>

      <main
        className={cn(
          "flex-1 min-w-0 pb-[calc(76px+env(safe-area-inset-bottom))] md:pb-12 transition-opacity duration-300",
          phase === "loading" && "opacity-50",
        )}
        aria-busy={phase === "loading" || undefined}
      >
        <div className="max-w-[1180px] py-4 md:pl-6 md:pr-10 lg:pr-14 md:py-8 flex flex-col gap-6 md:gap-7">{children}</div>
      </main>

      {/* 手機版：底部導覽（拇指可及） */}
      <nav
        aria-label={t("主選單")}
        className="md:hidden fixed inset-x-0 bottom-0 z-10 bg-background/85 backdrop-blur-xl grid pb-[env(safe-area-inset-bottom)] no-callout"
        style={{ gridTemplateColumns: `repeat(${mobileTabs.length}, minmax(0, 1fr))` }}
      >
        {mobileTabs.map((item, i) => {
          const Icon = ICONS[item.icon] ?? LayoutGrid;
          // 不屬於前面幾個分頁的頁面（員工、商家設定…都是從「更多」進去的）→ 亮「更多」，手機上才知道自己在哪、按一下就回去
          const isMore = i === mobileTabs.length - 1 && item.icon === "more";
          // 有更精確的分頁符合（例：「新增」/booking/new 比「預約」/booking 精確）就亮那一個
          const active = (isActive(pathname, item) && !mobileTabs.some((t) => t !== item && t.href.length > item.href.length && isActive(pathname, t)))
            || (isMore && !mobileTabs.slice(0, -1).some((t) => isActive(pathname, t)));
          const isAdd = item.icon === "add";
          return (
            <Link
              key={item.href}
              href={item.href}
              aria-current={active ? "page" : undefined}
              aria-label={item.label}
              title={item.label}
              draggable={false}
              onClick={(e) => {
                // 已經在這一頁時再按一次：不換頁，改成捲回最上面並重新整理（像 Threads）
                if (pathname === item.href) {
                  e.preventDefault();
                  refresh();
                }
              }}
              className={cn("h-[60px] flex items-center justify-center", active ? "text-foreground" : "text-muted-foreground/70")}
            >
              {/* 按下去會縮一下、出現淡灰底，放開後彈回來 */}
              <motion.span
                whileTap={{ scale: 0.82 }}
                transition={{ type: "spring", stiffness: 700, damping: 20, mass: 0.6 }}
                className={cn("flex items-center justify-center state-transition", isAdd ? "h-11 w-14 rounded-full bg-foreground text-on-foreground" : "h-12 w-16 rounded-[12px] active:bg-hover")}
              >
                <Icon size={isAdd ? 24 : 26} strokeWidth={isAdd ? 2.4 : active ? 2.4 : 1.9} aria-hidden="true" />
              </motion.span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

/** 一組側邊選單：滑鼠移動時，淡灰底色會平滑滑到指到的項目（Smooth UI Fluid Hover） */
function NavGroup({ label, items, pathname, onRefresh }: { label: string; items: NavItem[]; pathname: string; onRefresh: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  const hover = useFluidHover(ref);
  // 有子選單的項目：在這一類的頁面裡（例如客戶名單、粉專訊息）就展開；子項目和一般項目排在同一串，滑動底色才接得起來
  const rows: { item: NavItem; sub: boolean; expandable: boolean; open: boolean }[] = [];
  const rowsParent = new Map<NavItem, NavItem>();
  for (const item of items) {
    const kids = item.children ?? [];
    const open = kids.length > 0 && (isActive(pathname, item) || kids.some((k) => isActive(pathname, k)));
    rows.push({ item, sub: false, expandable: kids.length > 0, open });
    if (open) for (const k of kids) { rows.push({ item: k, sub: true, expandable: false, open: false }); rowsParent.set(k, item); }
  }
  return (
    <div className="flex flex-col">
      <span className="label-caps px-3 pb-1">{label}</span>
      <div ref={ref} className="relative flex flex-col gap-px" {...hover.handlers}>
        <FluidHoverHighlight hover={hover} className="rounded-[12px] bg-hover" />
        {rows.map(({ item, sub, expandable, open }, i) => (
          <SideLink
            key={(sub ? "sub:" : "") + item.href}
            item={item}
            index={i}
            sub={sub}
            expandable={expandable}
            open={open}
            active={sub ? activeChild(pathname, rowsParent.get(item)!) === item : isActive(pathname, item)}
            current={pathname === item.href}
            onRefresh={onRefresh}
            register={hover.registerItem}
          />
        ))}
      </div>
    </div>
  );
}

/** 子選單中目前所在的項目：網址最長符合的那一個（客戶詳細頁 → 客戶名單；粉專訊息底下 → 粉專訊息） */
function activeChild(pathname: string, parent: NavItem) {
  let best: NavItem | undefined;
  for (const k of parent.children ?? []) {
    if (isActive(pathname, k) && (!best || k.href.length > best.href.length)) best = k;
  }
  return best;
}

function SideLink({
  item, index, sub, expandable, open, active, current, onRefresh, register,
}: {
  item: NavItem;
  index: number;
  sub?: boolean;
  expandable?: boolean;
  open?: boolean;
  active: boolean;
  /** 目前就在這一頁（再點一次＝重新整理） */
  current: boolean;
  onRefresh: () => void;
  register: (i: number, el: HTMLElement | null) => void;
}) {
  const ref = useRef<HTMLAnchorElement>(null);
  useRegisterFluidHoverItem(register, index, ref);
  const Icon = ICONS[item.icon] ?? LayoutGrid;
  return (
    <Link
      ref={ref}
      href={item.href}
      aria-current={active ? "page" : undefined}
      onClick={(e) => {
        // 已經在這一頁時再點一次：不換頁，改成捲回最上面並重新整理（和手機版一樣）
        if (current) {
          e.preventDefault();
          onRefresh();
        }
      }}
      aria-expanded={expandable ? !!open : undefined}
      className={cn(
        "relative flex items-center rounded-[12px] focus-ring",
        sub ? "gap-3 pl-[50px] pr-3 h-10 text-[14px]" : "gap-3.5 px-3 h-12 text-[15px]",
        // 按下去縮一下，放開彈回來
        "transition-transform duration-200 ease-[cubic-bezier(0.3,0.7,0.4,1.4)] active:scale-[0.97] active:duration-75",
        active ? (sub ? "text-foreground font-semibold" : "text-foreground font-bold") : "text-subtle-foreground hover:text-foreground",
      )}
    >
      {sub ? null : <Icon size={22} strokeWidth={active ? 2.5 : 1.8} className={active ? "text-foreground" : "text-muted-foreground"} aria-hidden="true" />}
      <span className="flex-1 truncate">{item.label}</span>
      {item.hint ? <span className="text-[11px] font-normal text-warn">{item.hint}</span> : null}
      {expandable ? <ChevronDown size={14} strokeWidth={2} className={cn("text-muted-foreground transition-transform duration-200", open ? "rotate-0" : "-rotate-90")} aria-hidden="true" /> : null}
    </Link>
  );
}

/**
 * 未開通的功能：滑鼠移上去（或用鍵盤選到）會跳出小視窗介紹這個功能能做什麼。
 * 側邊欄會捲動、會裁掉超出的內容，所以小視窗用 fixed 定位，貼在項目右邊。
 */
function LockedItem({ label, note }: { label: string; note: string }) {
  const t = useT();
  const ref = useRef<HTMLSpanElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const show = () => {
    const r = ref.current?.getBoundingClientRect();
    if (r && note) setPos({ top: Math.min(r.top - 6, window.innerHeight - 180), left: r.right + 12 });
  };
  const hide = () => setPos(null);
  return (
    <span
      ref={ref}
      tabIndex={note ? 0 : undefined}
      onMouseEnter={show}
      onMouseLeave={hide}
      onFocus={show}
      onBlur={hide}
      className="flex items-center gap-2.5 px-2.5 h-8 rounded-[10px] text-[13px] text-muted-foreground hover:bg-hover hover:text-subtle-foreground cursor-default focus-ring state-transition"
    >
      <Lock size={14} strokeWidth={1.8} aria-hidden="true" />
      <span className="flex-1 truncate">{label}</span>
      {pos ? (
        <span
          role="tooltip"
          className="fixed z-50 w-[280px] p-4 rounded-[14px] border border-border bg-surface shadow-[0_12px_32px_-12px_rgba(0,0,0,0.35)] text-left"
          style={{ top: pos.top, left: pos.left }}
        >
          <span className="flex items-center gap-1.5 text-[14px] font-semibold text-foreground">{label}</span>
          <span className="block mt-1.5 text-[13px] leading-relaxed text-subtle-foreground whitespace-normal">{note}</span>
          <span className="block mt-3 text-[12px] text-muted-foreground">{t("想開通的話，請聯絡我們。")}</span>
        </span>
      ) : null}
    </span>
  );
}

/** 手機版「更多」頁使用的大按鈕清單 */
export function MoreList({ items }: { items: NavItem[] }) {
  return (
    <ul className="m-0 p-0 list-none bg-surface border-y border-hairline">
      {items.map((item) => {
        const Icon = ICONS[item.icon] ?? LayoutGrid;
        return (
          <li key={item.href} className="border-b border-hairline last:border-b-0">
            <Link href={item.href} className="flex items-center gap-3.5 px-5 min-h-14 active:bg-hover">
              <span className="size-9 rounded-full bg-muted flex items-center justify-center">
                <Icon size={18} strokeWidth={1.8} className="text-subtle-foreground" aria-hidden="true" />
              </span>
              <span className="flex-1">{item.label}</span>
              {item.hint ? <span className="text-[13px] text-muted-foreground">{item.hint}</span> : null}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
